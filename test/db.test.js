import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, DAILY_LIMIT } from '../src/db.js';
import { analyzeMessage } from '../src/analysis.js';

const TZ = 'Asia/Seoul';
const tmpDb = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'kcb-db-'));
  const file = path.join(dir, 'board.db');
  return { dir, file, db: openDb(file) };
};
const iso = (s) => new Date(s).toISOString();

/** 수집 코드가 돌려주는 모양의 결과를 만든다. rows 에는 이름과 메시지 내용이 들어 있다. */
function run(collectedAt, { unanswered = [], answered = [], done = [] }) {
  const at = new Date(collectedAt);
  const rows = {
    unanswered: unanswered.map((r) => ({ key: r.key, status: 'unanswered', unread: Boolean(r.unread), lastMessageAt: iso(r.at), lastMessageAtLatest: null, precision: r.precision || 'minute', name: r.name || '', text: r.text || '' })),
    answered: answered.map((r) => ({ key: r.key, lastMessageAt: iso(r.at), lastMessageAtLatest: null, precision: r.precision || 'minute' })),
    done,
  };
  return {
    rows,
    version: 1,
    collectedAt: at.toISOString(),
    date: new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(at),
    timezone: TZ,
    counts: { all: unanswered.length + answered.length + done.length, unread: unanswered.filter((r) => r.unread).length, unanswered: unanswered.length, answered: answered.length, done: done.length },
    displayed: { all: null, unread: null, unanswered: null, answered: null, done: null },
    unanswered: rows.unanswered.map(({ status, unread, lastMessageAt, lastMessageAtLatest, precision }) => ({ status, unread, lastMessageAt, lastMessageAtLatest, precision })),
    notes: { rowMode: 'auto', keyModes: {}, unparsedTimes: 0, warnings: [], nonGetRequests: [], blockedRequests: [] },
  };
}
const save = (db, raw) => db.saveRun('ch1', raw, { analyze: analyzeMessage, tz: TZ, overdueHours: 24 });

test('설정: 채널과 수집 주기', () => {
  const { db } = tmpDb();
  assert.deepEqual(db.settings(), { channels: [], activeId: null, intervalHours: 0 });
  db.saveSettings({ channels: [{ id: 'a', name: '가게', url: 'https://center-pf.kakao.com/_x/chats' }], activeId: 'a', intervalHours: 8 });
  assert.equal(db.activeChannel().name, '가게');
  assert.equal(db.settings().intervalHours, 8);
  db.saveSettings({ ...db.settings(), intervalHours: 1 });
  assert.equal(db.settings().intervalHours, 0, '정해 둔 주기가 아니면 수동으로 돌아간다');
  db.close();
});

test('수집은 하루 3회까지만 허용한다', () => {
  const { db } = tmpDb();
  const day1 = new Date('2026-12-20T01:00:00Z');
  assert.equal(DAILY_LIMIT, 3);
  for (let i = 0; i < 3; i++) {
    assert.equal(db.canCollect(day1, TZ).ok, true);
    db.finishAttempt(db.beginAttempt('ch1', day1, TZ), { ok: i !== 1, reason: i === 1 ? 'unknown_screen' : null });
  }
  const gate = db.canCollect(day1, TZ);
  assert.deepEqual({ ok: gate.ok, reason: gate.reason, used: gate.used, limit: gate.limit }, { ok: false, reason: 'limit', used: 3, limit: 3 });
  // 다른 채널로 바꿔도 같은 계정이므로 횟수는 합쳐서 센다.
  db.beginAttempt('ch2', day1, TZ);
  assert.equal(db.canCollect(day1, TZ).used, 4);
  // 한국 시간으로 날짜가 바뀌면 다시 할 수 있다.
  assert.equal(db.canCollect(new Date('2026-12-20T15:00:01Z'), TZ).ok, true);
  db.close();
});

