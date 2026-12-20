// 데스크톱 앱을 실제로 띄워 모의 관리자센터로 확인한다.
// Electron 이 설치돼 있지 않거나(app 폴더에서 npm install), 화면이 없는 리눅스(xvfb-run 없이)에서는 건너뛴다.

import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { startMock, sampleChats, expectedCounts, SAMPLE_SECRETS, MOCK_COOKIE } from './mock/server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);

function electronPath() {
  try {
    const p = createRequire(path.join(ROOT, 'app', 'package.json'))('electron');
    return typeof p === 'string' && fs.existsSync(p) ? p : null;
  } catch {
    return null;
  }
}
const EXE = electronPath();
const skip = !EXE ? 'Electron 이 없습니다 (app 폴더에서 npm install)' : process.platform === 'linux' && !process.env.DISPLAY ? '화면이 없습니다 (xvfb-run -a npm test 로 실행)' : false;

const FAST = { humanConfirmMs: 400, unknownGraceMs: 1500, humanGraceMs: 2500, pollMs: 80, idleWaitMs: 300, settleTimeoutMs: 8000 };
const SHOTS = process.env.KCB_SHOTS || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(mock, userData = fs.mkdtempSync(path.join(os.tmpdir(), 'kcb-app-'))) {
  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: EXE,
    args: [ROOT, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])],
    env: { ...process.env, KCB_USER_DATA: userData, KCB_ALLOW_LOCAL: '1', KCB_TEST_CONFIG: JSON.stringify({ loginUrlPatterns: [mock.loginUrlPattern], limits: FAST }) },
  });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 860 }).catch(() => {});
  await page.waitForSelector('#screen h1');
  return { app, page, userData };
}

async function addChannel(page, mock, name = '우리가게') {
  await page.click('[data-nav="settings"]');
  await page.fill('input[name="name"]', name);
  await page.fill('input[name="url"]', mock.chatListUrl);
  await page.click('form[data-form="channel"] button[type="submit"]');
  await page.waitForSelector('.chan');
}

const text = (page, sel) => page.textContent(sel);
const idle = (page) =>
  page.waitForFunction(() => document.querySelector('#collect').textContent === '지금 수집' && !document.querySelector('#notices .banner.info strong')?.textContent.includes('수집 중'), null, { timeout: 90_000 });
const collected = (page) => page.waitForFunction(() => /마지막 수집/.test(document.querySelector('#collect-note').textContent) && document.querySelector('#collect').textContent === '지금 수집', null, { timeout: 90_000 });
const panelOpen = (page) => page.waitForSelector('#login-panel:not([hidden])', { timeout: 30_000 });
const panelClosed = (page) => page.waitForSelector('#login-panel[hidden]', { state: 'attached', timeout: 30_000 });

function filesUnder(dir) {
  const out = [];
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...filesUnder(full));
    else if (e.isFile()) out.push(full);
  }
  return out;
}

/** 폴더 안의 모든 파일에서 글자를 찾는다(UTF-8, UTF-16). */
function findOnDisk(dir, needles) {
  const hits = [];
  for (const file of filesUnder(dir)) {
    let bytes;
    try {
      bytes = fs.readFileSync(file);
    } catch {
      continue;
    }
    for (const n of needles) {
      if (bytes.includes(Buffer.from(n, 'utf8')) || bytes.includes(Buffer.from(n, 'utf16le'))) hits.push(`${path.relative(dir, file)}: ${n}`);
    }
  }
  return hits;
}

const MESSAGE_FRAGMENTS = ['수강료가 얼마', '불쾌합니다', '며칠째 기다리고', '환불 받고 싶은데', '예약자 이름은'];

