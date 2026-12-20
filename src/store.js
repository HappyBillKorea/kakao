// 수집 결과를 파일로 남긴다.
//
// 저장하는 것은 집계 숫자와 미응답 목록의 최소 정보(마지막 메시지 시각, 상담 상태)뿐이다.
// sanitizeSnapshot 이 허용된 항목만 골라 새 객체를 만들기 때문에, 수집 쪽에서 무엇을 넘기든
// 고객 이름·대화 내용 같은 다른 값은 파일에 들어가지 않는다.

import fs from 'node:fs';
import path from 'node:path';
import { STATUS_KEYS } from './config.js';
import { addDays, dayKey } from './timeparse.js';
import { CATEGORY_KEYS, TOPIC_KEYS } from './analysis.js';

const PRECISIONS = ['exact', 'minute', 'hour', 'day', 'unknown'];
const isoOrNull = (v) => (typeof v === 'string' && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
const countOrNull = (v) => (Number.isInteger(v) && v >= 0 ? v : null);
const str = (v, max) => (typeof v === 'string' ? v.slice(0, max) : '');

function requestList(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, 50).map((r) => ({
    // "POST host/path" 모양만 남긴다. 숫자가 섞인 경로 조각은 수집 단계에서 이미 가려져 있다.
    request: str(r && r.request, 160).replace(/[^\w\s.:/\-]/g, ''),
    count: countOrNull(r && r.count) ?? 0,
  }));
}

export function sanitizeSnapshot(snap) {
  const counts = {};
  const displayed = {};
  for (const k of STATUS_KEYS) {
    counts[k] = countOrNull(snap.counts && snap.counts[k]) ?? 0;
    displayed[k] = countOrNull(snap.displayed && snap.displayed[k]);
  }
  const notes = snap.notes || {};
  return {
    version: 1,
    collectedAt: isoOrNull(snap.collectedAt),
    date: /^\d{4}-\d{2}-\d{2}$/.test(snap.date) ? snap.date : null,
    timezone: str(snap.timezone, 40),
    counts,
    displayed,
    unanswered: (Array.isArray(snap.unanswered) ? snap.unanswered : []).map((it) => {
      const out = {
        status: 'unanswered',
        unread: it.unread === true,
        lastMessageAt: isoOrNull(it.lastMessageAt),
        lastMessageAtLatest: isoOrNull(it.lastMessageAtLatest),
        precision: PRECISIONS.includes(it.precision) ? it.precision : 'unknown',
      };
      // 문의 분류 결과. 이 프로그램이 정한 고정 라벨만 받고, 메시지 내용은 받지 않는다.
      if (CATEGORY_KEYS.includes(it.category)) {
        out.category = it.category;
        out.topic = TOPIC_KEYS.includes(it.topic) ? it.topic : null;
        out.urgent = it.urgent === true;
        out.complaint = it.complaint === true;
      }
      return out;
    }),
    notes: {
      rowMode: str(notes.rowMode, 12),
      unparsedTimes: countOrNull(notes.unparsedTimes) ?? 0,
      // 경고 문구는 이 프로그램이 만든 고정 문장이다.
      warnings: (Array.isArray(notes.warnings) ? notes.warnings : []).slice(0, 10).map((w) => str(w, 300)),
      nonGetRequests: requestList(notes.nonGetRequests),
      blockedRequests: requestList(notes.blockedRequests),
    },
  };
}

export function loadJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return fallback;
  }
}

export function saveJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2) + '\n');
  fs.renameSync(tmp, file);
}

const files = (dataDir) => ({
  latest: path.join(dataDir, 'latest.json'),
  history: path.join(dataDir, 'history.json'),
  status: path.join(dataDir, 'status.json'),
});

/** 미응답 한 건이 수집 시점에 기다린 시간(시간 단위)의 최소·최대. 시각을 모르면 null. */
export function waitHours(item, collectedAt) {
  if (!item.lastMessageAt) return null;
  const at = new Date(collectedAt).getTime();
  const max = (at - new Date(item.lastMessageAt).getTime()) / 3_600_000;
  const min = item.lastMessageAtLatest ? (at - new Date(item.lastMessageAtLatest).getTime()) / 3_600_000 : max;
  return { min: Math.max(0, min), max: Math.max(0, max) };
}

/** 기준 시간을 확실히 넘긴 건수와, 날짜만 알아서 넘겼을 수도 있는 건수. */
export function overdueCounts(snapshot, overdueHours) {
  let sure = 0;
  let maybe = 0;
  for (const it of snapshot.unanswered) {
    const w = waitHours(it, snapshot.collectedAt);
    if (!w) continue;
    if (w.min >= overdueHours) sure++;
    else if (w.max >= overdueHours) maybe++;
  }
  return { sure, maybe };
}

