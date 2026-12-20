// 현황판의 통계 부분에 쓰는 계산. 저장된 집계(상태별 건수, 미응답 상담의 마지막 메시지 시각,
// 날짜별 기록)만으로 계산한다. 대화 내용이나 고객 정보는 쓰지 않는다(저장돼 있지도 않다).

import { waitHours } from './store.js';
import { addDays } from './timeparse.js';
import { CATEGORIES, TOPICS } from './analysis.js';

const DAY_MS = 86_400_000;
const dayNumber = (key) => Math.round(Date.parse(`${key}T00:00:00Z`) / DAY_MS);
const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/** "2026-12-20" → "12월 20일 (일)" */
export function dayLabel(key, withWeekday = true) {
  const [, m, d] = key.split('-').map(Number);
  const wd = WEEKDAYS[new Date(`${key}T00:00:00Z`).getUTCDay()];
  return withWeekday ? `${m}월 ${d}일 (${wd})` : `${m}월 ${d}일`;
}

const hourText = (h) => (h >= 24 && h % 24 === 0 ? `${h / 24}일` : `${h}시간`);
function rangeLabel(a, b) {
  if (a == null) return `${hourText(b)} 미만`;
  if (b == null) return `${hourText(a)} 이상`;
  if (b < 48) return `${a}~${b}시간`;
  if (a >= 24 && a % 24 === 0 && b % 24 === 0) return `${a / 24}~${b / 24}일`;
  return `${hourText(a)}~${hourText(b)}`;
}

/**
 * 미응답 상담을 기다린 시간별로 나눈다.
 * 날짜만 알아 시각이 범위인 상담은 "확실히 기다린 최소 시간"으로 넣는다. 그래서 기준 시간 이상
 * 구간의 합은 현황판의 "기준 시간 초과" 건수와 같다.
 */
export function waitDistribution(latest, overdueHours) {
  const edges = [...new Set([1, 6, 24, 72, 168, overdueHours])].filter((h) => Number.isFinite(h) && h > 0).sort((a, b) => a - b);
  const buckets = [];
  for (let i = 0; i <= edges.length; i++) {
    const from = i === 0 ? null : edges[i - 1];
    const to = i === edges.length ? null : edges[i];
    buckets.push({ from, to, label: rangeLabel(from, to), count: 0, overdue: from != null && from >= overdueHours });
  }
  let unknown = 0;
  for (const it of latest.unanswered) {
    const w = waitHours(it, latest.collectedAt);
    if (!w) {
      unknown++;
      continue;
    }
    const b = buckets.find((x) => (x.from == null || w.min >= x.from) && (x.to == null || w.min < x.to));
    b.count++;
  }
  const known = latest.unanswered.length - unknown;
  for (const b of buckets) b.share = known ? b.count / known : 0;
  return { buckets, unknown, known, max: Math.max(0, ...buckets.map((b) => b.count)) };
}

/** 미응답 대기 시간의 중앙값과 가장 오래 기다린 상담. 시각을 아는 상담이 없으면 null. */
export function waitSummary(latest) {
  const waits = latest.unanswered
    .map((it) => ({ w: waitHours(it, latest.collectedAt), it }))
    .filter((x) => x.w)
    .sort((a, b) => a.w.min - b.w.min);
  if (!waits.length) return null;
  const mid = Math.floor(waits.length / 2);
  const median = waits.length % 2 ? waits[mid].w.min : (waits[mid - 1].w.min + waits[mid].w.min) / 2;
  const longest = waits[waits.length - 1];
  return {
    known: waits.length,
    medianHours: median,
    longest: { minHours: longest.w.min, maxHours: longest.w.max, isRange: longest.w.max - longest.w.min >= 0.02, lastMessageAt: longest.it.lastMessageAt },
  };
}

/** 전체 문의 대비 각 상태의 비율. 전체가 0이면 빈 목록. */
export function statusShares(latest, keys = ['unanswered', 'answered', 'done', 'unread']) {
  const all = latest.counts.all;
  if (!all) return [];
  return keys.map((key) => ({ key, count: latest.counts[key], share: Math.min(1, latest.counts[key] / all) }));
}

/**
 * endDate 까지 최근 maxDays 일 안의 날짜별 기록. 수집하지 않은 날은 빠져 있고,
 * offset 은 구간 첫날로부터의 날짜 수라서 빠진 날만큼 간격이 벌어진다.
 */
export function trendDays(history, endDate, maxDays = 30) {
  const end = dayNumber(endDate);
  const days = Object.values(history.days)
    .filter((d) => {
      const n = dayNumber(d.date);
      return n <= end && n > end - maxDays;
    })
    .sort((a, b) => a.date.localeCompare(b.date));
  if (!days.length) return { days: [], span: 0, startDate: null, endDate };
  const start = dayNumber(days[0].date);
  return {
    days: days.map((d) => ({
      date: d.date,
      offset: dayNumber(d.date) - start,
      counts: d.counts,
      unanswered: d.counts.unanswered,
      overdue: Number.isFinite(d.overdue) ? d.overdue : 0,
    })),
    span: dayNumber(days[days.length - 1].date) - start,
    startDate: days[0].date,
    endDate: days[days.length - 1].date,
  };
}