test('처음 실행: 로그인을 요청하고, 사람이 로그인하면 이어서 수집한다. 숫자는 관리자센터와 같고 원문은 남지 않는다', { skip, timeout: 240_000 }, async () => {
  const now = new Date();
  const mock = await startMock({ now, chats: sampleChats(now), loggedIn: false, cacheable: true });
  const { app, page, userData } = await launch(mock);
  try {
    assert.equal(await text(page, '#screen h1'), '설정', '채널이 없으면 설정 화면부터 보인다');
    await addChannel(page, mock);
    assert.match(await text(page, '#quota'), /0\/3회/);

    // 로그인이 안 돼 있다: 수집하지 않고 앱 안의 로그인 화면을 보여 준다.
    await page.click('#collect');
    await panelOpen(page);
    await sleep(1500);
    assert.match(await text(page, '#login-hint'), /직접 로그인/);
    assert.equal(mock.stats.apiCalls, 0, '로그인 전에는 목록을 읽지 않는다');
    assert.equal(mock.stats.interactions, 0, '로그인 화면에서 아무것도 누르거나 입력하지 않는다');
    assert.match(await text(page, '#quota'), /0\/3회/, '로그인 때문에 못 한 시도는 횟수에 넣지 않는다');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'login-request.png') });

    // 사람이 직접 로그인을 끝내면 화면이 닫히고 수집이 이어진다.
    mock.human.login();
    await panelClosed(page);
    await collected(page);
    assert.match(await text(page, '#quota'), /1\/3회/);
    assert.equal(mock.stats.writes, 0, '읽음 처리 같은 쓰기 요청을 만들지 않는다');
    assert.equal(mock.stats.interactions, 0);

    // 현황: 상태별 숫자가 모의 관리자센터와 같다.
    await page.click('[data-nav="dashboard"]');
    await page.waitForSelector('.tiles .tile');
    const want = expectedCounts(mock.chats);
    const tiles = await page.$$eval('.tiles .tile', (els) => els.map((e) => [e.querySelector('h2').textContent, Number(e.querySelector('.value').firstChild.textContent)]));
    assert.deepEqual(tiles, [
      ['총 문의', want.all],
      ['읽지 않은 상담', want.unread],
      ['미응답', want.unanswered],
      ['답변한 상담', want.answered],
      ['완료된 상담', want.done],
    ]);
    const verify = await page.$$eval('details.card tbody tr', (rows) => rows.map((r) => [...r.cells].map((c) => c.textContent.trim())));
    assert.equal(verify.length, 5);
    for (const row of verify) {
      assert.equal(row[1], row[2], `${row[0]}: 센 수와 화면에 표시된 수`);
      assert.match(row[3], /일치/);
    }
    // 미응답 목록: 오래 기다린 순, 24시간 넘은 건 강조.
    const rows = await page.$$eval('#screen section.card table tbody tr', (trs) => trs.map((tr) => ({ cls: tr.className, cells: [...tr.cells].map((c) => c.textContent.trim()) })));
    assert.equal(rows.length, want.unanswered);
    assert.equal(rows[0].cls, 'overdue');
    assert.match(rows[0].cells[4], /24시간 초과/);
    assert.equal(rows[rows.length - 1].cls, '');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'dashboard.png'), fullPage: false });

    // 통계
    await page.click('[data-nav="stats"]');
    await page.waitForSelector('.filters');
    assert.match(await text(page, '#screen'), /평균 첫 응답 시간/);
    assert.match(await text(page, '#screen'), /대비 미응답/);
    await page.click('[data-period="month"]');
    await page.waitForSelector('[data-period="month"][aria-pressed="true"]');
    assert.ok((await page.$$('.cols-plot .col')).length >= 28, '이번 달 날짜별 막대');
    assert.ok((await page.$$('.heat .cell')).length === 7 * 24, '요일·시간대 칸');
    await page.click('[data-period="today"]');
    await page.waitForSelector('[data-period="today"][aria-pressed="true"]');

    // 상담 분석
    await page.click('[data-nav="analysis"]');
    await page.waitForSelector('#screen h1');
    const analysis = await text(page, '#screen');
    assert.match(analysis, /주의 대화/);
    assert.match(analysis, /불만/);
    assert.match(analysis, /급함/);
    await page.click('[data-period="month"]');
    await page.waitForSelector('[data-period="month"][aria-pressed="true"]');
    const cats = await page.$$eval('#screen .two figure:first-child .bar-name', (els) => els.map((e) => e.textContent));
    assert.deepEqual([...cats].sort(), ['가격', '기타', '불만', '신청 방법', '일정', '환불·취소'].sort());
    assert.ok((await page.$$('#screen .two figure:last-child .bar-row')).length >= 5, '자주 묻는 질문 주제');

    // 어느 화면에도 고객 이름·연락처·메시지 내용이 없다.
    for (const screen of ['dashboard', 'stats', 'analysis', 'settings']) {
      await page.click(`[data-nav="${screen}"]`);
      await page.waitForSelector('#screen h1');
      const html = await page.content();
      for (const s of [...SAMPLE_SECRETS, ...MESSAGE_FRAGMENTS]) assert.equal(html.includes(s), false, `${screen} 화면에 "${s}"`);
    }
  } finally {
    await app.close();
    await mock.close();
  }
  // 앱 자료 폴더 전체에 이름·연락처·메시지 내용·로그인 쿠키 값이 평문으로 없다.
  assert.ok(fs.existsSync(path.join(userData, 'board.db')));
  assert.deepEqual(findOnDisk(userData, [...SAMPLE_SECRETS, ...MESSAGE_FRAGMENTS, MOCK_COOKIE]), []);
});

