// 저장된 집계로 현황판 HTML 한 장을 만든다. 서버 없이 파일을 브라우저로 열면 된다.

import fs from 'node:fs';
import path from 'node:path';
import { STATUS_KEYS } from './config.js';
import { loadBoardData, compareWithPrevious, waitHours, overdueCounts } from './store.js';
import { dayLabel, niceScale, periodSummary, statusShares, trendDays, waitDistribution, waitSummary } from './stats.js';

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

/** 기다린 시간. 날짜만 알아 범위인 경우 "15시간 ~ 1일 15시간"처럼 적는다. */
export function waitText(w) {
  return !w ? '알 수 없음' : w.max - w.min < 0.02 ? fmtDur(w.max) : `${fmtDur(w.min)} ~ ${fmtDur(w.max)}`;
}

const DELTA_BAD_WHEN_UP = { unread: true, unanswered: true };

const pct = (ratio) => `${Math.round(ratio * 100)}%`;
const one = (n) => (Math.round(n * 10) / 10).toLocaleString('ko-KR', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
/** 받침이 있으면 "과", 없으면 "와"를 붙인다. */
const withWa = (word) => {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  return word + (code >= 0 && code <= 11171 && code % 28 !== 0 ? '과' : '와');
};
const attrJson = (v) => esc(JSON.stringify(v));

function deltaHtml(key, cmp) {
  if (!cmp) return '<p class="delta muted">비교할 이전 기록 없음</p>';
  const d = cmp.delta[key];
  const base = cmp.isYesterday ? '어제' : fmtDayKey(cmp.prevDate);
  if (d === 0) return `<p class="delta muted">${esc(withWa(base))} 같음</p>`;
  const up = d > 0;
  const tone = DELTA_BAD_WHEN_UP[key] ? (up ? 'bad' : 'good') : 'neutral';
  return `<p class="delta"><span class="arrow ${tone}" aria-hidden="true">${up ? '▲' : '▼'}</span> ${esc(base)}보다 ${num(Math.abs(d))}건 ${up ? '늘어남' : '줄어듦'}</p>`;
}

/** 숫자를 문장으로 풀어 쓴 요약. */
function insightLines({ latest, cmp, od, cfg, period, wsum }) {
  const out = [];
  const listed = latest.unanswered.length;
  if (!listed) {
    out.push('지금 미응답 상담이 없습니다.');
  } else {
    if (od.sure > 0) {
      out.push(
        `미응답 ${num(listed)}건 중 ${num(od.sure)}건(${pct(od.sure / listed)})이 ${cfg.overdueHours}시간을 넘겼습니다.` +
          (od.maybe ? ` 넘겼을 수 있는 건이 ${num(od.maybe)}건 더 있습니다.` : ''),
      );
    } else if (od.maybe > 0) {
      out.push(`${cfg.overdueHours}시간을 확실히 넘긴 미응답은 없지만, 넘겼을 수 있는 건이 ${num(od.maybe)}건 있습니다.`);
    } else {
      out.push(`${cfg.overdueHours}시간을 넘긴 미응답은 없습니다.`);
    }
    if (wsum) out.push(`가장 오래 기다린 상담은 ${wsum.longest.isRange ? '최소 ' : ''}${fmtDur(wsum.longest.minHours)}째 답변을 기다리고 있습니다.`);
  }
  if (cmp) {
    const d = cmp.delta.unanswered;
    const base = cmp.isYesterday ? '어제' : fmtDayKey(cmp.prevDate);
    out.push(d === 0 ? `미응답은 ${withWa(base)} 같습니다.` : `미응답이 ${base}보다 ${num(Math.abs(d))}건 ${d > 0 ? '늘었습니다' : '줄었습니다'}.`);
  }
  if (period && period.week.days >= 3) {
    const diff = latest.counts.unanswered - period.week.average;
    out.push(
      Math.abs(diff) < 0.5
        ? `미응답이 최근 7일 평균(${one(period.week.average)}건)과 비슷합니다.`
        : `미응답이 최근 7일 평균(${one(period.week.average)}건)보다 ${one(Math.abs(diff))}건 ${diff > 0 ? '많습니다' : '적습니다'}.`,
    );
  }
  return out;
}

const PLOT_HEIGHT = 200;

/** 날짜별 미응답과 기준 시간 초과 건수의 선 그래프. 값은 "날짜별 기록" 표에도 있다. */
function trendChart(trend, cfg) {
  const names = ['미응답', `그중 ${cfg.overdueHours}시간 초과`];
  const scale = niceScale(Math.max(...trend.days.map((d) => Math.max(d.unanswered, d.overdue))));
  const x = (d) => (trend.span ? (d.offset / trend.span) * 100 : 50);
  const y = (v) => (v / scale.top) * 100;
  const r2 = (n) => Math.round(n * 100) / 100;
  const series = [trend.days.map((d) => d.unanswered), trend.days.map((d) => d.overdue)];
  const lines = series
    .map((vals, k) => `<polyline class="line s${k + 1}" points="${vals.map((v, i) => `${r2(x(trend.days[i]))},${r2(100 - y(v))}`).join(' ')}"/>`)
    .join('');
  const sparse = trend.days.length <= 31;
  const dots = series
    .map((vals, k) =>
      vals
        .map((v, i) => (sparse || i === vals.length - 1 ? `<span class="dot s${k + 1}" style="left:${r2(x(trend.days[i]))}%;bottom:${r2(y(v))}%"></span>` : ''))
        .join(''),
    )
    .join('');
  // 끝 값은 두 개가 겹치지 않을 때만 둘 다 적는다. 겹치면 미응답만 적고 나머지는 범례·표·도움말이 맡는다.
  const ends = series.map((vals) => vals[vals.length - 1]);
  const apart = (Math.abs(y(ends[0]) - y(ends[1])) / 100) * PLOT_HEIGHT >= 16;
  const endLabels = ends
    .map((v, k) => (k === 0 || apart ? `<span class="endlabel" style="bottom:${r2(y(v))}%">${num(v)}</span>` : ''))
    .join('');
  const grid = scale.ticks
    .filter((t) => t > 0)
    .map((t) => `<div class="grid" style="bottom:${r2(y(t))}%"></div>`)
    .join('');
  const yTicks = scale.ticks.map((t) => `<span style="bottom:${r2(y(t))}%">${num(t)}</span>`).join('');
  const tickOffsets = trend.span <= 3 ? Array.from({ length: trend.span + 1 }, (_, i) => i) : [0, 1, 2, 3].map((k) => Math.round((k * trend.span) / 3));
  const first = Date.parse(`${trend.startDate}T00:00:00Z`);
  const xTicks = [...new Set(tickOffsets)]
    .map((o) => `<span style="left:${r2((o / trend.span) * 100)}%">${esc(dayLabel(new Date(first + o * 86_400_000).toISOString().slice(0, 10), false))}</span>`)
    .join('');
  const points = trend.days.map((d) => ({ x: r2(x(d)), label: dayLabel(d.date), v: [d.unanswered, d.overdue] }));
  return `<ul class="legend">${names.map((n, k) => `<li><span class="key s${k + 1}"></span>${esc(n)}</li>`).join('')}</ul>
      <div class="trend">
        <div class="yaxis" style="width:${String(num(scale.top)).length}ch" aria-hidden="true">${yTicks}</div>
        <div class="plot" tabindex="0" role="img" aria-label="날짜별 미응답 건수와 ${cfg.overdueHours}시간 초과 건수의 선 그래프. 같은 값이 아래 날짜별 기록 표에 있습니다. 좌우 화살표 키로 날짜를 옮깁니다." data-trend="${attrJson(points)}" data-series="${attrJson(names)}">
          ${grid}
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">${lines}</svg>
          ${dots}${endLabels}
          <div class="hair" hidden></div>
        </div>
        <div class="xaxis" aria-hidden="true">${xTicks}</div>
      </div>`;
}

/** 미응답 상담을 기다린 시간별로 나눈 가로 막대. */
function waitChart(dist, cfg) {
  const rows = [];
  for (const b of dist.buckets) {
    if (b.from === cfg.overdueHours) rows.push(`<div class="ref"><span>${cfg.overdueHours}시간 기준</span></div>`);
    const tip = { t: b.label, rows: [{ value: `${num(b.count)}건`, name: `미응답의 ${pct(b.share)}` }] };
    const width = dist.max ? (b.count / dist.max) * 100 : 0;
    rows.push(
      `<div class="bar-row" tabindex="0" data-tip="${attrJson(tip)}"><span class="bar-name">${esc(b.label)}</span>` +
        `<span class="bar-track">${b.count ? `<span class="bar" data-mark style="width:${Math.round(width * 100) / 100}%"></span>` : ''}` +
        `<span class="bar-val${b.count ? '' : ' muted'}" style="left:${Math.round(width * 100) / 100}%">${num(b.count)}</span></span></div>`,
    );
  }
  const table = dist.buckets.map((b) => `<tr><td>${esc(b.label)}</td><td class="n">${num(b.count)}</td><td class="n">${pct(b.share)}</td></tr>`).join('');
  return `<div class="bars">${rows.join('')}</div>
      <p class="foot">수집 시점까지 기다린 시간입니다. 목록에 날짜만 나오는 상담은 확실히 기다린 최소 시간으로 넣었습니다.${dist.unknown ? ` 시각을 읽지 못한 ${num(dist.unknown)}건은 빠져 있습니다.` : ''}</p>
      <details class="tv"><summary>표로 보기</summary><div class="scroll"><table>
        <thead><tr><th>기다린 시간</th><th class="n">건수</th><th class="n">비율</th></tr></thead><tbody>${table}</tbody></table></div></details>`;
}

/** 전체 문의 대비 상태별 비율. */
function shareChart(shares, titles) {
  const rows = shares
    .map((s) => {
      const tip = { t: titles[s.key], rows: [{ value: `${num(s.count)}건`, name: `전체의 ${pct(s.share)}` }] };
      return (
        `<div class="meter-row" tabindex="0" data-tip="${attrJson(tip)}"><span class="meter-name">${esc(titles[s.key])}</span>` +
        `<span class="meter-track" data-mark><span class="meter-fill" style="width:${Math.round(s.share * 10000) / 100}%"></span></span>` +
        `<span class="meter-fig">${pct(s.share)}</span></div>`
      );
    })
    .join('');
  const table = shares.map((s) => `<tr><td>${esc(titles[s.key])}</td><td class="n">${num(s.count)}</td><td class="n">${pct(s.share)}</td></tr>`).join('');
  return `<div class="meters">${rows}</div>
      <p class="foot">${esc(titles.all)} 건수에 대한 비율입니다. ${esc(titles.unread)}은 다른 상태와 겹칠 수 있습니다.</p>
      <details class="tv"><summary>표로 보기</summary><div class="scroll"><table>
        <thead><tr><th>상태</th><th class="n">건수</th><th class="n">비율</th></tr></thead><tbody>${table}</tbody></table></div></details>`;
}

function statsHtml({ latest, history, cfg, tz, titles, cmp, od }) {
  const wsum = waitSummary(latest);
  const period = periodSummary(history, latest.date);
  const trend = trendDays(history, latest.date, 30);
  const dist = waitDistribution(latest, cfg.overdueHours);
  const shares = statusShares(latest);

  const tiles = [];
  if (wsum) {
    tiles.push(['보통 기다린 시간', fmtDur(wsum.medianHours), `미응답 ${num(wsum.known)}건의 중앙값`]);
    tiles.push([
      '가장 오래 기다린 상담',
      `${wsum.longest.isRange ? '최소 ' : ''}${fmtDur(wsum.longest.minHours)}`,
      `마지막 메시지 ${fmtDate(wsum.longest.lastMessageAt, tz, false, latest.collectedAt)}`,
    ]);
  }
  if (period) {
    tiles.push(['최근 7일 평균 미응답', `${one(period.week.average)}<span class="unit">건</span>`, `기록 ${period.week.days}일 기준`]);
    tiles.push([
      '최근 30일 최고 미응답',
      `${num(period.month.high.value)}<span class="unit">건</span>`,
      `${dayLabel(period.month.high.date)} · 가장 적은 날 ${num(period.month.low.value)}건`,
    ]);
  }
  const tileHtml = tiles
    .map(([label, value, note]) => `<article class="card tile small"><h3>${esc(label)}</h3><p class="value">${value}</p><p class="delta muted">${esc(note)}</p></article>`)
    .join('\n');

  const trendBody =
    trend.days.length >= 2
      ? trendChart(trend, cfg)
      : `<p class="none">추이 그래프는 이틀 이상 수집하면 나타납니다. 지금은 ${trend.days.length}일치 기록이 있습니다.</p>`;

  return `
    <h2 class="group">미응답 통계</h2>
    <section class="card">
      <h2 class="section">한눈에 보기</h2>
      <ul class="insights">${insightLines({ latest, cmp, od, cfg, period, wsum }).map((l) => `<li>${esc(l)}</li>`).join('')}</ul>
    </section>
    ${tileHtml ? `<section class="tiles" aria-label="통계 요약">${tileHtml}</section>` : ''}
    <figure class="card">
      <h2 class="section">미응답 추이 <span class="muted">최근 30일 · 기록 ${trend.days.length}일</span></h2>
      ${trendBody}
    </figure>
    <div class="two">
      <figure class="card">
        <h2 class="section">미응답 대기 시간 분포 <span class="muted">${num(dist.known)}건</span></h2>
        ${dist.known ? waitChart(dist, cfg) : '<p class="none">미응답 상담이 없습니다.</p>'}
      </figure>
      <figure class="card">
        <h2 class="section">상태별 비율 <span class="muted">${esc(titles.all)} ${num(latest.counts.all)}건</span></h2>
        ${shares.length ? shareChart(shares, titles) : '<p class="none">문의가 없습니다.</p>'}
      </figure>
    </div>`;
}

const FAILURE_TITLE = {
  login: '로그인이 풀려 수집하지 못했습니다',
  extra_auth: '관리자 추가인증이 필요해 수집하지 못했습니다',
};

const read = (name) => fs.readFileSync(new URL(`./client/${name}`, import.meta.url), 'utf8');
/** 현황판 모양과 그래프 도움말 동작. 파일 한 장짜리 현황판에는 그대로 넣고, 데스크톱 앱은 같은 파일을 불러 쓴다. */
export const boardCss = () => read('board.css');
export const boardScript = () => read('board.js');

/**
 * 현황판을 이루는 조각들. 파일 한 장짜리 현황판(renderDashboard)과 데스크톱 앱 화면이 같이 쓴다.
 * @param {{latest: object|null, history: object, status: object|null}} data
 * @param {object} cfg
 * @param {{emptyHint?: string}} [options]
 */
export function boardParts(data, cfg, { emptyHint } = {}) {
  const { latest, history, status } = data;
  const tz = (latest && latest.timezone) || cfg.timezone;
  const titles = Object.fromEntries(STATUS_KEYS.map((k) => [k, cfg.statuses[k].title]));
  const heading = cfg.channelName ? `${cfg.channelName} 고객응대 현황판` : '고객응대 현황판';

  const banners = ['<div data-stale class="banner warning" role="status" hidden><strong><span aria-hidden="true">!</span> 오래된 자료입니다</strong><span data-stale-text></span></div>'];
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

  if (!latest) {
    const hint = emptyHint || '아직 수집한 자료가 없습니다. 수집을 실행하면 여기에 현황이 나타납니다.';
    return { heading, tz, titles, collected: '', banners, empty: `<section class="card empty"><p>${esc(hint)}</p></section>` };
  }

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
      const state = it.unread ? '미응답 · 읽지 않음' : '미응답';
      return `<tr${level}><td class="n">${i + 1}</td><td>${esc(lastMessageText(it, tz, latest.collectedAt))}</td><td class="n">${esc(waitText(w))}</td><td>${esc(state)}</td><td>${flag}</td></tr>`;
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
    .slice(0, 30);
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

  return {
    heading,
    tz,
    titles,
    cmp,
    od,
    empty: null,
    banners,
    collected: `<p class="collected">수집 <time data-collected datetime="${esc(latest.collectedAt)}" data-stale-minutes="${Number(cfg.staleMinutes) || 120}">${esc(fmtDate(latest.collectedAt, tz))}</time> <span data-age class="muted"></span></p>`,
    tiles: `<section class="tiles" aria-label="상태별 상담 수">${tiles}</section>`,
    unanswered: `<section class="card">
      <h2 class="section">미응답 상담 <span class="muted">오래 기다린 순 · ${num(latest.unanswered.length)}건</span></h2>
      ${list}
    </section>`,
    stats: statsHtml({ latest, history, cfg, tz, titles, cmp, od }),
    history: `<section class="card">
      <h2 class="section">날짜별 기록 <span class="muted">최근 ${days.length}일</span></h2>
      <div class="scroll"><table>
        <thead><tr><th>날짜</th>${STATUS_KEYS.map((k) => `<th class="n">${esc(titles[k])}</th>`).join('')}<th class="n">${cfg.overdueHours}시간 초과</th></tr></thead>
        <tbody>${histRows}</tbody></table></div>
    </section>`,
    verify: `<details class="card">
      <summary>관리자센터 화면과 대조</summary>
      <div class="scroll"><table>
        <thead><tr><th>상태</th><th class="n">목록에서 센 수</th><th class="n">화면에 표시된 수</th><th>결과</th></tr></thead>
        <tbody>${verifyRows}</tbody></table></div>
      <p class="foot">관리자센터 화면에 건수가 따로 표시되지 않는 상태는 자동으로 대조할 수 없습니다.</p>
      <h3>수집 중 페이지가 보낸 GET 이외의 요청</h3>
      ${reqHtml}
      <p class="foot">이 도구는 필터와 다음 페이지 버튼만 누릅니다. 위 목록은 그동안 관리자센터 페이지가 스스로 보낸 요청으로, 주소의 식별자는 가렸습니다.</p>
    </details>`,
  };
}

/** 서버 없이 브라우저로 여는 파일 한 장짜리 현황판. */
export function renderDashboard(data, cfg) {
  const p = boardParts(data, cfg);
  const body = p.empty || [p.tiles, p.unanswered, p.stats, p.history, p.verify].join('\n    ');
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(p.heading)}</title>
<style>
${boardCss()}</style>
</head>
<body class="viz-root">
<main>
  <header><h1>${esc(p.heading)}</h1>${p.collected}</header>
  ${p.banners.join('\n  ')}
  ${body}
</main>
<script>
${boardScript()}
bindBoard(document);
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

// 데스크톱 앱의 화면(app/views.js)이 같은 표기와 그래프 조각을 쓴다.
export { esc, num, pct, one, attrJson, fmtDate, fmtDur, fmtDayKey, lastMessageText, withWa };
