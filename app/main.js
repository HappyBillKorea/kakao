// 데스크톱 앱의 메인 프로세스.
//
// 지키는 것
//   - 로그인과 관리자 추가인증은 앱 안의 관리자센터 화면에서 사람이 직접 한다. 이 코드는 계정 정보를
//     묻지도 저장하지도 않고, 로그인·인증 화면에서 아무것도 누르거나 입력하지 않는다.
//   - 로그인 상태는 앱 전용 브라우저 저장소(쿠키)에 남고, 그 값은 Chromium 이 운영체제 계정에 묶인
//     키로 암호화한다. 다음 실행 때 그 로그인 상태를 그대로 쓴다.
//   - 읽기 전용. 채팅방을 열지 않고 목록만 읽는다. 메시지를 보내거나 상담 상태를 바꾸지 않는다.
//     수집은 화면에 보이지 않는 창에서 하므로, 사람이 수집 도중에 채팅 줄을 실수로 누를 일도 없다.
//   - 수집은 하루 3회까지. 이상 접속 경고가 보이면 즉시 멈추고, 사람이 풀 때까지 다시 하지 않는다.
//   - 자료는 이 PC 안의 DB 파일에만 저장한다. 다른 서버로 보내는 코드가 없다.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, Menu, WebContentsView, ipcMain, safeStorage, session as electronSession, shell } from 'electron';
import { merge, resolveConfig } from '../src/config.js';
import { collect, probe } from '../src/collect.js';
import { classify, AbnormalAccess, NeedsHuman, ScreenError } from '../src/session.js';
import { openDb } from '../src/db.js';
import { analyzeMessage } from '../src/analysis.js';
import { ChatUrlError, isAllowedUrl, parseChatUrl } from '../src/chaturl.js';
import { createSession } from './driver.js';
import { renderScreen } from './views.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ALLOW_LOCAL = process.env.KCB_ALLOW_LOCAL === '1';
const VIEW_SIZE = { width: 1280, height: 900 };
const INTERVALS = [0, 24, 12, 8];
// 앱 화면에 쓰는 이름과 기준. 데이터 폴더의 config.json 으로 바꿀 수 있다.
const APP_DEFAULTS = {
  // 하루 3회까지만 수집하므로 "오래된 자료" 경고는 반나절이 지나야 띄운다.
  staleMinutes: 720,
  statuses: {
    all: { title: '총 문의' },
    unread: { title: '읽지 않은 상담' },
    unanswered: { title: '미응답' },
    answered: { title: '답변한 상담' },
    done: { title: '완료된 상담' },
  },
};

app.setName('KakaoChannelBoard');
if (process.env.KCB_USER_DATA) app.setPath('userData', path.resolve(process.env.KCB_USER_DATA));
// 창이 가려져 있어도 수집이 멈추지 않게 한다.
app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
// 브라우저 엔진이 스스로 하는 배경 통신(구성 요소 업데이트 확인 등)을 끈다. 앱은 관리자센터 말고는 접속하지 않는다.
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('disable-domain-reliability');
app.commandLine.appendSwitch('no-pings');

let win = null;
let loginView = null; // 로그인할 때만 창 안에 보이는 관리자센터 화면
let collector = null; // 수집할 때만 쓰는, 화면에 보이지 않는 창
let db = null;
let current = null; // 진행 중인 수집의 세션
let hostBounds = null;
let loginTimer = null;

const state = {
  collecting: false,
  progress: [],
  login: 'unknown', // 'ok' | 'needed' | 'unknown'
  loginKind: null,
  viewShown: false,
  pendingCollect: false,
  notice: null, // { tone: 'critical' | 'warning' | 'info', text }
  blockedHost: null,
};

const userData = () => app.getPath('userData');