/** 성공한 수집을 저장한다. 같은 날 여러 번 실행하면 그날 기록은 마지막 결과로 바뀐다. */
export function recordRun(cfg, rawSnapshot) {
  const snap = sanitizeSnapshot(rawSnapshot);
  if (!snap.collectedAt || !snap.date) throw new Error('수집 시각이 없는 결과는 저장할 수 없습니다.');
  const f = files(cfg.dataDir);
  const history = loadJson(f.history, { version: 1, days: {} });
  const prev = history.days[snap.date];
  const od = overdueCounts(snap, cfg.overdueHours);
  history.days[snap.date] = {
    date: snap.date,
    collectedAt: snap.collectedAt,
    counts: snap.counts,
    overdue: od.sure,
    overduePossible: od.maybe,
    runs: (prev && prev.runs ? prev.runs : 0) + 1,
  };
  saveJson(f.history, history);
  saveJson(f.latest, snap);
  saveJson(f.status, { ok: true, lastAttemptAt: snap.collectedAt, lastSuccessAt: snap.collectedAt, reason: null, message: null });
  return snap;
}

/** 실패한 실행을 남긴다. 집계 기록은 건드리지 않는다. */
export function recordFailure(cfg, { reason, message, at = new Date() }) {
  const f = files(cfg.dataDir);
  const prev = loadJson(f.status, {});
  saveJson(f.status, {
    ok: false,
    lastAttemptAt: at.toISOString(),
    lastSuccessAt: prev.lastSuccessAt || null,
    reason: str(reason, 40),
    message: str(message, 500),
  });
}

export function sanitizeHistory(history) {
  const days = {};
  const src = history && typeof history.days === 'object' && history.days ? history.days : {};
  for (const date of Object.keys(src).sort().slice(-400)) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
    const d = src[date] || {};
    const counts = {};
    for (const k of STATUS_KEYS) counts[k] = countOrNull(d.counts && d.counts[k]) ?? 0;
    days[date] = {
      date,
      collectedAt: isoOrNull(d.collectedAt),
      counts,
      overdue: countOrNull(d.overdue) ?? 0,
      overduePossible: countOrNull(d.overduePossible) ?? 0,
      runs: countOrNull(d.runs) ?? 1,
    };
  }
  return { version: 1, days };
}

export function sanitizeStatus(status) {
  if (!status || typeof status !== 'object') return null;
  return {
    ok: status.ok === true,
    lastAttemptAt: isoOrNull(status.lastAttemptAt),
    lastSuccessAt: isoOrNull(status.lastSuccessAt),
    reason: status.reason ? str(status.reason, 40).replace(/[^a-z_]/g, '') : null,
    message: status.message ? str(status.message, 500) : null,
  };
}

/** 현황판 서버가 받은 자료를 저장한다. 들어온 값은 모두 허용 목록으로 다시 거른다. */
export function importBoardData(cfg, payload) {
  const f = files(cfg.dataDir);
  const latest = payload && payload.latest ? sanitizeSnapshot(payload.latest) : null;
  if (latest && (!latest.collectedAt || !latest.date)) throw new Error('latest 에 수집 시각이 없습니다.');
  const status = sanitizeStatus(payload && payload.status);
  if (latest) saveJson(f.latest, latest);
  saveJson(f.history, sanitizeHistory(payload && payload.history));
  if (status && status.lastAttemptAt) saveJson(f.status, status);
  return { days: Object.keys(sanitizeHistory(payload && payload.history).days).length, hasLatest: Boolean(latest) };
}

export function loadBoardData(cfg) {
  const f = files(cfg.dataDir);
  return {
    latest: loadJson(f.latest, null),
    history: loadJson(f.history, { version: 1, days: {} }),
    status: loadJson(f.status, null),
  };
}

/** 주어진 날짜와 그 이전의 가장 가까운 기록을 비교한다. */
export function compareWithPrevious(history, date) {
  const today = history.days[date];
  if (!today) return null;
  const prevDate = Object.keys(history.days)
    .filter((d) => d < date)
    .sort()
    .pop();
  if (!prevDate) return null;
  const prev = history.days[prevDate];
  const delta = {};
  for (const k of STATUS_KEYS) delta[k] = today.counts[k] - prev.counts[k];
  return { prevDate, isYesterday: prevDate === addDays(date, -1), delta, prev };
}

export { dayKey };
