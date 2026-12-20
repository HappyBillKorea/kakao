// 브라우저 세션, 화면 상태 판별, 사람이 로그인·추가인증을 끝낼 때까지 기다리는 부분.
//
// 이 파일의 코드는 로그인 화면이나 인증 화면에 아무것도 입력하지 않고 아무것도 누르지 않는다.
// 사람이 필요한 상태면 멈춰서 알리고, 화면이 채팅 목록으로 돌아올 때까지 지켜보기만 한다.

import fs from 'node:fs';
import { createRequire } from 'node:module';
import { inPage } from './inpage.js';

const require = createRequire(import.meta.url);

export const EXIT = { ok: 0, error: 1, login: 2, extra_auth: 3, screen: 4 };

/** 사람이 직접 해야 하는 일이 남아 있어 수집을 못 했다. kind: 'login' | 'extra_auth' */
export class NeedsHuman extends Error {
  constructor(kind, message) {
    super(message);
    this.kind = kind;
  }
}
/** 수집 도중에 로그인이 풀리거나 추가인증이 떴다. */
export class Interrupted extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}
/** 화면을 알아보지 못했거나 필터·목록을 찾지 못했다. */
export class ScreenError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}
/** 관리자센터가 이상 접속 경고를 보였다. 즉시 멈추고, 경고를 넘기려 하지 않는다. */
export class AbnormalAccess extends ScreenError {
  constructor(message) {
    super('abnormal_access', message);
  }
}

const HUMAN_TEXT = {
  login: {
    title: '로그인 필요',
    ask: '브라우저 창에서 카카오 계정으로 직접 로그인해 주세요. "로그인 상태 유지"를 켜 두면 다음 실행 때 다시 묻지 않습니다.',
    headless: '로그인이 풀려 있습니다. `npm run login` 을 실행해 브라우저 창에서 직접 로그인한 뒤 다시 실행해 주세요.',
  },
  extra_auth: {
    title: '관리자 추가인증 필요',
    ask: '브라우저 창에서 카카오톡 또는 SMS 인증을 직접 완료해 주세요.',
    headless: '관리자 추가인증이 필요합니다. `npm run login` 을 실행해 브라우저 창에서 직접 인증한 뒤 다시 실행해 주세요.',
  },
};

const ABNORMAL_TEXT =
  '관리자센터가 이상 접속 경고를 표시해 수집을 즉시 중단했습니다. 이번 집계는 저장하지 않았습니다. ' +
  '평소 쓰는 브라우저로 관리자센터에 들어가 계정 상태를 직접 확인해 주세요.';

/** 페이지 안으로 넘기는 설정. 직렬화할 수 있는 값만 고른다. */
export function pageCfg(cfg) {
  return {
    selectors: cfg.selectors,
    statuses: cfg.statuses,
    filterOpenerLabels: cfg.filterOpenerLabels,
    chatLinkPattern: cfg.chatLinkPattern,
    extraAuthTextPatterns: cfg.extraAuthTextPatterns,
    abnormalTextPatterns: cfg.abnormalTextPatterns,
    emptyStateTextPatterns: cfg.emptyStateTextPatterns,
    errorTextPatterns: cfg.errorTextPatterns,
  };
}

export function maskPath(pathname) {
  return pathname
    .split('/')
    .map((seg) => (/\d/.test(seg) || seg.startsWith('_') || seg.length > 24 ? ':id' : seg))
    .join('/');
}

