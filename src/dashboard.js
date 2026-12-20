// 저장된 집계로 현황판 HTML 한 장을 만든다. 서버 없이 파일을 브라우저로 열면 된다.

import fs from 'node:fs';
import path from 'node:path';
import { STATUS_KEYS } from './config.js';
import { loadBoardData, compareWithPrevious, waitHours, overdueCounts } from './store.js';

const esc = (v) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const num = (n) => Number(n).toLocaleString('ko-KR');

const yearOf = (iso, tz) => new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric' }).format(new Date(iso));

/** refIso 와 연도가 다르면 연도를 함께 적는다(작년 12월을 올해 12월로 읽지 않게). */
function fmtDate(iso, tz, withTime = true, refIso = null) {
  const opt = { timeZone: tz, month: 'long', day: 'numeric', weekday: 'short' };
  if (refIso && yearOf(iso, tz) !== yearOf(refIso, tz)) {
    opt.year = 'numeric';
    delete opt.weekday;
  }
  if (withTime) Object.assign(opt, { hour: 'numeric', minute: '2-digit', hour12: true });
  return new Intl.DateTimeFormat('ko-KR', opt).format(new Date(iso));
}
function fmtDayKey(key) {
  const [, m, d] = key.split('-').map(Number);
  return `${m}월 ${d}일`;
}
function fmtDur(hours) {
  const mins = Math.round(hours * 60);
  if (mins < 60) return `${mins}분`;
  const h = Math.floor(mins / 60);
  if (h < 24) return mins % 60 ? `${h}시간 ${mins % 60}분` : `${h}시간`;
  return h % 24 ? `${Math.floor(h / 24)}일 ${h % 24}시간` : `${Math.floor(h / 24)}일`;
}

function lastMessageText(item, tz, ref) {
  if (!item.lastMessageAt) return '시각을 읽지 못함';
  if (item.precision === 'day') return `${fmtDate(item.lastMessageAt, tz, false, ref)} · 시각 모름`;
  if (item.precision === 'hour') return `${fmtDate(item.lastMessageAtLatest || item.lastMessageAt, tz, true, ref)} 무렵`;
  return fmtDate(item.lastMessageAt, tz, true, ref);
}

const DELTA_BAD_WHEN_UP = { unread: true, unanswered: true };

function deltaHtml(key, cmp) {
  if (!cmp) return '<p class="delta muted">비교할 이전 기록 없음</p>';
  const d = cmp.delta[key];
  const base = cmp.isYesterday ? '어제' : fmtDayKey(cmp.prevDate);
  if (d === 0) return `<p class="delta muted">${esc(base)}와 같음</p>`;
  const up = d > 0;
  const tone = DELTA_BAD_WHEN_UP[key] ? (up ? 'bad' : 'good') : 'neutral';
  return `<p class="delta"><span class="arrow ${tone}" aria-hidden="true">${up ? '▲' : '▼'}</span> ${esc(base)}보다 ${num(Math.abs(d))}건 ${up ? '늘어남' : '줄어듦'}</p>`;
}

const FAILURE_TITLE = {
  login: '로그인이 풀려 수집하지 못했습니다',
  extra_auth: '관리자 추가인증이 필요해 수집하지 못했습니다',
};

/**
 * @param {{latest: object|null, history: object, status: object|null}} data
 * @param {object} cfg
 */
