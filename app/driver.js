// 앱 안의 관리자센터 화면(webContents)을 수집 코드(src/collect.js)가 쓰는 "세션" 모양으로 감싼다.
//
// 수집 코드는 Playwright 의 page/frame 을 쓰도록 만들어져 있어서, 여기서 같은 이름의 메서드를
// Electron 의 webContents 로 구현한다. 누르는 것은 수집 코드가 표시한 필터·다음 버튼뿐이고,
// 로그인·인증 화면에는 아무것도 누르거나 입력하지 않는다(그 화면에서는 이 메서드들이 불리지 않는다).

import { AbnormalAccess, ScreenError, maskPath } from '../src/session.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const READS = ['GET', 'HEAD', 'OPTIONS'];

// 아래 세 함수는 글자로 바뀌어 페이지 안에서 실행된다. 바깥 변수를 쓰면 안 된다.
function clickInPage(selector) {
  const el = document.querySelector(selector);
  if (!el) return false;
  el.scrollIntoView({ block: 'center', inline: 'center' });
  const r = el.getBoundingClientRect();
  const base = { bubbles: true, cancelable: true, composed: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
  const pointer = { pointerId: 1, pointerType: 'mouse', isPrimary: true };
  el.dispatchEvent(new PointerEvent('pointerdown', { ...base, ...pointer, buttons: 1 }));
  el.dispatchEvent(new MouseEvent('mousedown', { ...base, buttons: 1 }));
  el.dispatchEvent(new PointerEvent('pointerup', { ...base, ...pointer }));
  el.dispatchEvent(new MouseEvent('mouseup', base));
  el.click();
  return true;
}
function selectInPage(args) {
  const el = document.querySelector(args[0]);
  if (!el) return false;
  const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set;
  setter.call(el, args[1]);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
}
function keyInPage(key) {
  const target = document.activeElement || document.body;
  for (const type of ['keydown', 'keyup']) target.dispatchEvent(new KeyboardEvent(type, { key, code: key, bubbles: true, cancelable: true }));
  return true;
}

const call = (fn, arg) => `(${fn.toString()})(${JSON.stringify(arg === undefined ? null : arg)})`;

/**
 * @param {import('electron').WebContents} wc 관리자센터를 띄운 화면(수집용 창 또는 로그인 화면)
 * @param {object} cfg
 * @param {{audit?: boolean}} [options] audit: 수집 중 요청을 기록하고(읽기 전용 확인용) 429 응답을 감시한다.
 */
export function createSession(wc, cfg, { audit = true } = {}) {
  const state = { tripped: null, cancelled: false };
  const guard = () => {
    if (state.cancelled) throw new ScreenError('cancelled', '수집을 취소했습니다. 이번 집계는 저장하지 않았습니다.');
    if (state.tripped) throw new AbnormalAccess(state.tripped);
  };

  const wrappers = new WeakMap();
  const wrap = (f) => {
    let w = wrappers.get(f);
    if (!w) {
      const evaluate = async (fn, arg) => {
        guard();
        return f.executeJavaScript(call(fn, arg), true);
      };
      const until = async (fn, arg, timeout) => {
        const deadline = Date.now() + timeout;
        for (;;) {
          if (await evaluate(fn, arg)) return;
          if (Date.now() > deadline) throw new Error('누를 요소를 화면에서 찾지 못했습니다.');
          await sleep(150);
        }
      };
      const target = (selector) => ({
        click: ({ timeout = 5000 } = {}) => until(clickInPage, selector, timeout),
        selectOption: (value) => until(selectInPage, [selector, value], 5000),
      });
      w = { evaluate, locator: (selector) => ({ first: () => target(selector) }) };
      wrappers.set(f, w);
    }
    return w;
  };

  const page = {
    url: () => wc.getURL(),
    mainFrame: () => wrap(wc.mainFrame),
    frames: () => wc.mainFrame.framesInSubtree.map(wrap),
    waitForTimeout: sleep,
    keyboard: { press: (key) => wrap(wc.mainFrame).evaluate(keyInPage, key) },
    goto(url, { timeout = 45000 } = {}) {
      guard();
      return new Promise((resolve, reject) => {
        const done = (err) => {
          clearTimeout(timer);
          wc.off('dom-ready', onReady);
          wc.off('did-fail-load', onFail);
          if (err) reject(err);
          else resolve();
        };
        const timer = setTimeout(() => done(new Error(`${Math.round(timeout / 1000)}초 안에 열리지 않았습니다.`)), timeout);
        const onReady = () => done();
        // -3(ERR_ABORTED)은 로그인 화면으로 넘어가는 중에 흔히 나온다. 넘어간 화면이 열리면 된다.
        const onFail = (_e, code, description, _url, isMainFrame) => {
          if (isMainFrame && code !== -3) done(new Error(description || `오류 ${code}`));
        };
        wc.on('dom-ready', onReady);
        wc.on('did-fail-load', onFail);
        wc.loadURL(url).catch(() => {});
      });
    },
  };

  const session = {
    page,
    collecting: false,
    lastRequestAt: 0,
    nonGet: new Map(),
    blocked: new Map(),
    cancel() {
      state.cancelled = true;
    },
    async close() {
      if (!audit || wc.isDestroyed()) return;
      wc.session.webRequest.onBeforeRequest(null);
      wc.session.webRequest.onCompleted(null);
    },
  };

  if (audit) {
    const patterns = cfg.readOnly.blockUrlPatterns.map((p) => new RegExp(p));
    const note = (map, details) => {
      try {
        const u = new URL(details.url);
        const k = `${details.method} ${u.host}${maskPath(u.pathname)}`;
        map.set(k, (map.get(k) || 0) + 1);
      } catch {
        /* 주소를 해석할 수 없는 요청은 기록하지 않는다 */
      }
    };
    wc.session.webRequest.onBeforeRequest((details, callback) => {
      if (details.webContentsId !== wc.id) return callback({});
      session.lastRequestAt = Date.now();
      const write = !READS.includes(details.method);
      if (session.collecting && write) {
        if (patterns.some((re) => re.test(details.url))) {
          note(session.blocked, details);
          return callback({ cancel: true });
        }
        note(session.nonGet, details);
      }
      return callback({});
    });
    wc.session.webRequest.onCompleted((details) => {
      if (details.webContentsId === wc.id && details.statusCode === 429) {
        state.tripped = '관리자센터가 요청이 너무 많다고 응답해(429) 수집을 즉시 중단했습니다. 이번 집계는 저장하지 않았습니다.';
      }
    });
  }
  return session;
}
