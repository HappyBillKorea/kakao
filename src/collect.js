// 관리자센터 1:1 채팅 목록을 상태별로 끝까지 읽어 개수를 세고, 미응답 목록의 시각을 가져온다.
//
// 읽기 전용 원칙: 누르는 것은 상태 필터와 "다음/더보기" 뿐이다. 채팅 줄은 누르지 않는다
// (줄을 열면 읽음 처리가 되므로). 글자는 어디에도 입력하지 않는다.

import { STATUS_KEYS } from './config.js';
import { inPage } from './inpage.js';
import { parseListTime, dayKey } from './timeparse.js';
import { openSession, goto, ensureReady, checkpoint, classify, pageCfg, Interrupted, NeedsHuman, ScreenError, humanMessage } from './session.js';

const sleep = (page, ms) => page.waitForTimeout(ms);

async function clickTarget(frame, selector = '[data-kcb-target]') {
  try {
    await frame.locator(selector).first().click({ timeout: 5000 });
  } catch (e) {
    throw new ScreenError('click_failed', `화면의 필터 또는 페이지 버튼을 누르지 못했습니다: ${String(e.message).split('\n')[0]}`);
  }
}

/** 목록의 현재 모습을 한 줄로 요약한다. 바뀌었는지 비교하는 데만 쓴다. */
async function signature(session, cfg) {
  const c = await classify(session, cfg);
  if (c.state !== 'chat_list') return { sig: 'state:' + c.state, busy: true, c };
  try {
    const h = await c.frame.evaluate(inPage, { op: 'harvest', cfg: pageCfg(cfg) });
    const keys = h.items.map((i) => i.key);
    return { sig: `${keys.length}|${keys[0] || ''}|${keys[keys.length - 1] || ''}|${c.st.empty}`, busy: h.busy, c };
  } catch (e) {
    if (e instanceof ScreenError) throw e;
    return { sig: 'navigating', busy: true, c };
  }
}

/** 버튼을 누른 뒤 화면이 반응하기 시작할 때까지 잠깐 기다린다. */
async function waitForActivity(session, cfg, since, before, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    await sleep(session.page, Math.min(150, cfg.limits.pollMs));
    if (session.lastRequestAt > since) return;
    if ((await signature(session, cfg)).sig !== before) return;
  }
}

/** 목록이 다 그려져 더 바뀌지 않을 때까지 기다린다. */
async function settle(session, cfg) {
  const t0 = Date.now();
  let last = null;
  let stable = 0;
  while (Date.now() - t0 < cfg.limits.settleTimeoutMs) {
    await sleep(session.page, cfg.limits.pollMs);
    const s = await signature(session, cfg);
    if (s.c.state === 'login' || s.c.state === 'extra_auth') return; // 다음 checkpoint 가 처리한다
    const quiet = Date.now() - session.lastRequestAt > 400;
    if (s.sig === last && !s.busy && quiet && s.c.state === 'chat_list') stable++;
    else stable = 0;
    last = s.sig;
    if (stable >= 3 && Date.now() - t0 >= 600) return;
  }
}

async function snapshot(session, cfg, details) {
  const c = await checkpoint(session, cfg);
  if (c.state !== 'chat_list') {
    throw new ScreenError(
      'list_not_ready',
      '채팅 목록이 나타나지 않았습니다. 목록이 비어 있는지 불러오기에 실패했는지 구분할 수 없어 수집을 중단했습니다. ' +
        '목록이 실제로 비어 있다면 config.json 의 selectors.emptyState 에 빈 목록 안내 요소를 지정해 주세요.',
    );
  }
  const h = await c.frame.evaluate(inPage, { op: 'harvest', cfg: pageCfg(cfg), details });
  return { ...h, frame: c.frame, st: c.st };
}

