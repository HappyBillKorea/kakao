import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { resolveConfig } from '../src/config.js';
import { recordRun, recordFailure, loadBoardData, compareWithPrevious, sanitizeSnapshot, overdueCounts } from '../src/store.js';
import { renderDashboard } from '../src/dashboard.js';

const tmpCfg = (extra = {}) => resolveConfig(extra, fs.mkdtempSync(path.join(os.tmpdir(), 'kcb-store-')));

const snapshot = (date, collectedAt, counts, unanswered = []) => ({
  version: 1,
  collectedAt,
  date,
  timezone: 'Asia/Seoul',
  counts: { all: 0, unread: 0, unanswered: 0, answered: 0, done: 0, ...counts },
  displayed: { all: null, unread: null, unanswered: null, answered: null, done: null },
  unanswered,
  notes: { rowMode: 'auto', unparsedTimes: 0, warnings: [], nonGetRequests: [], blockedRequests: [] },
});

test('허용된 항목만 저장한다', () => {
  const dirty = snapshot('2026-12-20', '2026-12-20T06:00:00.000Z', { all: 3, unanswered: 1 }, [
    {
      status: 'unanswered',
      unread: true,
      lastMessageAt: '2026-12-19T03:00:00.000Z',
      lastMessageAtLatest: null,
      precision: 'minute',
      // 아래는 저장되면 안 되는 값
      key: 'l:/_ch/chats/123456',
      name: '고객이름-1',
      preview: '비밀메시지-1',
      times: ['오후 12:00'],
    },
  ]);
  dirty.customerNames = ['고객이름-1'];
  dirty.notes.raw = '비밀메시지-1';
  const clean = sanitizeSnapshot(dirty);
  const text = JSON.stringify(clean);
  assert.ok(!text.includes('고객이름') && !text.includes('비밀메시지') && !text.includes('123456') && !text.includes('오후 12:00'));
  assert.deepEqual(Object.keys(clean.unanswered[0]).sort(), ['lastMessageAt', 'lastMessageAtLatest', 'precision', 'status', 'unread']);
  assert.deepEqual(Object.keys(clean).sort(), ['collectedAt', 'counts', 'date', 'displayed', 'notes', 'timezone', 'unanswered', 'version']);
});

test('날짜별로 저장하고 이전 날짜와 비교한다', () => {
  const cfg = tmpCfg();
  recordRun(cfg, snapshot('2026-12-17', '2026-12-17T06:00:00.000Z', { all: 40, unanswered: 9 }));
  recordRun(cfg, snapshot('2026-12-19', '2026-12-19T01:00:00.000Z', { all: 50, unanswered: 20 }));
  recordRun(cfg, snapshot('2026-12-19', '2026-12-19T08:00:00.000Z', { all: 52, unanswered: 12 })); // 같은 날 다시 실행
  let { history } = loadBoardData(cfg);
  assert.equal(history.days['2026-12-19'].counts.unanswered, 12);
  assert.equal(history.days['2026-12-19'].runs, 2);
  // 어제 기록이 없으면 그 전의 가장 가까운 기록과 비교한다.
  let cmp = compareWithPrevious(history, '2026-12-19');
  assert.equal(cmp.prevDate, '2026-12-17');
  assert.equal(cmp.isYesterday, false);
  assert.equal(cmp.delta.unanswered, 3);

  recordRun(cfg, snapshot('2026-12-20', '2026-12-20T06:00:00.000Z', { all: 57, unanswered: 23 }));
  ({ history } = loadBoardData(cfg));
  cmp = compareWithPrevious(history, '2026-12-20');
  assert.equal(cmp.isYesterday, true);
  assert.equal(cmp.delta.unanswered, 11);
  assert.equal(compareWithPrevious(history, '2026-12-17'), null);
});

