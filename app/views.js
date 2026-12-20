// 앱 화면의 본문 HTML 을 만든다(메인 프로세스에서 돈다).
// 쓰는 값은 로컬 DB 의 집계와 분류 라벨뿐이다. 고객 이름이나 메시지 내용은 DB 에 없으므로 화면에도 없다.

import { boardParts, esc, num, pct, attrJson, fmtDate, fmtDur, fmtDayKey, lastMessageText, waitText } from '../src/dashboard.js';
import { waitHours, dayKey } from '../src/store.js';
import { addDays } from '../src/timeparse.js';
import { categoryBreakdown, dayLabel, hourGrid, niceScale, periodRange, responseSummary, topicTop, volumeSeries } from '../src/stats.js';
import { categoryLabel, topicLabel } from '../src/analysis.js';

const PERIODS = [
  ['today', '오늘'],
  ['week', '이번 주'],
  ['month', '이번 달'],
];
const r2 = (n) => Math.round(n * 100) / 100;
const fmtMinutes = (m) => fmtDur(m / 60);

function head(title, extra = '') {
  return `<header class="screen-head"><h1>${esc(title)}</h1>${extra}</header>`;
}

function needChannel() {
  return `<section class="card empty onboarding">
      <h2 class="section">채널을 먼저 추가해 주세요</h2>
      <p>설정에서 관리자센터 1:1 채팅 목록 주소를 넣으면 수집을 시작할 수 있습니다.</p>
      <p class="actions"><button class="btn primary" data-nav="settings">설정으로 가기</button></p>
    </section>`;
}

function periodFilter(period, range) {
  const buttons = PERIODS.map(([key, label]) => `<button type="button" class="seg" data-period="${key}" aria-pressed="${key === period}">${label}</button>`).join('');
  const span = range.from === range.to ? dayLabel(range.from) : `${dayLabel(range.from)} ~ ${dayLabel(range.to)}`;
  return `<div class="filters" role="group" aria-label="기간 선택"><div class="segs">${buttons}</div><span class="muted">${esc(span)}</span></div>`;
}

const tile = (label, value, note) => `<article class="card tile small"><h3>${esc(label)}</h3><p class="value">${value}</p><p class="delta muted">${note}</p></article>`;
const tableView = (headCells, rows) =>
  `<details class="tv"><summary>표로 보기</summary><div class="scroll"><table><thead><tr>${headCells}</tr></thead><tbody>${rows}</tbody></table></div></details>`;

// ---------------------------------------------------------------- 현황
function dashboardScreen(ctx) {
  const { db, channel, cfg } = ctx;
  if (!channel) return head('현황') + needChannel();
  const p = boardParts(db.board(channel.id), cfg, {
    emptyHint: '아직 수집한 자료가 없습니다. 왼쪽의 "지금 수집"을 누르면 앱이 관리자센터 화면을 읽어 현황을 채웁니다. 처음에는 로그인 화면이 열립니다.',
  });
  const body = p.empty || [p.tiles, p.unanswered, p.verify].join('\n');
  return `${head(channel.name ? `${channel.name} 현황` : '현황', p.collected)}\n${p.banners.join('\n')}\n${body}`;
}