export function renderDashboard(data, cfg) {
  const { latest, history, status } = data;
  const tz = (latest && latest.timezone) || cfg.timezone;
  const titles = Object.fromEntries(STATUS_KEYS.map((k) => [k, cfg.statuses[k].title]));
  const heading = cfg.channelName ? `${cfg.channelName} 고객응대 현황판` : '고객응대 현황판';

  const banners = [];
  if (status && status.ok === false) {
    const title = FAILURE_TITLE[status.reason] || '마지막 수집이 실패했습니다';
    const basis = latest ? ` 아래 숫자는 ${fmtDate(latest.collectedAt, tz)} 수집분입니다.` : '';
    banners.push(
      `<div class="banner critical" role="alert"><strong><span aria-hidden="true">✕</span> ${esc(title)}</strong>` +
        `<span>${esc(fmtDate(status.lastAttemptAt, tz))} 시도. ${esc(status.message || '')}${esc(basis)}</span></div>`,
    );
  }
  if (latest) {
    for (const w of latest.notes.warnings || []) {
      banners.push(`<div class="banner warning"><strong><span aria-hidden="true">!</span> 확인 필요</strong><span>${esc(w)}</span></div>`);
    }
  }

  let body;
  if (!latest) {
    body = '<section class="card empty"><p>아직 수집한 자료가 없습니다. PC에서 <code>npm run collect</code> 를 실행하면 여기에 현황이 나타납니다.</p></section>';
  } else {
    const cmp = compareWithPrevious(history, latest.date);
    const od = overdueCounts(latest, cfg.overdueHours);

    const tiles = STATUS_KEYS.map((k) => {
      let extra = '';
      if (k === 'unanswered') {
        if (od.sure > 0) extra += `<p class="tile-flag"><span class="badge critical"><span aria-hidden="true">⚠</span> ${cfg.overdueHours}시간 초과 ${num(od.sure)}건</span></p>`;
        if (od.maybe > 0) extra += `<p class="tile-flag"><span class="badge warning"><span aria-hidden="true">?</span> 초과 가능 ${num(od.maybe)}건</span></p>`;
      }
      return `<article class="card tile${k === 'unanswered' ? ' tile-main' : ''}">
        <h2>${esc(titles[k])}</h2>
        <p class="value">${num(latest.counts[k])}<span class="unit">건</span></p>
        ${deltaHtml(k, cmp)}${extra}
      </article>`;
    }).join('\n');

    const rows = latest.unanswered
      .map((it, i) => {
        const w = waitHours(it, latest.collectedAt);
        let level = '';
        let flag = '';
        if (w && w.min >= cfg.overdueHours) {
          level = ' class="overdue"';
          flag = `<span class="badge critical"><span aria-hidden="true">⚠</span> ${cfg.overdueHours}시간 초과</span>`;
        } else if (w && w.max >= cfg.overdueHours) {
          level = ' class="maybe"';
          flag = `<span class="badge warning"><span aria-hidden="true">?</span> ${cfg.overdueHours}시간 초과 가능</span>`;
        }
        const wait = !w ? '알 수 없음' : w.max - w.min < 0.02 ? fmtDur(w.max) : `${fmtDur(w.min)} ~ ${fmtDur(w.max)}`;
        const state = it.unread ? '미응답 · 읽지 않음' : '미응답';
        return `<tr${level}><td class="n">${i + 1}</td><td>${esc(lastMessageText(it, tz, latest.collectedAt))}</td><td class="n">${esc(wait)}</td><td>${esc(state)}</td><td>${flag}</td></tr>`;
      })
      .join('\n');
    const list = latest.unanswered.length
      ? `<div class="scroll"><table>
          <thead><tr><th class="n">순서</th><th>마지막 메시지</th><th class="n">기다린 시간</th><th>상담 상태</th><th>표시</th></tr></thead>
          <tbody>${rows}</tbody></table></div>
          <p class="foot">기다린 시간은 수집 시점 기준입니다. 목록에 날짜만 나오는 상담은 정확한 시각을 알 수 없어 범위로 표시합니다.</p>`
      : '<p class="none">미응답 상담이 없습니다.</p>';

    const days = Object.values(history.days)
      .sort((a, b) => b.date.localeCompare(a.date))
      .slice(0, 14);
    const histRows = days
      .map(
        (d) =>
          `<tr><td>${esc(fmtDayKey(d.date))}${d.date === latest.date ? ' (오늘)' : ''}</td>` +
          STATUS_KEYS.map((k) => `<td class="n">${num(d.counts[k])}</td>`).join('') +
          `<td class="n">${num(d.overdue)}</td></tr>`,
      )
      .join('\n');

    const verifyRows = STATUS_KEYS.map((k) => {
      const shown = latest.displayed[k];
      const result = shown == null ? '<span class="muted">화면에 숫자 없음</span>' : shown === latest.counts[k] ? '<span aria-hidden="true">✓</span> 일치' : '<strong><span aria-hidden="true">✕</span> 불일치</strong>';
      return `<tr><td>${esc(titles[k])}</td><td class="n">${num(latest.counts[k])}</td><td class="n">${shown == null ? '–' : num(shown)}</td><td>${result}</td></tr>`;
    }).join('\n');
    const reqs = latest.notes.nonGetRequests || [];
    const reqHtml = reqs.length
      ? `<ul class="reqs">${reqs.map((r) => `<li><code>${esc(r.request)}</code> ${num(r.count)}회</li>`).join('')}</ul>`
      : '<p class="muted">없음</p>';

    body = `
    <section class="tiles" aria-label="상태별 상담 수">${tiles}</section>
    <section class="card">
      <h2 class="section">미응답 상담 <span class="muted">오래 기다린 순 · ${num(latest.unanswered.length)}건</span></h2>
      ${list}
    </section>
    <section class="card">
      <h2 class="section">날짜별 기록 <span class="muted">최근 ${days.length}일</span></h2>
      <div class="scroll"><table>
        <thead><tr><th>날짜</th>${STATUS_KEYS.map((k) => `<th class="n">${esc(titles[k])}</th>`).join('')}<th class="n">${cfg.overdueHours}시간 초과</th></tr></thead>
        <tbody>${histRows}</tbody></table></div>
    </section>
    <details class="card">
      <summary>관리자센터 화면과 대조</summary>
      <div class="scroll"><table>
        <thead><tr><th>상태</th><th class="n">목록에서 센 수</th><th class="n">화면에 표시된 수</th><th>결과</th></tr></thead>
        <tbody>${verifyRows}</tbody></table></div>
      <p class="foot">관리자센터 화면에 건수가 따로 표시되지 않는 상태는 자동으로 대조할 수 없습니다.</p>
      <h3>수집 중 페이지가 보낸 GET 이외의 요청</h3>
      ${reqHtml}
      <p class="foot">이 도구는 필터와 다음 페이지 버튼만 누릅니다. 위 목록은 그동안 관리자센터 페이지가 스스로 보낸 요청으로, 주소의 식별자는 가렸습니다.</p>
    </details>`;
  }

  const collected = latest
    ? `<p class="collected">수집 <time id="collected" datetime="${esc(latest.collectedAt)}">${esc(fmtDate(latest.collectedAt, tz))}</time> <span id="age" class="muted"></span></p>`
    : '';

  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(heading)}</title>