test('수집 도중 로그인이 풀리면 센 것을 버리고 로그인을 요청한다. 추가인증이 떠도 마찬가지다', { skip, timeout: 240_000 }, async () => {
  const now = new Date();
  const mock = await startMock({ now, chats: sampleChats(now), expireAfterApiCalls: 3 });
  const { app, page } = await launch(mock);
  try {
    await addChannel(page, mock);
    await page.click('#collect');
    await panelOpen(page); // 도중에 로그인이 풀렸다
    assert.equal(mock.stats.interactions, 0);
    assert.match(await text(page, '#quota'), /1\/3회/, '목록을 읽다가 끊긴 시도는 횟수에 넣는다');
    await page.click('#login-panel [data-act="login-close"]');
    await panelClosed(page);
    await page.click('[data-nav="dashboard"]');
    await page.waitForSelector('#screen .empty');
    assert.match(await text(page, '#screen'), /아직 수집한 자료가 없습니다/, '일부만 센 숫자는 저장하지 않는다');
    assert.match(await text(page, '#notices'), /로그인/);
    assert.match(await text(page, '#login-state'), /로그인 필요/);

    // 사람이 로그인한 뒤 로그인 화면을 열면 확인하고 닫힌다.
    mock.human.login();
    await page.click('#notices [data-act="login-open"]');
    await panelClosed(page);
    await page.waitForFunction(() => /로그인됨/.test(document.querySelector('#login-state').textContent));

    // 이번에는 관리자 추가인증이 다시 뜬다: 수집하지 않고 인증을 요청한다.
    mock.state.extra = false;
    const before = mock.stats.apiCalls;
    await idle(page);
    await page.click('#collect');
    await panelOpen(page);
    await sleep(1200);
    assert.match(await text(page, '#login-hint'), /인증을 직접 완료/);
    assert.equal(mock.stats.apiCalls, before, '추가인증 전에는 목록을 읽지 않는다');
    assert.equal(mock.stats.interactions, 0, '인증 화면에서 아무것도 누르거나 입력하지 않는다');
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'extra-auth-request.png') });
    mock.human.extraAuth();
    await panelClosed(page);
    await collected(page);
    assert.match(await text(page, '#quota'), /2\/3회/);
    assert.equal(mock.stats.writes, 0);
    assert.equal(mock.stats.interactions, 0);
  } finally {
    await app.close();
    await mock.close();
  }
});

test('수집은 하루 3회까지만 한다', { skip, timeout: 240_000 }, async () => {
  const now = new Date();
  const mock = await startMock({ now, chats: sampleChats(now) });
  const { app, page } = await launch(mock);
  try {
    await addChannel(page, mock);
    for (let i = 1; i <= 3; i++) {
      await page.click('#collect');
      await page.waitForFunction((n) => document.querySelector('#quota').textContent.includes(`${n}/3회`) && document.querySelector('#collect').textContent === '지금 수집', i, { timeout: 90_000 });
    }
    assert.equal(await page.isDisabled('#collect'), true);
    assert.match(await text(page, '#collect-note'), /오늘 횟수를 모두 썼습니다/);
    const calls = mock.stats.apiCalls;
    // 버튼을 거치지 않고 요청해도 받아 주지 않는다.
    await page.evaluate(() => window.kcb.act('collect'));
    await page.waitForFunction(() => /3회 모두/.test(document.querySelector('#notices').textContent));
    await sleep(800);
    assert.equal(mock.stats.apiCalls, calls, '4번째 수집은 관리자센터에 접속하지 않는다');
  } finally {
    await app.close();
    await mock.close();
  }
});

test('이상 접속 경고가 보이면 즉시 멈추고, 앱을 다시 켜도 사람이 풀 때까지 수집하지 않는다', { skip, timeout: 240_000 }, async () => {
  const now = new Date();
  const mock = await startMock({ now, chats: sampleChats(now), abnormalPage: true });
  let { app, page, userData } = await launch(mock);
  try {
    await addChannel(page, mock);
    await page.click('#collect');
    await page.waitForFunction(() => /수집이 멈춰 있습니다/.test(document.querySelector('#notices').textContent), null, { timeout: 60_000 });
    assert.match(await text(page, '#notices'), /이상 접속 경고/);
    assert.equal(mock.stats.apiCalls, 0);
    assert.equal(mock.stats.interactions, 0, '경고 화면의 버튼을 누르지 않는다');
    await idle(page);
    assert.equal(await page.isDisabled('#collect'), true);
    if (SHOTS) await page.screenshot({ path: path.join(SHOTS, 'abnormal-stopped.png') });
    await app.close();

    // 다시 켜도 멈춰 있다.
    mock.options.abnormalPage = false;
    ({ app, page } = await launch(mock, userData));
    await page.waitForFunction(() => /수집이 멈춰 있습니다/.test(document.querySelector('#notices').textContent));
    assert.equal(await page.isDisabled('#collect'), true);
    await page.evaluate(() => window.kcb.act('collect'));
    await sleep(800);
    assert.equal(mock.stats.apiCalls, 0);

    // 사람이 설정에서 직접 풀어야 다시 수집한다.
    await page.click('[data-nav="settings"]');
    await page.click('[data-act="resume"]');
    await page.click('#confirm [data-confirm-yes]');
    await page.waitForFunction(() => !/수집이 멈춰 있습니다/.test(document.querySelector('#notices').textContent));

    // 요청이 너무 많다는 응답(429)도 이상 접속으로 보고 멈춘다.
    mock.options.tooManyAfterApiCalls = 2;
    await page.click('#collect');
    await page.waitForFunction(() => /수집이 멈춰 있습니다/.test(document.querySelector('#notices').textContent), null, { timeout: 60_000 });
    assert.match(await text(page, '#notices'), /429/);
    await page.click('[data-nav="dashboard"]');
    await page.waitForSelector('#screen .empty');
  } finally {
    await app.close().catch(() => {});
    await mock.close();
  }
});