test('로그인이 필요해 목록을 읽기 전에 멈춘 시도는 횟수에서 뺀다', () => {
  const { db } = tmpDb();
  const now = new Date('2026-12-20T01:00:00Z');
  db.finishAttempt(db.beginAttempt('ch1', now, TZ), { ok: false, reason: 'login', message: '로그인 필요', counted: false });
  assert.equal(db.canCollect(now, TZ).used, 0);
  const st = db.board('ch1').status;
  assert.equal(st.ok, false);
  assert.equal(st.reason, 'login');
  db.close();
});

test('이상 접속 경고 뒤에는 사람이 풀 때까지 수집하지 않는다', () => {
  const { db, file } = tmpDb();
  const now = new Date('2026-12-20T01:00:00Z');
  db.pause('abnormal_access', now);
  assert.equal(db.canCollect(now, TZ).ok, false);
  assert.equal(db.canCollect(now, TZ).reason, 'paused');
  db.close();
  // 앱을 껐다 켜도, 날짜가 바뀌어도 그대로 멈춰 있다.
  const again = openDb(file);
  assert.equal(again.canCollect(new Date('2026-12-25T01:00:00Z'), TZ).reason, 'paused');
  again.resume();
  assert.equal(again.canCollect(new Date('2026-12-25T01:00:00Z'), TZ).ok, true);
  again.close();
});

test('수집 결과를 저장하고 문의 이벤트를 만든다. 같은 문의는 다시 세지 않는다', () => {
  const { db } = tmpDb();
  const first = run('2026-12-20T06:00:00Z', {
    unanswered: [
      { key: 'c1', at: '2026-12-20T05:30:00Z', name: '김민지', text: '수강료가 얼마인가요?', unread: true },
      { key: 'c2', at: '2026-12-19T02:00:00Z', name: '박서준', text: '환불해 주세요 정말 화가 납니다' },
      { key: 'c3', at: '2026-12-18T15:00:00Z', precision: 'day', name: '이도윤', text: '급합니다 예약 가능한가요' },
    ],
    answered: [{ key: 'a1', at: '2026-12-20T04:00:00Z' }],
    done: ['d1'],
  });
  const snap = save(db, first);
  assert.equal(snap.counts.unanswered, 3);
  assert.deepEqual(
    snap.unanswered.map((u) => [u.category, u.topic, u.urgent, u.complaint]),
    [
      ['price', 'price_amount', false, false],
      ['complaint', 'complaint_service', false, true],
      ['apply', 'apply_reserve', true, false],
    ],
  );
  let events = db.events('ch1', '2026-12-01', '2026-12-31');
  assert.equal(events.length, 3, '첫 수집에서는 이미 답변된 상담을 새 문의로 세지 않는다');
  const e1 = events.find((e) => e.category === 'price');
  assert.deepEqual([e1.date, e1.hour, e1.weekday, e1.source], ['2026-12-20', 14, 0, 'observed']);
  const e3 = events.find((e) => e.category === 'apply');
  assert.equal(e3.hour, null, '날짜만 아는 문의는 시간대를 남기지 않는다');

  // 같은 문의가 그대로 미응답이면 다시 세지 않는다.
  save(db, { ...first, collectedAt: iso('2026-12-20T09:00:00Z') });
  assert.equal(db.events('ch1', '2026-12-01', '2026-12-31').length, 3);

  // c1 에 답변이 달렸고(응답 시간 55분), c2 는 고객이 다시 물었고, 새 상담 a2 는 들어와서 이미 답변됐다.
  const third = run('2026-12-20T12:00:00Z', {
    unanswered: [
      { key: 'c2', at: '2026-12-20T10:00:00Z', name: '박서준', text: '왜 답이 없나요' },
      { key: 'c3', at: '2026-12-18T15:00:00Z', precision: 'day', name: '이도윤', text: '급합니다 예약 가능한가요' },
    ],
    answered: [
      { key: 'a1', at: '2026-12-20T04:00:00Z' },
      { key: 'c1', at: '2026-12-20T06:25:00Z' },
      { key: 'a2', at: '2026-12-20T11:00:00Z' },
    ],
    done: ['d1'],
  });
  save(db, third);
  events = db.events('ch1', '2026-12-01', '2026-12-31');
  assert.equal(events.length, 5);
  assert.equal(events.find((e) => e.category === 'price').responseMinutes, 55);
  assert.equal(events.filter((e) => e.source === 'inferred').length, 1);
  assert.equal(events.filter((e) => e.category === 'complaint').length, 2);

  const board = db.board('ch1');
  assert.equal(board.latest.counts.unanswered, 2);
  assert.equal(board.history.days['2026-12-20'].runs, 3);
  assert.equal(board.status, null);
  db.close();
});