/** 한 상태의 필터를 고른다. 화면에 그 필터의 건수가 적혀 있으면 함께 돌려준다. */
async function selectStatus(session, cfg, key) {
  const status = cfg.statuses[key];
  const page = session.page;
  if (status.url) {
    await goto(session, cfg, status.url);
    await settle(session, cfg);
    return { displayed: null, assumed: false };
  }
  const c = await checkpoint(session, cfg);
  if (c.state !== 'chat_list') throw new ScreenError('list_not_ready', '채팅 목록이 나타나지 않아 필터를 고르지 못했습니다.');
  const frame = c.frame;
  const arg = {
    op: 'filter',
    cfg: pageCfg(cfg),
    labels: status.labels,
    otherLabels: STATUS_KEYS.filter((k) => k !== key).map((k) => cfg.statuses[k].labels),
  };
  let opened = false;
  let r = await frame.evaluate(inPage, arg);
  for (let skip = 0; r.kind === 'opener' && skip < 3; skip++) {
    await clickTarget(frame);
    await sleep(page, 400);
    const inside = await frame.evaluate(inPage, { ...arg, allowOpener: false });
    if (inside.kind !== 'none') {
      opened = true;
      r = inside;
      break;
    }
    // 이 버튼으로는 필터가 열리지 않았다. 다음 후보를 본다.
    await page.keyboard.press('Escape');
    r = await frame.evaluate(inPage, { ...arg, openerSkip: skip + 1 });
  }
  if (r.kind === 'opener') r = { kind: 'none' };
  if (r.kind === 'none') {
    // "전체"라는 필터가 따로 없는 화면이면, 막 연 기본 목록을 전체로 본다.
    if (key === 'all') return { displayed: null, assumed: true };
    throw new ScreenError(
      'filter_not_found',
      `"${status.labels[0]}" 필터를 화면에서 찾지 못했습니다. 관리자센터 화면의 필터 이름을 config.json 의 ` +
        `statuses.${key}.labels 에 적어 주세요. 화면 구조는 \`npm run probe\` 로 확인할 수 있습니다.`,
    );
  }
  const before = (await signature(session, cfg)).sig;
  const since = Date.now();
  let acted = (r.off || 0) > 0;
  for (let i = 0; i < (r.off || 0); i++) await clickTarget(frame, `[data-kcb-off="${i}"]`);
  if (r.kind === 'select') {
    await frame.locator('[data-kcb-target]').first().selectOption(r.value);
    acted = true;
  } else if (!r.selected) {
    await clickTarget(frame);
    acted = true;
  } else if (opened) {
    await page.keyboard.press('Escape'); // 이미 선택돼 있으면 드롭다운만 닫는다
  }
  if (acted) await waitForActivity(session, cfg, since, before, 2500);
  await settle(session, cfg);
  // 고른 뒤에야 건수가 보이는 화면도 있으므로 한 번 더 읽는다.
  let displayed = r.count ?? null;
  try {
    const again = await frame.evaluate(inPage, { ...arg, allowOpener: false });
    if (again.kind === 'click' && again.count != null) displayed = again.count;
  } catch (e) {
    if (e instanceof ScreenError) throw e;
    /* 화면이 넘어가는 중이면 처음 읽은 값을 쓴다 */
  }
  return { displayed, assumed: false };
}

/** 현재 필터의 목록을 끝까지 읽는다. 페이지 넘김과 무한 스크롤 모두 처리한다. */
async function loadAll(session, cfg, details) {
  const map = new Map();
  let idle = 0;
  let first = true;
  let keyMode = 'none';
  let rowMode = 'none';
  for (let step = 0; step < 5000; step++) {
    const snap = await snapshot(session, cfg, details);
    let added = 0;
    for (const it of snap.items) {
      if (!map.has(it.key)) added++;
      map.set(it.key, it);
    }
    if (snap.items.length) {
      keyMode = snap.keyMode;
      rowMode = snap.rowMode;
    }
    if (map.size > cfg.limits.maxItemsPerStatus) {
      throw new ScreenError('too_many', `목록이 ${cfg.limits.maxItemsPerStatus}건을 넘어 중단했습니다. config.json 의 limits.maxItemsPerStatus 를 늘려 주세요.`);
    }
    if (!first) idle = added ? 0 : idle + 1;
    first = false;
    if (snap.items.length === 0 || idle >= 2) break;
    const before = (await signature(session, cfg)).sig;
    const since = Date.now();
    const adv = await snap.frame.evaluate(inPage, { op: 'advance', cfg: pageCfg(cfg) });
    if (adv.kind === 'button') await clickTarget(snap.frame);
    await waitForActivity(session, cfg, since, before, adv.kind === 'button' ? 2500 : cfg.limits.idleWaitMs);
    await settle(session, cfg);
  }
  return { map, keyMode, rowMode };
}