export async function openSession(cfg, { headless = false } = {}) {
  const { chromium } = require('playwright');
  fs.mkdirSync(cfg.profileDir, { recursive: true });
  // 프로필 폴더를 재사용하므로 한 번 로그인하면 쿠키가 남는다. 계정 정보는 코드 어디에도 없다.
  const context = await chromium.launchPersistentContext(cfg.profileDir, {
    headless,
    channel: cfg.browserChannel || undefined,
    viewport: { width: 1280, height: 900 },
    locale: 'ko-KR',
    timezoneId: cfg.timezone,
  });
  const page = context.pages()[0] || (await context.newPage());
  const session = {
    context,
    page,
    collecting: false,
    lastRequestAt: 0,
    // 수집 중에 페이지가 보낸 GET 이외의 요청 기록(주소의 식별자는 가린다).
    nonGet: new Map(),
    blocked: new Map(),
    close: () => context.close().catch(() => {}),
  };
  const note = (map, req) => {
    try {
      const u = new URL(req.url());
      const k = `${req.method()} ${u.host}${maskPath(u.pathname)}`;
      map.set(k, (map.get(k) || 0) + 1);
    } catch {
      /* 주소를 해석할 수 없는 요청은 기록하지 않는다 */
    }
  };
  const isRead = (req) => ['GET', 'HEAD', 'OPTIONS'].includes(req.method());
  context.on('request', (req) => {
    session.lastRequestAt = Date.now();
    if (session.collecting && !isRead(req)) note(session.nonGet, req);
  });
  const patterns = cfg.readOnly.blockUrlPatterns.map((p) => new RegExp(p));
  if (patterns.length) {
    await context.route(
      (url) => patterns.some((re) => re.test(url.href)),
      (route) => {
        const req = route.request();
        if (!session.collecting || isRead(req)) return route.fallback();
        note(session.blocked, req);
        return route.abort('blockedbyclient');
      },
    );
  }
  return session;
}

export async function goto(session, cfg, url) {
  try {
    await session.page.goto(url, { waitUntil: 'domcontentloaded', timeout: cfg.limits.pageTimeoutMs });
  } catch (e) {
    throw new ScreenError('nav_failed', `관리자센터 주소를 열지 못했습니다: ${String(e.message).split('\n')[0]}`);
  }
}

/**
 * 지금 화면이 무엇인지 판별한다.
 * @returns {{state: 'chat_list'|'login'|'extra_auth'|'abnormal'|'error_screen'|'unknown'|'loading', frame?: import('playwright').Frame, st?: object}}
 */
export async function classify(session, cfg) {
  const page = session.page;
  const url = page.url();
  const onLogin = cfg.loginUrlPatterns.some((p) => new RegExp(p).test(url));
  let best = null;
  let abnormal = false;
  for (const frame of page.frames()) {
    let st;
    try {
      st = await frame.evaluate(inPage, { op: 'state', cfg: pageCfg(cfg) });
    } catch (e) {
      if (e instanceof ScreenError) throw e; // 중단 신호(이상 접속, 취소)는 그대로 올린다
      continue; // 페이지가 넘어가는 중
    }
    if (st.abnormal) abnormal = true;
    const score = st.authDialog ? 4 : st.rows > 0 ? 3 : st.empty ? 2 : st.authText ? 1 : 0;
    if (!best || score > best.score) best = { frame, st, score };
  }
  // 이상 접속 경고는 로그인 화면에 뜨는 경우가 많으므로 다른 판별보다 먼저 본다.
  if (abnormal) return { state: 'abnormal' };
  if (onLogin) return { state: 'login' };
  if (!best) return { state: 'loading' };
  const { frame, st } = best;
  if (st.authDialog) return { state: 'extra_auth', frame, st };
  if (st.rows > 0 || st.empty) return { state: 'chat_list', frame, st };
  if (st.authText) return { state: 'extra_auth', frame, st };
  if (st.error) return { state: 'error_screen', frame, st };
  return { state: 'unknown', frame, st };
}

const needsHuman = (state) => state === 'login' || state === 'extra_auth';

/**
 * 채팅 목록이 보일 때까지 기다린다.
 * 로그인이나 추가인증이 필요하면 interactive 일 때는 사람을 기다리고, 아니면 NeedsHuman 을 던진다.
 */