<style>
.viz-root {
  color-scheme: light;
  --plane: #f9f9f9; --surface: #ffffff; --ink: #191919; --ink-2: #666666;
  --grid: #e7e7e7; --border: rgba(11,11,11,0.10);
  --good: #006c10; --critical: #dc3c3d; --warning: #fbb315;
  --tint-critical: #fdf0f0; --tint-warning: #fff8e6;
}
@media (prefers-color-scheme: dark) {
  :root:where(:not([data-theme="light"])) .viz-root {
    color-scheme: dark;
    --plane: #0b0b0b; --surface: #191919; --ink: #efefef; --ink-2: #9c9c9c;
    --grid: #303030; --border: rgba(255,255,255,0.10);
    --good: #53c556; --critical: #dc3c3d; --warning: #fbb315;
    --tint-critical: #2e1718; --tint-warning: #2b2412;
  }
}
:root[data-theme="dark"] .viz-root {
  color-scheme: dark;
  --plane: #0b0b0b; --surface: #191919; --ink: #efefef; --ink-2: #9c9c9c;
  --grid: #303030; --border: rgba(255,255,255,0.10);
  --good: #53c556; --critical: #dc3c3d; --warning: #fbb315;
  --tint-critical: #2e1718; --tint-warning: #2b2412;
}
* { box-sizing: border-box; }
html, body { margin: 0; }
body.viz-root { background: var(--plane); color: var(--ink); font: 15px/1.5 system-ui, -apple-system, "Segoe UI", "Malgun Gothic", "Apple SD Gothic Neo", sans-serif; }
main { max-width: 1120px; margin: 0 auto; padding: 24px 20px 48px; display: grid; gap: 16px; }
main > * { min-width: 0; }
header { display: flex; flex-wrap: wrap; align-items: baseline; justify-content: space-between; gap: 4px 16px; }
h1 { font-size: 22px; margin: 0; }
.collected { margin: 0; color: var(--ink-2); }
.muted { color: var(--ink-2); font-weight: 400; }
.card { background: var(--surface); border: 1px solid var(--border); border-radius: 10px; padding: 16px 18px; }
.tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 12px; }
.tile h2 { font-size: 14px; font-weight: 500; color: var(--ink-2); margin: 0; }
.tile .value { font-size: 34px; font-weight: 600; line-height: 1.2; margin: 4px 0 2px; }
.tile .unit { font-size: 15px; font-weight: 500; color: var(--ink-2); margin-left: 3px; }
.tile-main { border-color: var(--ink-2); }
.delta { margin: 0; font-size: 13px; }
.arrow.bad { color: var(--critical); } .arrow.good { color: var(--good); } .arrow.neutral { color: var(--ink-2); }
.tile-flag { margin: 8px 0 0; }
.badge { display: inline-block; border-radius: 4px; padding: 1px 7px; font-size: 12px; font-weight: 600; white-space: nowrap; }
.badge.critical { background: var(--critical); color: #ffffff; }
.badge.warning { background: var(--warning); color: #0b0b0b; }
h2.section { font-size: 16px; margin: 0 0 10px; }
h2.section .muted { font-size: 13px; margin-left: 6px; }
h3 { font-size: 14px; margin: 18px 0 6px; }
.scroll { overflow-x: auto; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
th, td { text-align: left; padding: 8px 10px; border-bottom: 1px solid var(--grid); white-space: nowrap; }
th { font-size: 13px; font-weight: 500; color: var(--ink-2); }
th.n, td.n { text-align: right; }
tbody tr:last-child td { border-bottom: 0; }
tr.overdue td { background: var(--tint-critical); }
tr.maybe td { background: var(--tint-warning); }
.foot { margin: 10px 0 0; font-size: 13px; color: var(--ink-2); }
.none, .empty p { margin: 0; color: var(--ink-2); }
.banner { border-radius: 10px; padding: 12px 16px; display: grid; gap: 2px; border: 1px solid var(--border); background: var(--surface); }
.banner.critical { border-left: 6px solid var(--critical); }
.banner.warning { border-left: 6px solid var(--warning); }
.banner[hidden] { display: none; }
details summary { cursor: pointer; font-weight: 600; }
details[open] summary { margin-bottom: 12px; }
.reqs { margin: 0; padding-left: 18px; font-size: 13px; }
code { font: 13px ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; }
</style>
</head>
<body class="viz-root">
<main>
  <header><h1>${esc(heading)}</h1>${collected}</header>
  <div id="stale" class="banner warning" role="status" hidden><strong><span aria-hidden="true">!</span> 오래된 자료입니다</strong><span id="stale-text"></span></div>
  ${banners.join('\n  ')}
  ${body}
</main>
<script>
(function () {
  var el = document.getElementById('collected');
  if (!el) return;
  var staleMinutes = ${Number(cfg.staleMinutes) || 120};
  function tick() {
    var mins = Math.max(0, Math.floor((Date.now() - new Date(el.getAttribute('datetime')).getTime()) / 60000));
    var text = mins < 1 ? '방금' : mins < 60 ? mins + '분 전' : mins < 1440 ? Math.floor(mins / 60) + '시간 전' : Math.floor(mins / 1440) + '일 전';
    document.getElementById('age').textContent = '(' + text + ')';
    var stale = document.getElementById('stale');
    stale.hidden = mins <= staleMinutes;
    document.getElementById('stale-text').textContent = '마지막 수집이 ' + text + '입니다. 지금 상태와 다를 수 있으니 다시 수집해 주세요.';
  }
  tick();
  setInterval(tick, 30000);
})();
</script>
</body>
</html>
`;
}

export function writeDashboard(cfg) {
  const html = renderDashboard(loadBoardData(cfg), cfg);
  fs.mkdirSync(cfg.outDir, { recursive: true });
  const file = path.join(cfg.outDir, 'dashboard.html');
  fs.writeFileSync(file, html);
  return file;
}
