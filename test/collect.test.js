// 모의 관리자센터(test/mock/server.js)를 상대로 수집 전체 흐름을 확인한다.
// 실제 카카오 화면을 확인하는 테스트가 아니다.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startMock, expectedCounts } from './mock/server.js';
import { resolveConfig } from '../src/config.js';
import { collect } from '../src/collect.js';
import { NeedsHuman, ScreenError, EXIT } from '../src/session.js';
import { recordRun } from '../src/store.js';

const NOW = new Date('2026-12-20T06:00:00.000Z');
const FAST = { humanConfirmMs: 400, unknownGraceMs: 1200, humanGraceMs: 2500, pollMs: 80, idleWaitMs: 300, settleTimeoutMs: 8000 };
const EXPECTED = { all: 57, unread: 9, unanswered: 23, answered: 26, done: 8 };

async function setup(t, mockOptions = {}, cfgExtra = {}) {
  const mock = await startMock({ now: NOW, ...mockOptions });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'kcb-e2e-'));
  t.after(async () => {
    await mock.close();
    fs.rmSync(root, { recursive: true, force: true });
  });
  const userCfg = { chatListUrl: mock.chatListUrl, loginUrlPatterns: [mock.loginUrlPattern], limits: FAST, humanWaitMinutes: 0.2, ...cfgExtra };
  const logs = [];
  const run = (opts = {}) => collect(resolveConfig(userCfg, root), { headless: true, interactive: false, now: () => NOW, log: (s) => logs.push(s), ...opts });
  return { mock, root, userCfg, cfg: resolveConfig(userCfg, root), logs, run };
}

/** 안내 문구가 나오면 잠시 뒤 "사람"이 창 밖에서 인증을 끝낸다. */
const humanWhen = (logs, marker, act) => (s) => {
  logs.push(s);
  if (s.includes(marker)) setTimeout(act, 600);
};

test('탭 필터 + 무한 스크롤: 상태별 건수와 미응답 목록', async (t) => {
  const { mock, cfg, run } = await setup(t);
  assert.deepEqual(expectedCounts(mock.chats), EXPECTED);
  const snap = await run();
  assert.deepEqual(snap.counts, EXPECTED);
  assert.deepEqual(snap.displayed, EXPECTED, '필터 옆에 보이는 건수도 읽는다');
  assert.equal(snap.unanswered.length, 23);
  assert.equal(snap.notes.unparsedTimes, 0);
  assert.deepEqual(snap.notes.warnings, []);

  // 오래 기다린 순
  const times = snap.unanswered.map((u) => u.lastMessageAt);
  assert.deepEqual(times, [...times].sort());
  assert.equal(snap.unanswered.at(-1).lastMessageAt, '2026-12-20T05:40:00.000Z'); // 20분 전
  assert.equal(snap.unanswered.filter((u) => u.unread).length, 9);
  // 고객 메시지가 "오후 3:00"·"어제"처럼 시각으로 보여도, 시각 칸의 값을 읽는다.
  assert.ok(times.includes('2026-12-19T19:50:00.000Z'), '610분 전 = 오늘 오전 4:50');
  assert.ok(!times.includes(NOW.toISOString()), '메시지 "오후 3:00"을 시각으로 읽으면 안 된다');
  assert.equal(times.filter((x) => x === '2026-12-18T15:00:00.000Z').length, 7, '목록에 "어제"로 표시된 7건');

  // 읽기 전용: 줄을 누르지 않았고, 수집 중 쓰기 요청 기록이 남는다.
  assert.equal(mock.stats.writes, 0);
  assert.equal(mock.stats.interactions, 0);
  assert.ok(snap.notes.nonGetRequests.some((r) => /^POST .*\/api\/telemetry$/.test(r.request)));

  // 저장 파일에 고객 이름·대화 내용이 없다.
  recordRun(cfg, snap);
  for (const f of fs.readdirSync(cfg.dataDir)) {
    const text = fs.readFileSync(path.join(cfg.dataDir, f), 'utf8');
    assert.ok(!/고객이름|비밀메시지|인증번호가|chats\/\d/.test(text), `${f} 에 대화 정보가 남았습니다`);
  }
});

test('드롭다운 필터 + 페이지 넘김 + 줄에 식별자 없음', async (t) => {
  const { mock, run } = await setup(t, { filterUi: 'dropdown', paging: 'next', showCounts: false, rowIds: false });
  const snap = await run();
  assert.deepEqual(snap.counts, EXPECTED);
  assert.deepEqual(Object.values(snap.displayed), [null, null, null, null, null]);
  assert.ok(snap.notes.warnings.some((w) => w.includes('줄 내용으로 구분')));
  assert.equal(mock.stats.writes, 0);
});