export async function ensureReady(session, cfg, { interactive, log }) {
  const page = session.page;
  let waitingFor = null;
  let humanDeadline = 0;
  let humanSeenSince = 0;
  let otherSince = 0;
  let renavs = 0;
  for (;;) {
    const c = await classify(session, cfg);
    if (c.state === 'abnormal') throw new AbnormalAccess(ABNORMAL_TEXT);
    if (c.state === 'chat_list') {
      if (waitingFor) log(`${HUMAN_TEXT[waitingFor].title}: 완료를 확인했습니다. 이어서 진행합니다.`);
      return c;
    }
    if (needsHuman(c.state)) {
      otherSince = 0;
      // 화면이 넘어가는 도중의 순간적인 오판을 피하려고, 같은 상태가 잠시 이어질 때만 받아들인다.
      if (!humanSeenSince) humanSeenSince = Date.now();
      if (Date.now() - humanSeenSince >= cfg.limits.humanConfirmMs) {
        const text = HUMAN_TEXT[c.state];
        if (!interactive) throw new NeedsHuman(c.state, text.headless);
        if (waitingFor !== c.state) {
          waitingFor = c.state;
          session.collecting = false;
          humanDeadline = Date.now() + cfg.humanWaitMinutes * 60_000;
          log(`\u0007[${text.title}] ${text.ask}`);
          log(`  자동화는 멈춘 상태입니다. 이 도구는 아이디·비밀번호·인증번호를 입력하지 않습니다. (최대 ${cfg.humanWaitMinutes}분 기다립니다)`);
        }
        if (Date.now() > humanDeadline) {
          throw new NeedsHuman(c.state, `${text.title}: ${cfg.humanWaitMinutes}분 안에 완료되지 않아 수집을 중단했습니다.`);
        }
      }
      await page.waitForTimeout(300);
      continue;
    }
    humanSeenSince = 0;
    if (!otherSince) otherSince = Date.now();
    // 사람이 인증을 진행 중일 수 있으므로, 사람을 기다리던 중이면 넉넉히 기다린 뒤에만 주소를 다시 연다.
    const grace = waitingFor ? cfg.limits.humanGraceMs : cfg.limits.unknownGraceMs;
    if (Date.now() - otherSince > grace) {
      if (renavs < 2) {
        renavs++;
        otherSince = 0;
        await goto(session, cfg, cfg.chatListUrl);
        continue;
      }
      if (c.state === 'error_screen') throw new ScreenError('error_screen', '관리자센터가 오류 화면을 표시했습니다. 잠시 뒤 다시 실행해 주세요.');
      let where = '';
      try {
        where = new URL(page.url()).pathname.split('/').slice(0, 3).join('/');
      } catch {
        /* 주소 없음 */
      }
      throw new ScreenError(
        'unknown_screen',
        `채팅 목록 화면을 알아보지 못했습니다(현재 위치: ${where || '알 수 없음'}). ` +
          'chatListUrl 의 채널 주소가 맞는지, 이 계정에 채널 권한이 있는지 확인해 주세요. ' +
          '주소가 맞다면 `npm run probe` 로 화면 구조를 저장한 뒤 config.json 의 selectors 를 맞춰야 합니다.',
      );
    }
    await page.waitForTimeout(300);
  }
}

/** 수집 중 확인용. 로그인이 풀렸거나 추가인증이 떴으면 Interrupted 를 던진다. */
export async function checkpoint(session, cfg) {
  let c = await classify(session, cfg);
  if (c.state === 'abnormal') throw new AbnormalAccess(ABNORMAL_TEXT);
  if (needsHuman(c.state)) {
    await session.page.waitForTimeout(Math.min(1500, cfg.limits.humanConfirmMs));
    c = await classify(session, cfg);
    if (c.state === 'abnormal') throw new AbnormalAccess(ABNORMAL_TEXT);
    if (needsHuman(c.state)) throw new Interrupted(c.state);
  }
  return c;
}

export function humanMessage(kind) {
  return HUMAN_TEXT[kind];
}
