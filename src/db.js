// 데스크톱 앱의 로컬 DB. SQLite 파일 하나이고 이 PC 밖으로 나가지 않는다.
//
// 저장하는 것
//   - 채널 설정, 수집 시도 기록(하루 횟수 제한에 쓴다), 일시 중지 상태
//   - 수집 결과: 상태별 건수와 미응답 상담의 최소 정보(마지막 메시지 시각, 분류 결과)
//   - 문의 이벤트: 문의가 들어온 시각과 분류 결과(유형, 주제, 급함·불만 여부, 응답까지 걸린 시간)
//   - 상담을 구분하는 값: 목록의 줄 키를 이 PC에서만 아는 값으로 해시한 것. 같은 문의를 두 번 세지
//     않으려고 쓴다. 원래 키로 되돌릴 수 없고 화면에 나오지 않는다.
// 저장하지 않는 것
//   - 고객 이름, 메시지 내용, 채팅방 주소. 분류는 메모리에서 하고 결과 라벨만 남긴다.

import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { sanitizeSnapshot, overdueCounts } from './store.js';
import { dayKey, zonedParts } from './timeparse.js';
import { CATEGORY_KEYS, TOPIC_KEYS } from './analysis.js';

export const DAILY_LIMIT = 3;
const INTERVALS = [0, 8, 12, 24];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS attempts (
  id INTEGER PRIMARY KEY, channel TEXT NOT NULL, startedAt TEXT NOT NULL, date TEXT NOT NULL,
  counted INTEGER NOT NULL DEFAULT 1, ok INTEGER, reason TEXT, message TEXT
);
CREATE TABLE IF NOT EXISTS snapshots (channel TEXT PRIMARY KEY, json TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS days (channel TEXT NOT NULL, date TEXT NOT NULL, json TEXT NOT NULL, PRIMARY KEY (channel, date));
CREATE TABLE IF NOT EXISTS chats (
  channel TEXT NOT NULL, k TEXT NOT NULL, state TEXT NOT NULL, lastAt TEXT, pendingEvent INTEGER,
  PRIMARY KEY (channel, k)
);
CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY, channel TEXT NOT NULL, date TEXT NOT NULL, hour INTEGER, weekday INTEGER NOT NULL,
  at TEXT, category TEXT, topic TEXT, urgent INTEGER NOT NULL DEFAULT 0, complaint INTEGER NOT NULL DEFAULT 0,
  responseMinutes REAL, source TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS events_by_date ON events (channel, date);
`;

const json = (v, fallback) => {
  try {
    return v == null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
};
const weekdayOf = (key) => new Date(`${key}T00:00:00Z`).getUTCDay();
const exactish = (p) => p === 'exact' || p === 'minute';

export class BoardDb {
  constructor(file) {
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  close() {
    this.db.close();
  }

  // ------------------------------------------------------------------ 설정
  meta(key, fallback = null) {
    const row = this.db.prepare('SELECT value FROM meta WHERE key = ?').get(key);
    return row ? json(row.value, fallback) : fallback;
  }

  setMeta(key, value) {
    this.db.prepare('INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, JSON.stringify(value));
  }

  /** @returns {{channels: {id: string, name: string, url: string}[], activeId: string|null, intervalHours: number}} */
  settings() {
    const s = this.meta('settings', {});
    const channels = Array.isArray(s.channels) ? s.channels.filter((c) => c && c.id && c.url) : [];
    return {
      channels,
      activeId: channels.some((c) => c.id === s.activeId) ? s.activeId : channels[0] ? channels[0].id : null,
      intervalHours: INTERVALS.includes(s.intervalHours) ? s.intervalHours : 0,
    };
  }

  saveSettings(next) {
    this.setMeta('settings', next);
    return this.settings();
  }

  activeChannel() {
    const s = this.settings();
    return s.channels.find((c) => c.id === s.activeId) || null;
  }

  // ------------------------------------------------------- 횟수 제한·중지
  /** 그 날짜에 센 수집 시도 횟수. 채널을 가리지 않고 합친다(같은 계정으로 접속하므로). */
  attemptsOn(date) {
    return this.db.prepare('SELECT COUNT(*) AS n FROM attempts WHERE date = ? AND counted = 1').get(date).n;
  }

  lastAttemptAt() {
    const row = this.db.prepare('SELECT startedAt FROM attempts ORDER BY id DESC LIMIT 1').get();
    return row ? row.startedAt : null;
  }

  /** 최근 수집 시도. 설정 화면의 기록 표에 쓴다. */
  recentAttempts(limit = 10) {
    return this.db.prepare('SELECT startedAt, counted, ok, reason, message FROM attempts ORDER BY id DESC LIMIT ?').all(limit);
  }

  /** 이상 접속 경고 뒤에는 사람이 직접 풀 때까지 수집하지 않는다. */
  paused() {
    return this.meta('paused', null);
  }

  pause(reason, at = new Date()) {
    this.setMeta('paused', { reason, at: at.toISOString() });
  }

  resume() {
    this.db.prepare('DELETE FROM meta WHERE key = ?').run('paused');
  }

  /** 지금 수집해도 되는지. 안 되면 이유를 돌려준다. */
  canCollect(now, tz) {
    const used = this.attemptsOn(dayKey(now, tz));
    if (this.paused()) return { ok: false, reason: 'paused', used, limit: DAILY_LIMIT };
    if (used >= DAILY_LIMIT) return { ok: false, reason: 'limit', used, limit: DAILY_LIMIT };
    return { ok: true, reason: null, used, limit: DAILY_LIMIT };
  }

  beginAttempt(channel, now, tz) {
    const r = this.db.prepare('INSERT INTO attempts (channel, startedAt, date) VALUES (?, ?, ?)').run(channel, now.toISOString(), dayKey(now, tz));
    return Number(r.lastInsertRowid);
  }

  /** counted:false — 목록을 읽기 전에 로그인이 필요해 멈춘 시도는 횟수에서 뺀다. */
  finishAttempt(id, { ok, reason = null, message = null, counted = true }) {
    this.db.prepare('UPDATE attempts SET ok = ?, reason = ?, message = ?, counted = ? WHERE id = ?').run(ok ? 1 : 0, reason, message ? String(message).slice(0, 500) : null, counted ? 1 : 0, id);
    const row = this.db.prepare('SELECT channel, startedAt FROM attempts WHERE id = ?').get(id);
    const prev = this.meta(`status:${row.channel}`, {});
    this.setMeta(`status:${row.channel}`, {
      ok: Boolean(ok),
      lastAttemptAt: row.startedAt,
      lastSuccessAt: ok ? row.startedAt : prev.lastSuccessAt || null,
      reason: ok ? null : reason,
      message: ok ? null : message ? String(message).slice(0, 500) : null,
    });
  }

  // ------------------------------------------------------------- 수집 결과
  salt() {
    let s = this.meta('salt');
    if (!s) {
      s = crypto.randomBytes(32).toString('hex');
      this.setMeta('salt', s);
    }
    return s;
  }

  /**
   * 성공한 수집을 저장한다.
   * raw.rows 에는 줄 키·고객 이름·메시지 미리보기가 들어 있지만 여기서 분류에만 쓰고 저장하지 않는다.
   * @param {(text: string, o: {names: string[]}) => {category: string, topic: string|null, urgent: boolean, complaint: boolean}} analyze
   */
  saveRun(channel, raw, { analyze, tz, overdueHours }) {
    const rows = raw.rows || { unanswered: [], answered: [], done: [] };
    const labels = rows.unanswered.map((r) => (r.text ? analyze(r.text, { names: r.name ? [r.name] : [] }) : null));
    const snap = sanitizeSnapshot({
      ...raw,
      unanswered: raw.unanswered.map((it, i) => (labels[i] ? { ...it, ...labels[i] } : it)),
    });
    if (!snap.collectedAt || !snap.date) throw new Error('수집 시각이 없는 결과는 저장할 수 없습니다.');
    const salt = this.salt();
    const hash = (key) => crypto.createHmac('sha256', salt).update(String(key)).digest('hex').slice(0, 24);
    const firstRun = !this.db.prepare('SELECT 1 AS x FROM snapshots WHERE channel = ?').get(channel);

    const getChat = this.db.prepare('SELECT state, lastAt, pendingEvent FROM chats WHERE channel = ? AND k = ?');
    const putChat = this.db.prepare(
      'INSERT INTO chats (channel, k, state, lastAt, pendingEvent) VALUES (?, ?, ?, ?, ?) ' +
        'ON CONFLICT(channel, k) DO UPDATE SET state = excluded.state, lastAt = excluded.lastAt, pendingEvent = excluded.pendingEvent',
    );
    const addEvent = this.db.prepare(
      'INSERT INTO events (channel, date, hour, weekday, at, category, topic, urgent, complaint, source) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    const getEvent = this.db.prepare('SELECT at, hour FROM events WHERE id = ?');
    const setResponse = this.db.prepare('UPDATE events SET responseMinutes = ? WHERE id = ?');
    const when = (iso, precision) => {
      if (!iso) return { date: snap.date, hour: null };
      const d = new Date(iso);
      return { date: dayKey(d, tz), hour: exactish(precision) ? zonedParts(d, tz).h : null };
    };

    this.db.exec('BEGIN');
    try {
      rows.unanswered.forEach((r, i) => {
        const k = hash(r.key);
        const chat = getChat.get(channel, k);
        // 같은 문의가 답변을 기다리는 동안에는 다시 세지 않는다.
        if (chat && chat.state === 'unanswered' && chat.lastAt === (r.lastMessageAt || null)) return;
        const w = when(r.lastMessageAt, r.precision);
        const l = labels[i];
        const ev = addEvent.run(channel, w.date, w.hour, weekdayOf(w.date), r.lastMessageAt || null, l ? l.category : null, l ? l.topic : null, l && l.urgent ? 1 : 0, l && l.complaint ? 1 : 0, 'observed');
        putChat.run(channel, k, 'unanswered', r.lastMessageAt || null, Number(ev.lastInsertRowid));
      });
      for (const r of rows.answered) {
        const k = hash(r.key);
        const chat = getChat.get(channel, k);
        if (chat && chat.state === 'unanswered' && chat.pendingEvent) {
          // 기다리던 문의에 답이 달렸다. 답변 시각과 문의 시각을 둘 다 분 단위로 알 때만 걸린 시간을 남긴다.
          const ev = getEvent.get(chat.pendingEvent);
          if (ev && ev.at && ev.hour != null && r.lastMessageAt && exactish(r.precision)) {
            const minutes = (Date.parse(r.lastMessageAt) - Date.parse(ev.at)) / 60_000;
            if (minutes > 0 && minutes < 60 * 24 * 60) setResponse.run(minutes, chat.pendingEvent);
          }
        } else if (!chat && !firstRun) {
          // 지난 수집 뒤에 들어와 이미 답변된 문의. 문의 시각과 내용은 알 수 없어 날짜만 센다.
          const w = when(r.lastMessageAt, 'day');
          addEvent.run(channel, w.date, null, weekdayOf(w.date), null, null, null, 0, 0, 'inferred');
        }
        putChat.run(channel, k, 'answered', r.lastMessageAt || null, null);
      }
      for (const key of rows.done) {
        const k = hash(key);
        const chat = getChat.get(channel, k);
        if (chat && chat.state !== 'answered') putChat.run(channel, k, 'done', chat.lastAt, null);
        else if (!chat) putChat.run(channel, k, 'done', null, null);
      }

      const od = overdueCounts(snap, overdueHours);
      const prev = json((this.db.prepare('SELECT json FROM days WHERE channel = ? AND date = ?').get(channel, snap.date) || {}).json, null);
      const day = { date: snap.date, collectedAt: snap.collectedAt, counts: snap.counts, overdue: od.sure, overduePossible: od.maybe, runs: (prev && prev.runs ? prev.runs : 0) + 1 };
      this.db.prepare('INSERT INTO days (channel, date, json) VALUES (?, ?, ?) ON CONFLICT(channel, date) DO UPDATE SET json = excluded.json').run(channel, snap.date, JSON.stringify(day));
      this.db.prepare('INSERT INTO snapshots (channel, json) VALUES (?, ?) ON CONFLICT(channel) DO UPDATE SET json = excluded.json').run(channel, JSON.stringify(snap));
      this.db.exec('COMMIT');
    } catch (e) {
      this.db.exec('ROLLBACK');
      throw e;
    }
    return snap;
  }

  /** 현황판이 쓰는 모양으로 돌려준다(파일 저장 방식과 같은 모양). */
  board(channel) {
    const snap = this.db.prepare('SELECT json FROM snapshots WHERE channel = ?').get(channel);
    const days = {};
    for (const row of this.db.prepare('SELECT date, json FROM days WHERE channel = ?').all(channel)) days[row.date] = json(row.json, null);
    return { latest: snap ? json(snap.json, null) : null, history: { version: 1, days }, status: this.meta(`status:${channel}`, null) };
  }

  /** 날짜 범위(양 끝 포함) 안의 문의 이벤트. 분류 라벨과 시각뿐이다. */
  events(channel, from, to) {
    return this.db
      .prepare('SELECT date, hour, weekday, category, topic, urgent, complaint, responseMinutes, source FROM events WHERE channel = ? AND date >= ? AND date <= ? ORDER BY date, hour')
      .all(channel, from, to)
      .map((e) => ({ ...e, category: CATEGORY_KEYS.includes(e.category) ? e.category : null, topic: TOPIC_KEYS.includes(e.topic) ? e.topic : null, urgent: Boolean(e.urgent), complaint: Boolean(e.complaint) }));
  }

  /** 한 채널의 수집 자료를 모두 지운다. 설정과 시도 기록은 남는다. */
  clearChannel(channel) {
    for (const t of ['snapshots', 'days', 'chats', 'events']) this.db.prepare(`DELETE FROM ${t} WHERE channel = ?`).run(channel);
    this.db.prepare('DELETE FROM meta WHERE key = ?').run(`status:${channel}`);
  }
}

export function openDb(file) {
  return new BoardDb(file);
}