// ---------------------------------------------------------------- 통계
/** 기간별 문의량 세로 막대. 오늘은 시간대별, 이번 주·이번 달은 날짜별. */
function volumeChart(vol, range) {
  const scale = niceScale(vol.max);
  const y = (v) => r2((v / scale.top) * 100);
  const every = vol.unit === 'hour' ? 3 : vol.buckets.length > 10 ? 5 : 1;
  const showLabel = (b, i) => {
    if (vol.unit === 'hour') return i % every === 0;
    if (every === 1) return true;
    const day = Number(b.key.slice(8));
    return day === 1 || day % every === 0;
  };
  const labelAll = vol.buckets.length <= 7;
  const cols = vol.buckets
    .map((b) => {
      const tip = { t: b.long, rows: [{ value: `${num(b.count)}건`, name: '문의' }] };
      const val = b.count && (labelAll || b.count === vol.max) ? `<span class="col-val" style="bottom:${y(b.count)}%">${num(b.count)}</span>` : '';
      return `<div class="col" tabindex="0" data-tip="${attrJson(tip)}">${b.count ? `<span class="col-bar" data-mark style="height:${y(b.count)}%"></span>` : '<span class="col-zero" data-mark></span>'}${val}</div>`;
    })
    .join('');
  const grid = scale.ticks
    .filter((t) => t > 0)
    .map((t) => `<div class="grid" style="bottom:${y(t)}%"></div>`)
    .join('');
  const yTicks = scale.ticks.map((t) => `<span style="bottom:${y(t)}%">${num(t)}</span>`).join('');
  const xLabels = vol.buckets.map((b, i) => `<span>${showLabel(b, i) ? esc(b.label) : ''}</span>`).join('');
  const unitName = vol.unit === 'hour' ? '시간대' : '날짜';
  const rows = vol.buckets.map((b) => `<tr><td>${esc(b.long)}</td><td class="n">${num(b.count)}</td></tr>`).join('');
  return `<div class="cols">
        <div class="yaxis" style="width:${String(num(scale.top)).length}ch" aria-hidden="true">${yTicks}</div>
        <div class="cols-plot" role="img" aria-label="${esc(range.label)} ${unitName}별 문의량 막대그래프. 같은 값이 아래 표로 보기에 있습니다.">${grid}${cols}</div>
        <div class="cols-x" aria-hidden="true">${xLabels}</div>
      </div>
      ${vol.unknown ? `<p class="foot">들어온 시각을 분 단위로 알 수 없는 ${num(vol.unknown)}건은 그래프에서 빠져 있습니다.</p>` : ''}
      ${tableView(`<th>${unitName}</th><th class="n">문의</th>`, rows)}`;
}

/** 요일(월~일) × 시간대 문의량. 진할수록 많다. */
function heatChart(grid) {
  const level = (c) => (c === 0 ? 0 : Math.max(1, Math.ceil((c / grid.max) * 4)));
  const hours = Array.from({ length: 24 }, (_, h) => h);
  const headRow = `<span></span>${hours.map((h) => `<span class="h-col" aria-hidden="true">${h % 3 === 0 ? h : ''}</span>`).join('')}`;
  const body = grid.rows
    .map(
      (row) =>
        `<span class="h-row" aria-hidden="true">${row.label}</span>` +
        row.cells
          .map((c, h) => {
            const tip = { t: `${row.label}요일 ${h}시~${h + 1}시`, rows: [{ value: `${num(c)}건`, name: '문의' }] };
            return `<span class="cell l${level(c)}"${c ? ' tabindex="0"' : ''} data-tip="${attrJson(tip)}"></span>`;
          })
          .join(''),
    )
    .join('');
  const rows = grid.rows.map((row) => `<tr><td>${row.label}</td>${row.cells.map((c) => `<td class="n">${c ? num(c) : '·'}</td>`).join('')}<td class="n">${num(row.total)}</td></tr>`).join('');
  return `<div class="heat" role="img" aria-label="요일과 시간대별 문의량. 칸이 진할수록 문의가 많습니다. 같은 값이 아래 표로 보기에 있습니다.">${headRow}${body}</div>
      <div class="scale" aria-hidden="true"><span>적음</span>${[1, 2, 3, 4].map((l) => `<span class="cell l${l}"></span>`).join('')}<span>많음 (최대 ${num(grid.max)}건)</span></div>
      <p class="foot">가로는 시각(0~23시), 세로는 요일입니다. 들어온 시각을 분 단위로 아는 문의 ${num(grid.known)}건만 넣었습니다.${grid.unknown ? ` 시각을 모르는 ${num(grid.unknown)}건은 빠져 있습니다.` : ''}</p>
      ${tableView(`<th>요일</th>${hours.map((h) => `<th class="n">${h}시</th>`).join('')}<th class="n">합계</th>`, rows)}`;
}