test('체크박스 필터 + 더보기 + datetime 속성', async (t) => {
  const { mock, run } = await setup(t, { filterUi: 'checkbox', paging: 'more', timeAttr: true });
  const snap = await run();
  assert.deepEqual(snap.counts, EXPECTED);
  assert.ok(snap.unanswered.every((u) => u.precision === 'exact' && u.lastMessageAtLatest === null));
  assert.equal(snap.unanswered[0].lastMessageAt, new Date(NOW.getTime() - 520000 * 60_000).toISOString());
  assert.ok(snap.notes.warnings.some((w) => w.includes('처음 열린 목록을 전체로')));
  assert.equal(mock.stats.writes, 0);
});

test('빈 목록은 안내 문구가 보일 때만 0건으로 센다', async (t) => {
  const { run } = await setup(t, { chats: (await import('./mock/server.js')).defaultChats(NOW).filter((c) => c.status !== 'done') });
  const snap = await run();
  assert.deepEqual(snap.counts, { all: 49, unread: 9, unanswered: 23, answered: 26, done: 0 });
});

test('로그인이 풀려 있을 때: 창 없이 실행하면 기다리지 않고 알린다', async (t) => {
  const { mock, run } = await setup(t, { loggedIn: false });
  await assert.rejects(run(), (e) => e instanceof NeedsHuman && e.kind === 'login' && /npm run login/.test(e.message));
  assert.equal(mock.stats.interactions, 0, '로그인 화면에서 아무것도 누르거나 입력하지 않는다');
  assert.equal(mock.stats.apiCalls, 0);
});

test('로그인이 풀려 있을 때: 창이 있으면 사람이 로그인할 때까지 기다렸다가 이어서 한다', async (t) => {
  const { mock, logs, run } = await setup(t, { loggedIn: false });
  const snap = await run({ interactive: true, log: humanWhen(logs, '[로그인 필요]', mock.human.login) });
  assert.deepEqual(snap.counts, EXPECTED);
  assert.equal(mock.stats.interactions, 0);
  assert.ok(logs.some((l) => l.includes('자동화는 멈춘 상태')));
  assert.ok(logs.some((l) => l.includes('완료를 확인했습니다')));
});

test('사람이 끝내 로그인하지 않으면 정해진 시간 뒤 중단한다', async (t) => {
  const { mock, run } = await setup(t, { loggedIn: false }, { humanWaitMinutes: 0.03 });
  await assert.rejects(run({ interactive: true }), (e) => e instanceof NeedsHuman && e.kind === 'login' && /완료되지 않아/.test(e.message));
  assert.equal(mock.stats.interactions, 0);
});

test('관리자 추가인증 화면: 멈추고 사람에게 요청한다', async (t) => {
  const { mock, logs, run } = await setup(t, { extraAuthed: false });
  await assert.rejects(run(), (e) => e instanceof NeedsHuman && e.kind === 'extra_auth');
  assert.equal(mock.stats.interactions, 0);
  assert.equal(mock.stats.apiCalls, 0);

  const snap = await run({ interactive: true, log: humanWhen(logs, '[관리자 추가인증 필요]', mock.human.extraAuth) });
  assert.deepEqual(snap.counts, EXPECTED);
  assert.equal(mock.stats.interactions, 0, '인증 화면에서 아무것도 누르거나 입력하지 않는다');
});

test('수집 도중 로그인이 풀리면 센 것을 버린다', async (t) => {
  const { mock, logs, run } = await setup(t, { expireAfterApiCalls: 4 });
  await assert.rejects(run(), (e) => e instanceof NeedsHuman && e.kind === 'login' && /저장하지 않았습니다/.test(e.message));

  // 창이 있으면 사람이 다시 로그인한 뒤 처음부터 다시 센다.
  mock.state.session = true;
  mock.state.expired = false;
  mock.stats.apiCalls = 0;
  const snap = await run({ interactive: true, log: humanWhen(logs, '[로그인 필요]', mock.human.login) });
  assert.deepEqual(snap.counts, EXPECTED);
  assert.ok(logs.some((l) => l.includes('처음부터 다시')));
  assert.equal(mock.stats.interactions, 0);
});

test('수집 도중 추가인증 창이 뜨면 멈췄다가 인증 뒤 처음부터 다시 센다', async (t) => {
  const { mock, logs, run } = await setup(t, { extraAuthAfterApiCalls: 5 });
  const snap = await run({ interactive: true, log: humanWhen(logs, '[관리자 추가인증 필요]', mock.human.extraAuth) });
  assert.deepEqual(snap.counts, EXPECTED);
  assert.ok(logs.some((l) => l.includes('수집 도중 관리자 추가인증 필요')));
  assert.equal(mock.stats.interactions, 0);
  assert.equal(mock.stats.writes, 0);
});