function cfgFor(channel) {
  let extra = {};
  const file = path.join(userData(), 'config.json');
  try {
    // 화면 구조가 예상과 다를 때 필터 이름이나 선택자를 맞추는 파일. 없어도 된다.
    if (fs.existsSync(file)) extra = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (e) {
    state.notice = { tone: 'warning', text: `설정 파일(config.json)을 읽지 못해 기본값으로 진행합니다: ${e.message}` };
  }
  const test = process.env.KCB_TEST_CONFIG ? JSON.parse(process.env.KCB_TEST_CONFIG) : {};
  const user = merge(merge(APP_DEFAULTS, extra), test);
  return resolveConfig({ ...user, chatListUrl: channel ? channel.url : '', channelName: channel ? channel.name : '' }, userData());
}

const allowed = (url) => isAllowedUrl(url, { allowLocal: ALLOW_LOCAL });

/**
 * 관리자센터 화면이 쓰는 브라우저 저장소.
 * 로그인 상태(쿠키)는 운영체제가 암호화를 해 줄 수 있을 때만 디스크에 남긴다(Windows 에서는 사용자 계정에
 * 묶인 키로 암호화된다). 그럴 수 없는 환경이면 메모리에만 두고, 앱을 끄면 사라진다.
 * 페이지 캐시는 끈다. 채팅 목록 응답(고객 이름·메시지 미리보기)이 디스크에 남지 않게 하기 위해서다.
 */
let kakao = null;
/** 맞춤법 검사를 끈다. 켜 두면 브라우저 엔진이 사전 파일을 받으려고 구글 서버에 접속한다. */
function quietSpellcheck(ses) {
  try {
    ses.setSpellCheckerEnabled(false);
    ses.setSpellCheckerLanguages([]);
  } catch { /* 운영체제 맞춤법 검사를 쓰는 환경에서는 언어 목록을 바꿀 수 없다 */ }
}
function kakaoSession() {
  if (kakao) return kakao;
  const encrypted = safeStorage.isEncryptionAvailable();
  const ses = electronSession.fromPartition(encrypted ? 'persist:kakao' : 'kakao-memory', { cache: false });
  ses.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  ses.on('will-download', (event) => event.preventDefault());
  quietSpellcheck(ses);
  kakao = { ses, encrypted };
  return kakao;
}

/** 관리자센터 페이지가 스스로 남겼을 수 있는 캐시를 지운다. 로그인 상태(쿠키)는 남긴다. */
async function dropPageCaches() {
  try {
    const { ses } = kakaoSession();
    await ses.clearCache();
    await ses.clearStorageData({ storages: ['cachestorage', 'serviceworkers', 'shadercache'] });
  } catch {
    /* 지우지 못해도 수집 결과에는 영향이 없다 */
  }
}

function send(channel, payload) {
  if (win && !win.isDestroyed()) win.webContents.send(channel, payload);
}

function status() {
  const s = db.settings();
  const channel = db.activeChannel();
  const cfg = cfgFor(channel);
  const gate = db.canCollect(new Date(), cfg.timezone);
  const board = channel ? db.board(channel.id) : { latest: null, status: null };
  return {
    channel,
    channels: s.channels,
    intervalHours: s.intervalHours,
    collecting: state.collecting,
    progress: state.progress.slice(-6),
    login: state.login,
    loginKind: state.loginKind,
    viewShown: state.viewShown,
    quota: { used: gate.used, limit: gate.limit },
    paused: db.paused(),
    sessionEncrypted: app.isReady() ? kakaoSession().encrypted : null,
    lastCollectedAt: board.latest ? board.latest.collectedAt : null,
    notice: state.notice,
    blockedHost: state.blockedHost,
  };
}
const pushStatus = () => send('status', status());
const pushChanged = () => {
  pushStatus();
  send('changed');
};

// ---------------------------------------------------------------- 관리자센터 화면
const PAGE_PREFS = { sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, spellcheck: false };

/** 카카오 밖의 주소로는 이동하지 않는다(직접 이동이든 서버가 넘기는 이동이든). 새 창도 열지 않는다. */
function protect(wc) {
  const stayOnKakao = (event, url) => {
    if (allowed(url)) return;
    event.preventDefault();
    try {
      state.blockedHost = new URL(url).hostname;
    } catch {
      state.blockedHost = '알 수 없는 주소';
    }
    pushStatus();
  };
  wc.on('will-navigate', stayOnKakao);
  wc.on('will-redirect', stayOnKakao);
  wc.setWindowOpenHandler(({ url }) => {
    if (allowed(url)) wc.loadURL(url).catch(() => {});
    return { action: 'deny' };
  });
}

/**
 * 수집용 창. 화면에 나타나지 않지만 페이지는 보이는 창과 똑같이 그려진다(그래야 목록이 끝까지 불러와진다).
 * 쓸 때마다 새로 만들고, 끝나면 닫는다. 로그인 화면과 같은 로그인 상태를 쓴다.
 */
function openCollector() {
  closeCollector();
  collector = new BrowserWindow({ show: false, ...VIEW_SIZE, webPreferences: { ...PAGE_PREFS, offscreen: true, session: kakaoSession().ses } });
  collector.webContents.setFrameRate(30);
  protect(collector.webContents);
  return collector.webContents;
}

function closeCollector() {
  if (collector && !collector.isDestroyed()) collector.destroy();
  collector = null;
}

function placeLoginView() {
  if (loginView) loginView.setBounds(hostBounds || { x: 0, y: 0, width: 0, height: 0 });
}

function stopLoginWatch() {
  if (loginTimer) clearInterval(loginTimer);
  loginTimer = null;
}

function closeLogin() {
  stopLoginWatch();
  state.viewShown = false;
  if (loginView) {
    // 화면을 닫으면 관리자센터 페이지도 내린다. 로그인 상태(쿠키)는 남는다.
    const v = loginView;
    loginView = null;
    if (win && !win.isDestroyed()) win.contentView.removeChildView(v);
    v.webContents.close();
  }
  pushStatus();
}

/** 로그인 화면을 보여 주고, 사람이 끝내서 채팅 목록이 보일 때까지 지켜보기만 한다. */
async function openLogin() {
  const channel = db.activeChannel();
  if (!channel || state.collecting) return;
  const cfg = cfgFor(channel);
  closeLogin();
  loginView = new WebContentsView({ webPreferences: { ...PAGE_PREFS, session: kakaoSession().ses } });
  protect(loginView.webContents);
  win.contentView.addChildView(loginView);
  state.viewShown = true;
  state.blockedHost = null;
  placeLoginView();
  pushStatus();
  const shown = loginView;
  const s = createSession(shown.webContents, cfg, { audit: false });
  try {
    await s.page.goto(cfg.chatListUrl, { timeout: cfg.limits.pageTimeoutMs });
  } catch (e) {
    if (loginView !== shown) return;
    state.notice = { tone: 'warning', text: `관리자센터 주소를 열지 못했습니다: ${e.message}` };
    pushStatus();
  }
  if (loginView !== shown) return; // 여는 동안 사람이 닫았다
  stopLoginWatch();
  let otherSince = 0;
  let renavs = 0;
  let busy = false;
  loginTimer = setInterval(async () => {
    if (busy || loginView !== shown) return;
    busy = true;
    try {
      const c = await classify(s, cfg);
      if (c.state === 'abnormal') {
        // 경고는 사람이 직접 읽어야 하므로 화면은 그대로 두고 지켜보기만 멈춘다.
        db.pause('abnormal_access');
        state.notice = { tone: 'critical', text: '관리자센터가 이상 접속 경고를 표시했습니다. 수집을 멈췄습니다. 화면의 안내를 직접 확인해 주세요.' };
        state.pendingCollect = false;
        stopLoginWatch();
        pushStatus();
      } else if (c.state === 'chat_list') {
        state.login = 'ok';
        state.loginKind = null;
        closeLogin();
        if (state.pendingCollect) {
          state.pendingCollect = false;
          startCollect({ manual: true });
        }
      } else if (c.state === 'login' || c.state === 'extra_auth') {
        otherSince = 0;
        if (state.login !== 'needed' || state.loginKind !== c.state) {
          state.login = 'needed';
          state.loginKind = c.state;
          pushStatus();
        }
      } else {
        // 로그인 뒤 다른 화면으로 넘어갔으면 채팅 목록 주소를 다시 연다(몇 번만).
        if (!otherSince) otherSince = Date.now();
        if (Date.now() - otherSince > cfg.limits.unknownGraceMs && renavs < 3) {
          renavs++;
          otherSince = 0;
          await s.page.goto(cfg.chatListUrl, { timeout: cfg.limits.pageTimeoutMs }).catch(() => {});
        }
      }
    } catch {
      /* 화면이 넘어가는 중 */
    } finally {
      busy = false;
    }
  }, 400);
}

// ---------------------------------------------------------------------- 수집
const NEED_TEXT = {
  login: '카카오 로그인이 필요합니다. 로그인 화면에서 직접 로그인해 주세요.',
  extra_auth: '관리자 추가인증이 필요합니다. 로그인 화면에서 직접 인증해 주세요.',
};
/** 명령줄 도구용 안내 문구를 앱 화면에 맞게 바꾼다. */
function appWording(message) {
  return String(message || '')
    .replace(/`npm run probe`\s*로 화면 구조를 (확인해|저장한 뒤)\s*/g, '설정의 "화면 구조 저장"으로 구조를 저장하고 ')
    .replace(/config\.json 의 chatListUrl|chatListUrl 의 채널 주소/g, '설정의 채팅 목록 주소')
    .slice(0, 500);
}

async function startCollect({ manual }) {
  const channel = db.activeChannel();
  if (!channel || state.collecting || state.viewShown) return;
  const cfg = cfgFor(channel);
  const now = new Date();
  const gate = db.canCollect(now, cfg.timezone);
  if (!gate.ok) {
    if (manual) {
      state.notice =
        gate.reason === 'limit'
          ? { tone: 'warning', text: `오늘은 수집을 ${gate.limit}회 모두 했습니다. 내일 다시 할 수 있습니다.` }
          : { tone: 'critical', text: '이상 접속 경고 뒤로 수집이 멈춰 있습니다. 설정에서 직접 풀어야 다시 수집합니다.' };
      pushStatus();
    }
    return;
  }
  state.collecting = true;
  state.progress = ['관리자센터를 여는 중입니다.'];
  state.notice = null;
  pushStatus();
  const attempt = db.beginAttempt(channel.id, now, cfg.timezone);
  let reading = false;
  try {
    const raw = await collect(cfg, {
      headless: true,
      interactive: false,
      rows: true,
      log: (line) => {
        state.progress.push(line.trim());
        pushStatus();
      },
      open: async () => {
        current = createSession(openCollector(), cfg);
        // 채팅 목록까지 들어가 읽기 시작했는지 기록한다(하루 횟수를 세는 기준).
        let collecting = false;
        Object.defineProperty(current, 'collecting', {
          get: () => collecting,
          set: (v) => {
            collecting = v;
            if (v) reading = true;
          },
        });
        return current;
      },
    });
    db.saveRun(channel.id, raw, { analyze: analyzeMessage, tz: cfg.timezone, overdueHours: cfg.overdueHours });
    raw.rows = null; // 줄 내용(이름·미리보기)은 여기서 버린다.
    db.finishAttempt(attempt, { ok: true });
    state.login = 'ok';
    state.loginKind = null;
  } catch (e) {
    if (e instanceof AbnormalAccess) {
      db.pause('abnormal_access');
      db.finishAttempt(attempt, { ok: false, reason: 'abnormal_access', message: e.message });
      state.notice = { tone: 'critical', text: e.message };
    } else if (e instanceof NeedsHuman) {
      // 목록을 읽기 전에 멈춘 시도는 하루 횟수에서 뺀다.
      db.finishAttempt(attempt, { ok: false, reason: e.kind, message: NEED_TEXT[e.kind], counted: reading });
      state.login = 'needed';
      state.loginKind = e.kind;
      state.notice = { tone: 'warning', text: NEED_TEXT[e.kind] };
      state.pendingCollect = manual;
    } else if (e instanceof ScreenError) {
      db.finishAttempt(attempt, { ok: false, reason: e.code, message: appWording(e.message) });
      state.notice = { tone: e.code === 'cancelled' ? 'info' : 'critical', text: appWording(e.message) };
    } else {
      db.finishAttempt(attempt, { ok: false, reason: 'error', message: '예상하지 못한 오류로 수집하지 못했습니다.' });
      state.notice = { tone: 'critical', text: `예상하지 못한 오류로 수집하지 못했습니다: ${String(e && e.message).slice(0, 200)}` };
    }
  } finally {
    closeCollector();
    await dropPageCaches();
    state.collecting = false;
    current = null;
    pushChanged();
  }
  if (state.pendingCollect) openLogin();
}

async function checkLogin() {
  const channel = db.activeChannel();
  if (!channel || state.collecting || state.viewShown || db.paused()) return;
  const cfg = cfgFor(channel);
  const s = createSession(openCollector(), cfg, { audit: false });
  state.progress = ['로그인 상태를 확인하는 중입니다.'];
  state.collecting = true;
  pushStatus();
  try {
    await s.page.goto(cfg.chatListUrl, { timeout: cfg.limits.pageTimeoutMs });
    const deadline = Date.now() + Math.max(8000, cfg.limits.unknownGraceMs);
    let seen = null;
    let since = 0;
    for (;;) {
      const c = await classify(s, cfg);
      if (c.state === 'abnormal') {
        db.pause('abnormal_access');
        state.notice = { tone: 'critical', text: '관리자센터가 이상 접속 경고를 표시했습니다. 수집을 멈췄습니다.' };
        break;
      }
      if (c.state === 'chat_list') {
        state.login = 'ok';
        state.loginKind = null;
        break;
      }
      if (c.state === 'login' || c.state === 'extra_auth') {
        if (seen !== c.state) [seen, since] = [c.state, Date.now()];
        if (Date.now() - since >= cfg.limits.humanConfirmMs) {
          state.login = 'needed';
          state.loginKind = c.state;
          break;
        }
      } else {
        seen = null;
      }
      if (Date.now() > deadline) {
        state.login = 'unknown';
        state.notice = { tone: 'warning', text: '채팅 목록 화면을 알아보지 못했습니다. 설정의 채팅 목록 주소가 맞는지 확인해 주세요.' };
        break;
      }
      await s.page.waitForTimeout(300);
    }
  } catch (e) {
    state.notice = { tone: 'warning', text: `관리자센터 주소를 열지 못했습니다: ${e.message}` };
  } finally {
    closeCollector();
    state.collecting = false;
    pushChanged();
  }
}

async function saveProbe() {
  const channel = db.activeChannel();
  if (!channel || state.collecting || state.viewShown || db.paused()) return;
  const cfg = cfgFor(channel);
  state.collecting = true;
  state.progress = ['화면 구조를 읽는 중입니다.'];
  pushStatus();
  try {
    const text = await probe(cfg, { headless: true, interactive: false, log: () => {}, open: async () => createSession(openCollector(), cfg, { audit: false }) });
    const file = path.join(userData(), 'probe.txt');
    fs.writeFileSync(file, text);
    state.notice = { tone: 'info', text: `화면 구조를 저장했습니다: ${file} · 고객 이름과 대화 내용은 가려져 있습니다. 보내기 전에 한 번 훑어봐 주세요.` };
    shell.showItemInFolder(file);
  } catch (e) {
    state.notice = { tone: 'warning', text: e instanceof NeedsHuman ? NEED_TEXT[e.kind] : `화면 구조를 저장하지 못했습니다: ${appWording(e.message)}` };
  } finally {
    closeCollector();
    state.collecting = false;
    pushStatus();
  }
}

/** 정해 둔 주기가 지났으면 수집한다. 앱이 켜져 있는 동안에만 돈다. */
function schedulerTick() {
  const s = db.settings();
  if (!s.intervalHours || state.collecting || state.viewShown || state.login === 'needed') return;
  const last = db.lastAttemptAt();
  if (last && Date.now() - Date.parse(last) < s.intervalHours * 3_600_000) return;
  startCollect({ manual: false });
}

// ---------------------------------------------------------------------- 설정
function saveChannel({ id, name, url }) {
  const parsed = parseChatUrl(url, { allowLocal: ALLOW_LOCAL });
  const s = db.settings();
  const clean = { id: id && s.channels.some((c) => c.id === id) ? id : crypto.randomBytes(6).toString('hex'), name: String(name || '').trim().slice(0, 40), url: parsed.href };
  const channels = s.channels.some((c) => c.id === clean.id) ? s.channels.map((c) => (c.id === clean.id ? clean : c)) : [...s.channels, clean];
  db.saveSettings({ ...s, channels, activeId: clean.id });
  state.login = 'unknown';
  state.notice = parsed.looksLikeChatList
    ? { tone: 'info', text: '채널을 저장했습니다. "지금 수집"을 누르면 수집을 시작합니다.' }
    : { tone: 'warning', text: '채널을 저장했습니다. 다만 주소에 chat 이라는 글자가 없습니다. 1:1 채팅 목록을 연 상태에서 복사한 주소가 맞는지 확인해 주세요.' };
}

const ACTIONS = {
  collect: () => void startCollect({ manual: true }),
  cancel: () => current && current.cancel(),
  'login-open': () => void openLogin(),
  'login-close': () => {
    state.pendingCollect = false;
    closeLogin();
  },
  'login-check': () => void checkLogin(),
  'login-clear': async () => {
    if (state.collecting) return;
    closeLogin();
    await kakaoSession().ses.clearStorageData();
    state.login = 'unknown';
    state.loginKind = null;
    state.notice = { tone: 'info', text: '이 PC에 저장된 로그인 상태를 지웠습니다.' };
  },
  resume: () => {
    db.resume();
    state.notice = null;
  },
  'notice-dismiss': () => {
    state.notice = null;
    state.blockedHost = null;
  },
  'channel-save': (p) => saveChannel(p || {}),
  'channel-select': (p) => {
    const s = db.settings();
    if (s.channels.some((c) => c.id === p)) db.saveSettings({ ...s, activeId: p });
    state.login = 'unknown';
  },
  'channel-remove': (p) => {
    const s = db.settings();
    if (!s.channels.some((c) => c.id === p) || state.collecting) return;
    db.clearChannel(p);
    db.saveSettings({ ...s, channels: s.channels.filter((c) => c.id !== p), activeId: s.activeId === p ? null : s.activeId });
  },
  interval: (p) => {
    const hours = Number(p);
    if (INTERVALS.includes(hours)) db.saveSettings({ ...db.settings(), intervalHours: hours });
  },
  'data-clear': () => {
    const channel = db.activeChannel();
    if (channel && !state.collecting) db.clearChannel(channel.id);
  },
  probe: () => void saveProbe(),
  'open-data-folder': () => void shell.openPath(userData()),
  'host-bounds': (p) => {
    if (!p || ![p.x, p.y, p.width, p.height].every(Number.isFinite)) return;
    hostBounds = { x: Math.round(p.x), y: Math.round(p.y), width: Math.max(0, Math.round(p.width)), height: Math.max(0, Math.round(p.height)) };
    placeLoginView();
  },
};

function registerIpc() {
  // 앱 화면(창)에서 온 요청만 받는다. 관리자센터 화면에는 이 통로가 열려 있지 않다.
  const fromApp = (event) => win && event.sender === win.webContents;
  ipcMain.handle('status', (event) => (fromApp(event) ? status() : null));
  ipcMain.handle('view', (event, arg) => {
    if (!fromApp(event)) return null;
    const channel = db.activeChannel();
    return renderScreen(arg || {}, { db, channel, cfg: cfgFor(channel), status: status(), dataDir: userData(), now: new Date() });
  });
  ipcMain.handle('act', async (event, name, payload) => {
    if (!fromApp(event) || !Object.hasOwn(ACTIONS, name)) return { ok: false, error: '알 수 없는 요청입니다.' };
    try {
      const result = await ACTIONS[name](payload);
      if (name !== 'host-bounds') pushChanged();
      return { ok: true, ...(result || {}) };
    } catch (e) {
      return { ok: false, error: e instanceof ChatUrlError ? e.message : `처리하지 못했습니다: ${String(e.message).slice(0, 200)}` };
    }
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 980,
    minHeight: 640,
    title: '카카오 채널 고객응대 현황',
    backgroundColor: '#f9f9f9',
    icon: path.join(HERE, 'icon.png'),
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  Menu.setApplicationMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event) => event.preventDefault());
  win.on('closed', () => {
    // 창을 닫으면 앱을 끝낸다. 보이지 않는 수집용 창이 남아 있으면 같이 닫는다.
    win = null;
    loginView = null;
    stopLoginWatch();
    if (current) current.cancel();
    closeCollector();
    app.quit();
  });
  win.loadFile(path.join(HERE, 'renderer', 'index.html'));
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!win) return;
    if (win.isMinimized()) win.restore();
    win.focus();
  });
  app.on('web-contents-created', (_event, contents) => contents.on('will-attach-webview', (event) => event.preventDefault()));
  app.whenReady().then(() => {
    fs.mkdirSync(userData(), { recursive: true });
    db = openDb(path.join(userData(), 'board.db'));
    registerIpc();
    quietSpellcheck(electronSession.defaultSession);
    createWindow();
    setInterval(schedulerTick, 60_000);
  });
  app.on('window-all-closed', () => app.quit());
  app.on('will-quit', () => {
    if (db) db.close();
    db = null;
  });
}