function unansweredDeltaTile(board) {
  const { latest, history } = board;
  const today = history.days[latest.date];
  const prevDate = Object.keys(history.days)
    .filter((d) => d < latest.date)
    .sort()
    .pop();
  if (!today || !prevDate) return tile('어제 대비 미응답', '–', '비교할 이전 기록이 없습니다. 이틀 이상 수집하면 나타납니다.');
  const prev = history.days[prevDate];
  const d = today.counts.unanswered - prev.counts.unanswered;
  const isYesterday = prevDate === addDays(latest.date, -1);
  const base = isYesterday ? '어제' : fmtDayKey(prevDate);
  const value =
    d === 0
      ? '변동 없음'
      : `<span class="arrow ${d > 0 ? 'bad' : 'good'}" aria-hidden="true">${d > 0 ? '▲' : '▼'}</span> ${num(Math.abs(d))}<span class="unit">건 ${d > 0 ? '늘어남' : '줄어듦'}</span>`;
  return tile(`${base} 대비 미응답`, value, `${esc(base)} ${num(prev.counts.unanswered)}건 → ${esc(fmtDayKey(latest.date))} ${num(today.counts.unanswered)}건`);
}

function statsScreen(ctx, period) {
  const { db, channel, cfg, now } = ctx;
  if (!channel) return head('통계') + needChannel();
  const board = db.board(channel.id);
  const p = boardParts(board, cfg, { emptyHint: '아직 수집한 자료가 없습니다. 수집을 한 번 하면 통계가 나타납니다.' });
  if (p.empty) return `${head('통계')}\n${p.banners.join('\n')}\n${p.empty}`;

  const today = dayKey(now, cfg.timezone);
  const range = periodRange(period, today);
  const events = db.events(channel.id, range.from, range.to);
  const vol = volumeSeries(events, range);
  const resp = responseSummary(events);
  const observed = events.filter((e) => e.source === 'observed').length;
  const recent = db.events(channel.id, addDays(today, -27), today);
  const grid = hourGrid(recent);

  const tiles = [
    tile(`${range.label} 들어온 문의`, `${num(vol.total)}<span class="unit">건</span>`, `미응답 상태로 확인 ${num(observed)}건 · 답변된 뒤 확인 ${num(vol.total - observed)}건`),
    tile(
      '평균 첫 응답 시간 (추정)',
      resp.n ? esc(fmtMinutes(resp.averageMinutes)) : '–',
      resp.n ? `중앙값 ${esc(fmtMinutes(resp.medianMinutes))} · 응답 시각을 확인한 ${num(resp.n)}건` : '미응답으로 확인된 문의가 다음 수집에서 답변됨으로 바뀌면 계산됩니다.',
    ),
  ].join('\n');

  return `${head('통계', p.collected)}
    ${p.banners.join('\n')}
    <h2 class="group">기간별 문의</h2>
    ${periodFilter(period, range)}
    <section class="tiles" aria-label="${esc(range.label)} 문의 요약">${tiles}</section>
    <figure class="card">
      <h2 class="section">${esc(range.label)} 문의량 <span class="muted">${vol.unit === 'hour' ? '시간대별' : '날짜별'} · ${num(vol.total)}건</span></h2>
      ${vol.total ? volumeChart(vol, range) : `<p class="none">${esc(range.label)} 들어온 문의로 확인된 것이 없습니다.</p>`}
      <p class="foot">수집할 때 미응답이던 문의와, 두 수집 사이에 들어와 이미 답변된 문의를 센 값입니다. 수집을 하루 최대 3회만 하므로 실제 문의 수보다 적을 수 있습니다. 응답 시간은 채팅 목록에 보이는 마지막 메시지 시각으로 잰 추정값입니다.</p>
    </figure>
    <h2 class="group">요일·시간대별 문의량 <span class="muted">최근 4주</span></h2>
    <figure class="card">
      ${grid.known ? heatChart(grid) : '<p class="none">들어온 시각을 아는 문의가 아직 없습니다.</p>'}
    </figure>
    <h2 class="group">미응답 통계</h2>
    <section class="tiles" aria-label="미응답 변화">${unansweredDeltaTile(board)}</section>
    ${p.stats.replace('<h2 class="group">미응답 통계</h2>', '')}
    ${p.history}`;
}

// ------------------------------------------------------------ 상담 분석
const REASON_BADGE = {
  complaint: '<span class="badge critical"><span aria-hidden="true">⚠</span> 불만</span>',
  urgent: '<span class="badge warning"><span aria-hidden="true">!</span> 급함</span>',
};