test('DB 파일에 이름·전화번호·이메일·메시지 내용·줄 키가 남지 않는다', () => {
  const { db, dir, file } = tmpDb();
  const secrets = ['김민지', '박서준', '010-2345-6789', 'minji.kim@example.com', '수강료가', '환불해', '화가 납니다', 'chat-key-1001', 'chat-key-1002', 'chat-key-1003'];
  save(
    db,
    run('2026-12-20T06:00:00Z', {
      unanswered: [
        { key: 'chat-key-1001', at: '2026-12-20T05:30:00Z', name: '김민지', text: '수강료가 얼마인가요? 010-2345-6789 로 연락주세요' },
        { key: 'chat-key-1002', at: '2026-12-19T02:00:00Z', name: '박서준', text: '환불해 주세요 정말 화가 납니다 minji.kim@example.com' },
      ],
      answered: [{ key: 'chat-key-1003', at: '2026-12-20T04:00:00Z' }],
    }),
  );
  db.finishAttempt(db.beginAttempt('ch1', new Date('2026-12-20T06:00:00Z'), TZ), { ok: true });
  db.close();
  for (const name of fs.readdirSync(dir)) {
    const bytes = fs.readFileSync(path.join(dir, name));
    for (const s of secrets) {
      assert.equal(bytes.includes(Buffer.from(s, 'utf8')), false, `${name} 에 "${s}" 가 남아 있습니다`);
      assert.equal(bytes.includes(Buffer.from(s, 'utf16le')), false, `${name} 에 "${s}" 가 남아 있습니다(utf16)`);
    }
  }
  // 남는 것은 분류 라벨과 시각뿐이다.
  const again = openDb(file);
  const cols = again.db.prepare("SELECT name FROM pragma_table_info('events')").all().map((r) => r.name);
  assert.deepEqual(cols, ['id', 'channel', 'date', 'hour', 'weekday', 'at', 'category', 'topic', 'urgent', 'complaint', 'responseMinutes', 'source']);
  assert.deepEqual(again.db.prepare("SELECT name FROM pragma_table_info('chats')").all().map((r) => r.name), ['channel', 'k', 'state', 'lastAt', 'pendingEvent']);
  for (const row of again.db.prepare('SELECT k FROM chats').all()) assert.match(row.k, /^[0-9a-f]{24}$/);
  again.close();
});

test('채널 자료 지우기는 그 채널의 수집 자료만 지운다', () => {
  const { db } = tmpDb();
  save(db, run('2026-12-20T06:00:00Z', { unanswered: [{ key: 'c1', at: '2026-12-20T05:30:00Z', text: '가격 문의' }] }));
  db.saveSettings({ channels: [{ id: 'ch1', name: '가게', url: 'https://center-pf.kakao.com/_x/chats' }], activeId: 'ch1', intervalHours: 0 });
  db.clearChannel('ch1');
  assert.equal(db.board('ch1').latest, null);
  assert.equal(db.events('ch1', '2026-01-01', '2026-12-31').length, 0);
  assert.equal(db.settings().channels.length, 1);
  db.close();
});