test('실패는 상태만 남기고 집계 기록은 건드리지 않는다', () => {
  const cfg = tmpCfg();
  recordRun(cfg, snapshot('2026-12-20', '2026-12-20T06:00:00.000Z', { all: 57, unanswered: 23 }));
  const before = fs.readFileSync(path.join(cfg.dataDir, 'history.json'), 'utf8');
  recordFailure(cfg, { reason: 'login', message: '로그인이 풀려 있습니다.', at: new Date('2026-12-20T09:00:00.000Z') });
  const { status, latest } = loadBoardData(cfg);
  assert.equal(fs.readFileSync(path.join(cfg.dataDir, 'history.json'), 'utf8'), before);
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'login');
  assert.equal(status.lastSuccessAt, '2026-12-20T06:00:00.000Z');
  assert.equal(latest.counts.unanswered, 23);
});

test('기준 시간 초과 건수: 확실한 것과 날짜만 알아서 가능성만 있는 것을 나눈다', () => {
  const at = '2026-12-20T06:00:00.000Z';
  const snap = snapshot('2026-12-20', at, { unanswered: 4 }, [
    { status: 'unanswered', lastMessageAt: '2026-12-18T06:00:00.000Z', lastMessageAtLatest: null, precision: 'minute' }, // 48시간
    { status: 'unanswered', lastMessageAt: '2026-12-18T15:00:00.000Z', lastMessageAtLatest: '2026-12-19T14:59:59.000Z', precision: 'day' }, // 15~39시간
    { status: 'unanswered', lastMessageAt: '2026-12-20T05:00:00.000Z', lastMessageAtLatest: null, precision: 'minute' }, // 1시간
    { status: 'unanswered', lastMessageAt: null, lastMessageAtLatest: null, precision: 'unknown' },
  ]);
  assert.deepEqual(overdueCounts(snap, 24), { sure: 1, maybe: 1 });
});

test('현황판: 숫자, 어제 대비, 강조 표시', () => {
  const cfg = tmpCfg({ channelName: '<b>테스트</b> 채널' });
  recordRun(cfg, snapshot('2026-12-19', '2026-12-19T06:00:00.000Z', { all: 50, unread: 4, unanswered: 20, answered: 25, done: 5 }));
  recordRun(
    cfg,
    snapshot('2026-12-20', '2026-12-20T06:00:00.000Z', { all: 57, unread: 9, unanswered: 23, answered: 26, done: 8 }, [
      { status: 'unanswered', unread: false, lastMessageAt: '2026-12-18T06:00:00.000Z', lastMessageAtLatest: null, precision: 'minute' },
      { status: 'unanswered', unread: true, lastMessageAt: '2026-12-18T15:00:00.000Z', lastMessageAtLatest: '2026-12-19T14:59:59.000Z', precision: 'day' },
      { status: 'unanswered', unread: false, lastMessageAt: '2026-12-20T05:00:00.000Z', lastMessageAtLatest: null, precision: 'minute' },
    ]),
  );
  const html = renderDashboard(loadBoardData(cfg), cfg);
  assert.ok(html.includes('&lt;b&gt;테스트&lt;/b&gt; 채널 고객응대 현황판'), '채널 이름은 이스케이프한다');
  assert.ok(!html.includes('<b>테스트</b>'));
  for (const s of ['총 문의', '읽지 않음', '미응답', '답변함', '완료', '57', '23', '어제보다 3건 늘어남', '어제보다 5건 늘어남']) assert.ok(html.includes(s), s);
  assert.equal((html.match(/<tr class="overdue">/g) || []).length, 1);
  assert.equal((html.match(/<tr class="maybe">/g) || []).length, 1);
  assert.ok(html.includes('24시간 초과 1건'));
  assert.ok(html.includes('2일')); // 48시간 기다린 건
  assert.ok(html.includes('15시간 ~ 1일 15시간'));
  assert.ok(html.includes('미응답 · 읽지 않음'));
});

test('현황판: 자료가 없을 때와 수집 실패 안내', () => {
  const cfg = tmpCfg();
  let html = renderDashboard(loadBoardData(cfg), cfg);
  assert.ok(html.includes('아직 수집한 자료가 없습니다'));
  recordFailure(cfg, { reason: 'extra_auth', message: '관리자 추가인증이 필요합니다.' });
  html = renderDashboard(loadBoardData(cfg), cfg);
  assert.ok(html.includes('관리자 추가인증이 필요해 수집하지 못했습니다'));
  assert.ok(html.includes('role="alert"'));
});