test('필터가 적용되지 않으면 잘못된 숫자를 내지 않고 중단한다', async (t) => {
  const { run } = await setup(t, { brokenFilters: true });
  await assert.rejects(run(), (e) => e instanceof ScreenError && e.code === 'filter_not_applied');
});

test('화면의 필터 이름이 다르면 무엇을 고쳐야 하는지 알려 준다', async (t) => {
  const { run } = await setup(t, {}, { statuses: { unanswered: { labels: ['없는 이름'] } } });
  await assert.rejects(run(), (e) => e instanceof ScreenError && e.code === 'filter_not_found' && /statuses\.unanswered\.labels/.test(e.message));
});

test('채팅 목록이 아닌 화면이면 알아보지 못했다고 알린다', async (t) => {
  const { run } = await setup(t, { blankChatPage: true });
  await assert.rejects(run(), (e) => e instanceof ScreenError && e.code === 'unknown_screen' && /npm run probe/.test(e.message));
});

test('설정한 주소로 가는 쓰기 요청을 막을 수 있다', async (t) => {
  const { mock, run } = await setup(t, {}, { readOnly: { blockUrlPatterns: ['/api/telemetry'] } });
  const snap = await run();
  assert.deepEqual(snap.counts, EXPECTED);
  assert.equal(mock.stats.telemetry, 0);
  assert.ok(snap.notes.blockedRequests.length > 0);
});

function runCli(args, cwd) {
  const cli = fileURLToPath(new URL('../src/cli.js', import.meta.url));
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [cli, ...args], { cwd, env: process.env });
    let out = '';
    child.stdout.on('data', (d) => (out += d));
    child.stderr.on('data', (d) => (out += d));
    child.on('close', (code) => resolve({ code, out }));
  });
}

test('명령줄: 수집 → 저장 → 현황판, 로그인 필요 시 종료 코드 2', async (t) => {
  const { mock, root, userCfg } = await setup(t);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(userCfg));

  let r = await runCli(['collect', '--headless'], root);
  assert.equal(r.code, EXIT.ok, r.out);
  assert.match(r.out, /미응답\s+23건/);
  assert.match(r.out, /화면 23 · 일치/);
  const latest = JSON.parse(fs.readFileSync(path.join(root, 'data', 'latest.json'), 'utf8'));
  assert.equal(latest.counts.all, 57);
  let html = fs.readFileSync(path.join(root, 'out', 'dashboard.html'), 'utf8');
  assert.ok(html.includes('미응답 상담') && !/고객이름|비밀메시지/.test(html));

  // 로그인이 풀린 뒤 다시 실행
  mock.state.session = false;
  r = await runCli(['collect', '--headless'], root);
  assert.equal(r.code, EXIT.login, r.out);
  assert.match(r.out, /로그인이 풀려 있습니다/);
  const status = JSON.parse(fs.readFileSync(path.join(root, 'data', 'status.json'), 'utf8'));
  assert.equal(status.ok, false);
  assert.equal(status.reason, 'login');
  html = fs.readFileSync(path.join(root, 'out', 'dashboard.html'), 'utf8');
  assert.ok(html.includes('로그인이 풀려 수집하지 못했습니다'), '실패가 현황판에 드러난다');
  assert.equal(JSON.parse(fs.readFileSync(path.join(root, 'data', 'latest.json'), 'utf8')).counts.all, 57, '이전 집계는 그대로');

  // 추가인증이 필요한 상태
  mock.state.session = true;
  mock.state.extra = false;
  r = await runCli(['collect', '--headless'], root);
  assert.equal(r.code, EXIT.extra_auth, r.out);
});

test('명령줄: 화면 구조 저장에 대화 내용이 남지 않는다', async (t) => {
  const { root, userCfg } = await setup(t);
  fs.writeFileSync(path.join(root, 'config.json'), JSON.stringify(userCfg));
  const r = await runCli(['probe', '--headless'], root);
  assert.equal(r.code, EXIT.ok, r.out);
  const text = fs.readFileSync(path.join(root, 'out', 'probe.txt'), 'utf8');
  assert.ok(text.includes('답변하지 않은 상담'), '필터 이름은 보인다');
  assert.ok(text.includes('li.item_chat'), '줄 구조가 보인다');
  assert.ok(!/고객이름|비밀메시지|문의드립니다|인증번호가 안 와요/.test(text), '고객 이름과 메시지는 가려진다');
});