/** 주의 대화: 불만·급함으로 분류됐거나 기준 시간을 넘긴 미응답. 고객을 알아볼 수 있는 값은 없다. */
function attentionList(latest, cfg, tz) {
  const items = [];
  latest.unanswered.forEach((it, i) => {
    const w = waitHours(it, latest.collectedAt);
    const overdue = Boolean(w && w.min >= cfg.overdueHours);
    if (!it.complaint && !it.urgent && !overdue) return;
    items.push({ it, order: i + 1, w, overdue, weight: (it.complaint ? 2 : 0) + (it.urgent ? 2 : 0) + (overdue ? 1 : 0) });
  });
  const count = { complaint: items.filter((x) => x.it.complaint).length, urgent: items.filter((x) => x.it.urgent).length, overdue: items.filter((x) => x.overdue).length };
  if (!items.length) return { count, html: '<p class="none">지금 주의가 필요한 미응답 상담이 없습니다.</p>' };
  items.sort((a, b) => b.weight - a.weight || a.order - b.order);
  const shown = items.slice(0, 50);
  const rows = shown
    .map(({ it, order, w, overdue }) => {
      const badges = [it.complaint ? REASON_BADGE.complaint : '', it.urgent ? REASON_BADGE.urgent : '', overdue ? `<span class="badge critical"><span aria-hidden="true">⚠</span> ${cfg.overdueHours}시간 초과</span>` : '']
        .filter(Boolean)
        .join(' ');
      return `<tr${overdue ? ' class="overdue"' : ''}><td>${badges}</td><td>${esc(it.category ? categoryLabel(it.category) : '분류 안 됨')}</td><td>${esc(it.topic ? topicLabel(it.topic) : '–')}</td><td>${esc(lastMessageText(it, tz, latest.collectedAt))}</td><td class="n">${esc(waitText(w))}</td><td class="n">${order}번째</td></tr>`;
    })
    .join('\n');
  return {
    count,
    html: `<div class="scroll"><table>
        <thead><tr><th>주의 사유</th><th>문의 유형</th><th>주제</th><th>마지막 메시지</th><th class="n">기다린 시간</th><th class="n">미응답 목록 순서</th></tr></thead>
        <tbody>${rows}</tbody></table></div>
        <p class="foot">${items.length > shown.length ? `주의 사유가 많은 순으로 ${shown.length}건만 표시했습니다. ` : ''}순서는 현황 화면의 미응답 목록(오래 기다린 순)에서 몇 번째인지입니다. 고객 이름과 메시지 내용은 표시하지 않습니다.</p>`,
  };
}

/** 순위 막대(유형 비율, 자주 묻는 질문). */
function rankBars(items, { wide = false, nameHead }) {
  const max = Math.max(0, ...items.map((i) => i.count));
  const bars = items
    .map((i, idx) => {
      const tip = { t: i.label, rows: [{ value: `${num(i.count)}건`, name: `분류된 문의의 ${pct(i.share)}` }] };
      const width = max ? r2((i.count / max) * 100) : 0;
      const name = wide ? `${idx + 1}. ${i.label}` : i.label;
      return (
        `<div class="bar-row${wide ? ' wide' : ''}" tabindex="0" data-tip="${attrJson(tip)}"><span class="bar-name" title="${esc(i.label)}">${esc(name)}</span>` +
        `<span class="bar-track pctval">${i.count ? `<span class="bar" data-mark style="width:${width}%"></span>` : ''}` +
        `<span class="bar-val${i.count ? '' : ' muted'}" style="left:${width}%">${num(i.count)}건 · ${pct(i.share)}</span></span></div>`
      );
    })
    .join('');
  const rows = items.map((i, idx) => `<tr><td>${wide ? `${idx + 1}. ` : ''}${esc(i.label)}</td><td class="n">${num(i.count)}</td><td class="n">${pct(i.share)}</td></tr>`).join('');
  return `<div class="bars">${bars}</div>${tableView(`<th>${nameHead}</th><th class="n">건수</th><th class="n">비율</th>`, rows)}`;
}