async function collectOnce(session, cfg, opts) {
  const { log, now } = opts;
  await goto(session, cfg, cfg.chatListUrl);
  await ensureReady(session, cfg, opts);
  session.nonGet.clear();
  session.blocked.clear();
  session.collecting = true;
  const collectedAt = now();
  const sets = {};
  const displayed = {};
  const keyModes = {};
  const warnings = [];
  let unansweredItems = [];
  let rowMode = 'none';
  // rows 옵션: 문의 분석에 쓸 줄별 내용을 메모리로만 돌려준다(미응답은 이름·미리보기, 답변함은 시각).
  const detailFor = (key) => (key === 'unanswered' ? (opts.rows ? 'full' : true) : opts.rows && key === 'answered');
  const answeredItems = [];
  for (const key of STATUS_KEYS) {
    const sel = await selectStatus(session, cfg, key);
    const res = await loadAll(session, cfg, detailFor(key));
    if (key === 'answered' && opts.rows) answeredItems.push(...res.map.values());
    sets[key] = new Set(res.map.keys());
    displayed[key] = sel.displayed;
    keyModes[key] = res.keyMode;
    if (res.rowMode !== 'none') rowMode = res.rowMode;
    if (sel.assumed) warnings.push('"전체" 필터를 찾지 못해, 처음 열린 목록을 전체로 보고 세었습니다.');
    if (key === 'unanswered') unansweredItems = [...res.map.values()];
    log(`  ${cfg.statuses[key].title}: ${sets[key].size}건`);
  }
  session.collecting = false;

  // 필터가 실제로 적용됐는지 확인한다. 답변한 상담과 답변하지 않은 상담은 겹칠 수 없다.
  const overlap = [...sets.answered].filter((k) => sets.unanswered.has(k)).length;
  if (overlap > 0 && overlap >= 0.5 * Math.min(sets.answered.size, sets.unanswered.size)) {
    throw new ScreenError(
      'filter_not_applied',
      '필터가 제대로 적용되지 않은 것으로 보입니다("답변함"과 "미응답" 목록이 겹칩니다). 잘못된 숫자를 남기지 않으려고 저장하지 않았습니다. ' +
        '`npm run probe` 로 화면 구조를 확인해 config.json 의 statuses 와 selectors 를 맞춰 주세요.',
    );
  }
  // 전체 목록에는 다른 상태의 상담이 모두 들어 있어야 한다. 수집 중에 새로 들어온 몇 건은 빠질 수 있다.
  const parts = new Set([...sets.unread, ...sets.unanswered, ...sets.answered, ...sets.done]);
  const missing = [...parts].filter((k) => !sets.all.has(k)).length;
  if (missing > Math.max(3, parts.size * 0.05)) {
    throw new ScreenError(
      'filter_not_applied',
      `"전체" 목록에 없는 상담이 다른 상태 목록에서 ${missing}건 나왔습니다. 전체 필터가 제대로 선택되지 않은 것으로 보여 저장하지 않았습니다. ` +
        'config.json 의 statuses.all.labels 를 관리자센터 화면의 이름에 맞춰 주세요.',
    );
  }
  if (missing > 0) warnings.push(`수집하는 동안 목록이 바뀌어, 전체 목록에 없는 상담 ${missing}건이 다른 상태에서 세어졌습니다.`);
  if (Object.values(keyModes).includes('hash')) {
    warnings.push('줄마다 고유한 주소나 식별자를 찾지 못해 줄 내용으로 구분했습니다. 내용이 완전히 같은 줄이 있으면 하나로 세어질 수 있습니다.');
  }
  if (session.blocked.size) warnings.push('설정(readOnly.blockUrlPatterns)에 따라 일부 요청을 막았습니다. 목록이 비정상이면 이 설정을 확인해 주세요.');

  const tz = cfg.timezone;
  let unparsed = 0;
  const parseTimes = (it) => {
    let parsed = null;
    for (const t of it.times || []) {
      parsed = parseListTime(t, collectedAt, tz);
      if (parsed) break;
    }
    // 화면에서 읽은 시각 표기 원문은 여기서 버리고, 해석한 시각만 남긴다.
    return {
      lastMessageAt: parsed ? parsed.start.toISOString() : null,
      lastMessageAtLatest: parsed && parsed.end.getTime() > parsed.start.getTime() ? parsed.end.toISOString() : null,
      precision: parsed ? parsed.precision : 'unknown',
    };
  };
  const byOldest = (a, b) => {
    if (!a.lastMessageAt !== !b.lastMessageAt) return a.lastMessageAt ? -1 : 1;
    return (a.lastMessageAt || '').localeCompare(b.lastMessageAt || '');
  };
  // detail 은 분석용 줄 내용이다. 저장하는 쪽(sanitizeSnapshot)은 이 값을 받지 않는다.
  const detail = unansweredItems.map((it) => {
    const t = parseTimes(it);
    if (!t.lastMessageAt) unparsed++;
    return { key: it.key, status: 'unanswered', unread: sets.unread.has(it.key), ...t, name: it.name || '', text: it.text || '' };
  });
  detail.sort(byOldest);
  const unanswered = detail.map(({ status, unread, lastMessageAt, lastMessageAtLatest, precision }) => ({ status, unread, lastMessageAt, lastMessageAtLatest, precision }));
  if (unparsed) warnings.push(`미응답 ${unparsed}건은 마지막 메시지 시각을 읽지 못했습니다. config.json 의 selectors.rowTime 을 지정해 주세요.`);

  const counts = {};
  for (const k of STATUS_KEYS) counts[k] = sets[k].size;
  const rows = opts.rows
    ? {
        unanswered: detail,
        answered: answeredItems.map((it) => ({ key: it.key, ...parseTimes(it) })),
        done: [...sets.done],
      }
    : undefined;
  return {
    rows,
    version: 1,
    collectedAt: collectedAt.toISOString(),
    date: dayKey(collectedAt, tz),
    timezone: tz,
    counts,
    displayed,
    unanswered,
    notes: {
      rowMode,
      keyModes,
      unparsedTimes: unparsed,
      warnings,
      nonGetRequests: [...session.nonGet].map(([request, count]) => ({ request, count })),
      blockedRequests: [...session.blocked].map(([request, count]) => ({ request, count })),
    },
  };
}