/** 최근 7일 평균과 최근 30일의 최고·최저 미응답. 기록이 없으면 null. */
export function periodSummary(history, endDate) {
  const last30 = trendDays(history, endDate, 30).days;
  if (!last30.length) return null;
  const last7 = trendDays(history, endDate, 7).days;
  const pick = (cmp) => last30.reduce((best, d) => (cmp(d.unanswered, best.unanswered) ? d : best));
  const high = pick((a, b) => a > b);
  const low = pick((a, b) => a < b);
  return {
    week: { days: last7.length, average: last7.length ? last7.reduce((s, d) => s + d.unanswered, 0) / last7.length : null },
    month: { days: last30.length, high: { date: high.date, value: high.unanswered }, low: { date: low.date, value: low.unanswered } },
  };
}

/** 세로축에 쓸 깔끔한 눈금. 0 부터 시작하고 가장 큰 값을 덮는다. */
export function niceScale(maxValue, targetTicks = 4) {
  const max = Math.max(1, maxValue);
  const rough = max / targetTicks;
  const pow = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= rough));
  const top = Math.ceil(max / step) * step;
  const ticks = [];
  for (let v = 0; v <= top; v += step) ticks.push(v);
  return { top, step, ticks };
}

// ---------------------------------------------------------------- 기간별 통계
// 아래 계산은 문의 이벤트(src/db.js)로 한다. 이벤트는 수집할 때 미응답이던 문의와, 두 수집 사이에
// 들어와 이미 답변된 문의다. 수집을 하루 몇 번만 하므로 실제 문의 수보다 적게 잡힐 수 있다.

/** period: 'today' | 'week'(월요일 시작) | 'month'. today 는 'YYYY-MM-DD'. */
export function periodRange(period, today) {
  if (period === 'week') {
    const from = addDays(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7));
    return { period, from, to: addDays(from, 6), label: '이번 주' };
  }
  if (period === 'month') {
    const [y, m] = today.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return { period, from: `${today.slice(0, 8)}01`, to: `${today.slice(0, 8)}${String(last).padStart(2, '0')}`, label: '이번 달' };
  }
  return { period: 'today', from: today, to: today, label: '오늘' };
}

/** 기간별 문의량. 오늘은 시간대별, 이번 주·이번 달은 날짜별. */
export function volumeSeries(events, range) {
  if (range.period === 'today') {
    const buckets = Array.from({ length: 24 }, (_, h) => ({ key: String(h), label: `${h}시`, long: `${h}시~${h + 1}시`, count: 0 }));
    let unknown = 0;
    for (const e of events) {
      if (e.hour == null) unknown++;
      else buckets[e.hour].count++;
    }
    return { unit: 'hour', buckets, unknown, total: events.length, max: Math.max(0, ...buckets.map((b) => b.count)) };
  }
  const buckets = [];
  for (let d = range.from; d <= range.to; d = addDays(d, 1)) {
    const day = Number(d.slice(8));
    buckets.push({ key: d, label: range.period === 'week' ? WEEKDAYS[new Date(`${d}T00:00:00Z`).getUTCDay()] : String(day), long: dayLabel(d), count: 0 });
  }
  const byDate = new Map(buckets.map((b) => [b.key, b]));
  for (const e of events) if (byDate.has(e.date)) byDate.get(e.date).count++;
  return { unit: 'day', buckets, unknown: 0, total: events.length, max: Math.max(0, ...buckets.map((b) => b.count)) };
}

/** 요일(월~일) × 시간대(0~23시) 문의량. 시각을 분 단위로 아는 문의만 들어간다. */
export function hourGrid(events) {
  const order = [1, 2, 3, 4, 5, 6, 0];
  const rows = order.map((wd) => ({ weekday: wd, label: WEEKDAYS[wd], cells: Array(24).fill(0), total: 0 }));
  let unknown = 0;
  for (const e of events) {
    if (e.hour == null) {
      unknown++;
      continue;
    }
    const row = rows[order.indexOf(e.weekday)];
    row.cells[e.hour]++;
    row.total++;
  }
  const max = Math.max(0, ...rows.flatMap((r) => r.cells));
  return { rows, max, known: events.length - unknown, unknown };
}

/** 문의부터 답변까지 걸린 시간. 두 시각을 모두 아는 문의만 잰다. */
export function responseSummary(events) {
  const mins = events.map((e) => e.responseMinutes).filter((m) => Number.isFinite(m)).sort((a, b) => a - b);
  if (!mins.length) return { n: 0, averageMinutes: null, medianMinutes: null };
  const mid = Math.floor(mins.length / 2);
  return {
    n: mins.length,
    averageMinutes: mins.reduce((s, m) => s + m, 0) / mins.length,
    medianMinutes: mins.length % 2 ? mins[mid] : (mins[mid - 1] + mins[mid]) / 2,
  };
}

function ranked(defs, events, field) {
  const counts = new Map(defs.map((d) => [d.key, 0]));
  let total = 0;
  for (const e of events) {
    if (!counts.has(e[field])) continue;
    counts.set(e[field], counts.get(e[field]) + 1);
    total++;
  }
  const items = defs
    .map((d, i) => ({ key: d.key, label: d.label, count: counts.get(d.key), share: total ? counts.get(d.key) / total : 0, order: i }))
    .sort((a, b) => b.count - a.count || a.order - b.order);
  return { total, items };
}

/** 문의 유형 비율. 내용을 읽어 분류한 문의만 센다. */
export function categoryBreakdown(events) {
  return ranked(CATEGORIES, events, 'category');
}

/** 자주 묻는 질문. 미리 정한 주제별 건수이고, 고객이 쓴 문장은 나오지 않는다. */
export function topicTop(events, limit = 10) {
  const r = ranked(TOPICS, events, 'topic');
  return { total: r.total, items: r.items.filter((i) => i.count > 0).slice(0, limit) };
}