function analysisScreen(ctx, period) {
  const { db, channel, cfg, now } = ctx;
  if (!channel) return head('상담 분석') + needChannel();
  const board = db.board(channel.id);
  const p = boardParts(board, cfg, { emptyHint: '아직 수집한 자료가 없습니다. 수집을 한 번 하면 분석이 나타납니다.' });
  if (p.empty) return `${head('상담 분석')}\n${p.banners.join('\n')}\n${p.empty}`;

  const { latest } = board;
  const att = attentionList(latest, cfg, p.tz);
  const range = periodRange(period, dayKey(now, cfg.timezone));
  const events = db.events(channel.id, range.from, range.to);
  const cats = categoryBreakdown(events);
  const topics = topicTop(events, 10);
  const unlabeled = events.length - cats.total;

  return `${head('상담 분석', p.collected)}
    ${p.banners.join('\n')}
    <section class="card">
      <h2 class="section">주의 대화 <span class="muted">지금 미응답 ${num(latest.unanswered.length)}건 중 · 불만 ${num(att.count.complaint)}건 · 급함 ${num(att.count.urgent)}건 · ${cfg.overdueHours}시간 초과 ${num(att.count.overdue)}건</span></h2>
      ${att.html}
    </section>
    <h2 class="group">문의 내용 분석</h2>
    ${periodFilter(period, range)}
    <div class="two">
      <figure class="card">
        <h2 class="section">문의 유형 비율 <span class="muted">${esc(range.label)} · 분류된 문의 ${num(cats.total)}건</span></h2>
        ${cats.total ? rankBars(cats.items, { nameHead: '문의 유형' }) : `<p class="none">${esc(range.label)} 분류된 문의가 없습니다.</p>`}
      </figure>
      <figure class="card">
        <h2 class="section">자주 묻는 질문 TOP 10 <span class="muted">${esc(range.label)} · 주제가 잡힌 문의 ${num(topics.total)}건</span></h2>
        ${topics.items.length ? rankBars(topics.items, { wide: true, nameHead: '질문 주제' }) : `<p class="none">${esc(range.label)} 주제가 잡힌 문의가 없습니다.</p>`}
      </figure>
    </div>
    <section class="card">
      <h2 class="section">분석 방식</h2>
      <ul class="insights">
        <li>미응답 상담의 마지막 메시지 미리보기를 읽어, 이름·전화번호·이메일 같은 개인정보를 먼저 가린 뒤 낱말로 분류합니다.</li>
        <li>분류가 끝나면 메시지 내용은 버리고 유형·주제·급함·불만 여부만 이 PC에 저장합니다. 그래서 질문 목록은 고객이 쓴 문장이 아니라 미리 정해 둔 주제 이름입니다.</li>
        <li>채팅방을 열지 않으므로(열면 읽음 처리가 됩니다) 목록에 보이는 마지막 메시지 한 줄만 보고 분류합니다. 답변이 끝난 뒤에 확인된 문의${unlabeled ? ` ${num(unlabeled)}건` : ''}은 내용을 읽지 못해 분류에서 빠집니다.</li>
      </ul>
    </section>`;
}

// ---------------------------------------------------------------- 설정
const INTERVAL_OPTIONS = [
  [0, '수동', '"지금 수집"을 누를 때만 수집합니다.'],
  [24, '하루 1번', '앱이 켜져 있으면 24시간마다 수집합니다.'],
  [12, '하루 2번', '앱이 켜져 있으면 12시간마다 수집합니다.'],
  [8, '하루 3번', '앱이 켜져 있으면 8시간마다 수집합니다.'],
];
const ATTEMPT_RESULT = {
  login: '로그인 필요',
  extra_auth: '추가인증 필요',
  abnormal_access: '이상 접속 경고로 중단',
  cancelled: '취소함',
};

function shortUrl(url) {
  try {
    const u = new URL(url);
    return u.host + u.pathname;
  } catch {
    return url;
  }
}