/**
 * 브라우저를 열어 한 번 수집한다. 저장은 호출한 쪽에서 한다.
 * @param {object} cfg
 * @param {{headless?: boolean, interactive?: boolean, log?: (s: string) => void, now?: () => Date,
 *   rows?: boolean, open?: (cfg: object, o: {headless: boolean}) => Promise<object>}} options
 *   open 을 주면 그 세션을 쓴다(데스크톱 앱은 앱 안의 화면을 넘긴다). 없으면 Playwright 브라우저를 연다.
 */
export async function collect(cfg, options = {}) {
  const opts = {
    headless: false,
    interactive: !options.headless,
    log: (s) => console.log(s),
    now: () => new Date(),
    ...options,
  };
  const session = await (opts.open || openSession)(cfg, { headless: opts.headless });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        return await collectOnce(session, cfg, opts);
      } catch (e) {
        session.collecting = false;
        if (!(e instanceof Interrupted)) throw e;
        // 도중에 끊긴 집계는 버린다. 일부만 센 숫자를 남기지 않는다.
        if (!opts.interactive || attempt >= 3) {
          throw new NeedsHuman(e.kind, `수집 도중 ${humanMessage(e.kind).title} 상태가 되어 중단했습니다. 이번 집계는 저장하지 않았습니다. ${humanMessage(e.kind).headless}`);
        }
        opts.log(`수집 도중 ${humanMessage(e.kind).title} 상태가 됐습니다. 지금까지 센 것은 버리고, 완료되면 처음부터 다시 셉니다.`);
        await ensureReady(session, cfg, opts);
      }
    }
  } finally {
    await session.close();
  }
}

/** 로그인만 해 두는 명령. 채팅 목록이 보일 때까지 사람을 기다린다. */
export async function loginOnly(cfg, options = {}) {
  const opts = { interactive: true, log: (s) => console.log(s), ...options };
  const session = await (options.open || openSession)(cfg, { headless: Boolean(options.headless) });
  try {
    await goto(session, cfg, cfg.chatListUrl);
    await ensureReady(session, cfg, opts);
  } finally {
    await session.close();
  }
}

/** 화면 구조를 글자를 가린 채로 뽑는다. 선택자를 맞출 때 쓴다. */
export async function probe(cfg, options = {}) {
  const opts = { interactive: true, log: (s) => console.log(s), ...options };
  const session = await (options.open || openSession)(cfg, { headless: Boolean(options.headless) });
  try {
    await goto(session, cfg, cfg.chatListUrl);
    let state = 'unknown';
    try {
      state = (await ensureReady(session, cfg, opts)).state;
    } catch (e) {
      if (!(e instanceof ScreenError)) throw e;
      opts.log('채팅 목록을 알아보지 못한 상태 그대로 화면 구조를 저장합니다.');
    }
    const out = [`# 화면 상태: ${state}`];
    for (const frame of session.page.frames()) {
      let r;
      try {
        r = await frame.evaluate(inPage, { op: 'probe', cfg: pageCfg(cfg) });
      } catch {
        continue;
      }
      out.push('', `## 프레임 ${frame === session.page.mainFrame() ? '(본문)' : '(내부 프레임)'} · 자동 인식한 줄 ${r.rows}개 (${r.rowMode})`, ...r.lines);
    }
    return out.join('\n') + '\n';
  } finally {
    await session.close();
  }
}