function settingsScreen(ctx) {
  const { db, cfg, status, dataDir } = ctx;
  const s = db.settings();
  const paused = db.paused();

  const pausedCard = paused
    ? `<section class="card banner critical" role="alert">
        <strong><span aria-hidden="true">✕</span> 수집이 멈춰 있습니다</strong>
        <span>${esc(fmtDate(paused.at, cfg.timezone))}에 관리자센터가 이상 접속 경고를 표시해 수집을 멈췄습니다. 평소 쓰는 브라우저로 관리자센터에 들어가 계정 상태를 직접 확인한 뒤, 문제가 없을 때만 아래 버튼으로 다시 허용해 주세요. 앱은 경고를 넘기거나 닫지 않습니다.</span>
        <p class="actions"><button class="btn" data-act="resume" data-confirm="관리자센터에서 계정 상태를 직접 확인하셨나요? 확인을 누르면 다시 수집할 수 있게 됩니다.">확인했습니다, 다시 수집 허용</button></p>
      </section>`
    : '';

  const channelRows = s.channels
    .map(
      (c) => `<li class="chan">
          <label><input type="radio" name="active-channel" value="${esc(c.id)}" data-act-change="channel-select"${c.id === s.activeId ? ' checked' : ''}> <strong>${esc(c.name || '이름 없는 채널')}</strong></label>
          <code>${esc(shortUrl(c.url))}</code>
          <span class="actions"><button class="btn small" data-edit="${attrJson(c)}">수정</button>
          <button class="btn small" data-act="channel-remove" data-payload="${esc(c.id)}" data-confirm="이 채널과 이 채널의 수집 자료를 이 PC에서 지웁니다. 계속할까요?">삭제</button></span>
        </li>`,
    )
    .join('\n');

  const intervals = INTERVAL_OPTIONS.map(
    ([hours, label, note]) =>
      `<label class="opt"><input type="radio" name="interval" value="${hours}" data-act-change="interval"${s.intervalHours === hours ? ' checked' : ''}> <span><strong>${label}</strong> <span class="muted">${note}</span></span></label>`,
  ).join('\n');

  const loginLine =
    status.login === 'ok'
      ? '<p class="state"><span class="good" aria-hidden="true">✓</span> 로그인되어 있습니다.</p>'
      : status.login === 'needed'
        ? `<p class="state"><span class="badge warning"><span aria-hidden="true">!</span> ${status.loginKind === 'extra_auth' ? '관리자 추가인증이 필요합니다' : '로그인이 필요합니다'}</span></p>`
        : '<p class="state muted">아직 확인하지 않았습니다. 수집을 시작하거나 아래 버튼을 누르면 확인합니다.</p>';

  const attempts = db.recentAttempts(10);
  const attemptRows = attempts
    .map((a) => {
      const result = a.ok === 1 ? '성공' : a.ok == null ? '끝나지 않음' : ATTEMPT_RESULT[a.reason] || '실패';
      return `<tr><td>${esc(fmtDate(a.startedAt, cfg.timezone))}</td><td>${esc(result)}</td><td>${a.counted ? '셈' : '세지 않음'}</td><td class="wrap">${esc(a.message || '')}</td></tr>`;
    })
    .join('\n');

  return `${head('설정')}
    ${pausedCard}
    <section class="card">
      <h2 class="section">채널 선택</h2>
      ${s.channels.length ? `<ul class="chans">${channelRows}</ul>` : '<p class="none">아직 추가한 채널이 없습니다. 아래에 채널을 추가해 주세요.</p>'}
      <form class="form" data-form="channel">
        <h3 data-form-title>채널 추가</h3>
        <input type="hidden" name="id" value="">
        <label>채널 이름 <input name="name" maxlength="40" placeholder="예: 우리가게"></label>
        <label>1:1 채팅 목록 주소 <input name="url" required placeholder="https://center-pf.kakao.com/_xxxxx/chats" spellcheck="false" autocomplete="off"></label>
        <p class="form-msg" data-form-msg role="alert" hidden></p>
        <p class="actions"><button class="btn primary" type="submit">저장</button> <button class="btn" type="reset" data-form-reset>새로 입력</button></p>
      </form>
      <p class="foot">평소 쓰는 브라우저로 카카오톡 채널 관리자센터에 들어가 1:1 채팅 목록을 연 뒤, 주소창의 주소를 복사해 붙여 넣어 주세요. 이 주소에는 비밀번호나 인증 정보가 들어 있지 않습니다.</p>
    </section>
    <section class="card">
      <h2 class="section">수집 주기</h2>
      <div class="opts" role="radiogroup" aria-label="수집 주기">${intervals}</div>
      <p class="foot">자동이든 수동이든 합쳐서 하루 ${status.quota.limit}회까지만 수집합니다. 오늘은 ${status.quota.used}회 수집했습니다. 자동 수집은 앱이 켜져 있는 동안에만 합니다.</p>
    </section>
    <section class="card">
      <h2 class="section">로그인 상태</h2>
      ${loginLine}
      <p class="actions">
        <button class="btn" data-act="login-check"${paused ? ' disabled' : ''}>로그인 상태 확인</button>
        <button class="btn primary" data-act="login-open">다시 로그인</button>
        <button class="btn" data-act="login-clear" data-confirm="이 PC에 저장된 카카오 로그인 상태를 지웁니다. 다음에 다시 로그인해야 합니다. 계속할까요?">로그인 정보 지우기</button>
      </p>
      <p class="foot">로그인과 관리자 추가인증은 앱 안에 열리는 관리자센터 화면에서 직접 합니다. 이 앱은 아이디·비밀번호·인증번호를 묻지도 저장하지도 않고, 인증 단계를 건너뛰지 않습니다.</p>
      <p class="foot">${
        status.sessionEncrypted === false
          ? '<span class="badge warning"><span aria-hidden="true">!</span> 저장 안 함</span> 이 PC에서는 운영체제 암호화를 쓸 수 없어 로그인 상태를 디스크에 저장하지 않습니다. 앱을 켤 때마다 다시 로그인해야 합니다.'
          : '로그인 상태(쿠키)는 이 PC의 앱 전용 저장소에, 지금 Windows 사용자 계정에 묶인 키로 암호화되어 남습니다. 로그인할 때 "로그인 상태 유지"를 켜 두면 다음 실행부터 다시 묻지 않습니다.'
      }</p>
    </section>
    <section class="card">
      <h2 class="section">저장된 자료</h2>
      <p>모든 자료는 이 PC의 아래 폴더에만 저장됩니다. 다른 서버로 보내지 않습니다.</p>
      <p><code>${esc(dataDir)}</code></p>
      <ul class="insights">
        <li>저장하는 것: 상태별 상담 수, 미응답 상담의 마지막 메시지 시각, 문의 유형·주제 분류 결과, 수집 기록</li>
        <li>저장하지 않는 것: 고객 이름, 전화번호, 메시지 내용, 채팅방 주소</li>
      </ul>
      <p class="actions">
        <button class="btn" data-act="open-data-folder">폴더 열기</button>
        <button class="btn" data-act="data-clear" data-confirm="지금 선택한 채널의 수집 자료(현황, 통계, 분석)를 이 PC에서 지웁니다. 계속할까요?"${ctx.channel ? '' : ' disabled'}>이 채널의 수집 자료 지우기</button>
      </p>
    </section>
    <details class="card">
      <summary>문제 해결</summary>
      <h3>최근 수집 기록</h3>
      ${
        attempts.length
          ? `<div class="scroll"><table><thead><tr><th>시작</th><th>결과</th><th>하루 횟수</th><th>내용</th></tr></thead><tbody>${attemptRows}</tbody></table></div>`
          : '<p class="muted">아직 수집한 적이 없습니다.</p>'
      }
      <h3>화면을 알아보지 못할 때</h3>
      <p>관리자센터 화면 구조가 예상과 달라 필터나 목록을 찾지 못하면, 화면 구조를 글자를 가린 채로 파일에 저장해 원인을 찾을 수 있습니다. 필터 이름이나 선택자는 위 폴더의 <code>config.json</code> 으로 맞춥니다.</p>
      <p class="actions"><button class="btn" data-act="probe"${ctx.channel && !paused ? '' : ' disabled'}>화면 구조 저장</button></p>
    </details>`;
}

const SCREENS = { dashboard: dashboardScreen, stats: statsScreen, analysis: analysisScreen, settings: settingsScreen };

/** @returns {{screen: string, period: string, html: string}} */
export function renderScreen({ screen, period }, ctx) {
  const name = Object.hasOwn(SCREENS, screen) ? screen : 'dashboard';
  const per = PERIODS.some(([k]) => k === period) ? period : 'week';
  return { screen: name, period: per, html: SCREENS[name](ctx, per) };
}
