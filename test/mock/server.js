// 테스트용 모의 관리자센터. 실제 카카오 화면이 아니며, 구조도 실제와 다를 수 있다.
// 수집 로직(필터 고르기, 끝까지 읽기, 로그인·추가인증 대기)을 확인하는 데만 쓴다.
//
// 로그인과 추가인증은 서버 쪽 깃발로 흉내 낸다. "사람"은 human.login(), human.extraAuth() 로
// 창 밖에서 인증을 끝내고, 화면은 그것을 알아채고 스스로 넘어간다. 그래서 수집 도구가
// 로그인·인증 화면에서 무언가를 누르거나 입력하면 interactions 숫자로 드러난다.

import http from 'node:http';

export const STATUS_LABELS = {
  all: '전체',
  unread: '읽지 않은 상담',
  unanswered: '답변하지 않은 상담',
  answered: '답변한 상담',
  done: '완료된 상담',
};

export const MOCK_COOKIE = 'MOCKSESSIONSECRET0123456789';

const KST = 9 * 3_600_000;
const kstParts = (d) => {
  const t = new Date(d.getTime() + KST);
  return { y: t.getUTCFullYear(), m: t.getUTCMonth() + 1, d: t.getUTCDate(), h: t.getUTCHours(), mi: t.getUTCMinutes() };
};
const kstDay = (d) => Math.floor((d.getTime() + KST) / 86_400_000);

/** 채팅 목록이 흔히 쓰는 표기: 오늘은 시각, 어제는 "어제", 그 전은 날짜. */
export function listTimeText(at, now) {
  const a = kstParts(at);
  const diff = kstDay(now) - kstDay(at);
  if (diff === 0) return `${a.h < 12 ? '오전' : '오후'} ${a.h % 12 || 12}:${String(a.mi).padStart(2, '0')}`;
  if (diff === 1) return '어제';
  if (a.y === kstParts(now).y) return `${a.m}월 ${a.d}일`;
  return `${a.y}. ${a.m}. ${a.d}.`;
}

/** 기준 시각에서 거꾸로 흩어 놓은 상담 57건. 숫자는 테스트가 기대값으로 쓴다. */
export function defaultChats(now) {
  const chats = [];
  let id = 1000;
  const add = (status, minutesAgo, unread = false, preview) => {
    id += 7;
    chats.push({
      id,
      status,
      unread,
      at: new Date(now.getTime() - minutesAgo * 60_000),
      name: `고객이름-${id}`,
      preview: preview || `비밀메시지-${id} 문의드립니다`,
    });
  };
  // 미응답 23건 (그중 읽지 않음 9건). now 는 15:00 KST 로 가정한다.
  const unanswered = [20, 115, 348, 610, 905, 1000, 1300, 1500, 1700, 1900, 2100, 2500, 2900, 3300, 3700, 4400, 5800, 7300, 8800, 10300, 14500, 30000, 520000];
  unanswered.forEach((m, i) => add('unanswered', m, i % 5 === 0 || i === 1 || i === 2 || i === 7 || i === 11));
  // 함정: 고객 메시지가 인증 문구이거나 시각처럼 보이는 경우.
  chats[3].preview = '인증번호가 안 와요';
  chats[4].preview = '오후 3:00';
  chats[5].preview = '어제';
  for (let i = 0; i < 26; i++) add('answered', 45 + i * 333);
  for (let i = 0; i < 8; i++) add('done', 600 + i * 2222);
  chats.sort((a, b) => b.at - a.at);
  return chats;
}

/**
 * 화면 캡처와 문의 분석 확인에 쓰는 그럴듯한 상담 목록.
 * 이름·전화번호·이메일·주소는 모두 지어낸 값이다. 이 값들이 저장되지 않는지 테스트가 확인한다.
 */
export const SAMPLE_SECRETS = ['김민지', '박서준', '이도윤', '최유나', '정하준', '010-2345-6789', '01098765432', 'minji.kim@example.com', 'yuna@example.co.kr', '900101-2345678', '테헤란로', '110-234-567890'];
export function sampleChats(now) {
  const names = ['김민지', '박서준', '이도윤', '최유나', '정하준', '강지우', '조서연', '윤예준', '장하은', '임시우', '한지민', '오주원'];
  const chats = [];
  let id = 5000;
  const add = (status, minutesAgo, preview, unread = false) => {
    id += 13;
    chats.push({ id, status, unread, at: new Date(now.getTime() - minutesAgo * 60_000), name: names[chats.length % names.length], preview });
  };
  const unanswered = [
    [12, '수강료가 얼마인가요?', true],
    [34, '급합니다 오늘 안에 답변 부탁드려요 010-2345-6789', true],
    [57, '다음 주 토요일 수업은 몇 시에 시작해요?', true],
    [95, '신청은 어디서 하나요?', false],
    [130, '환불 받고 싶은데 어떻게 하나요', true],
    [185, '3개월 등록하면 할인되나요?', false],
    [240, '예약 취소 가능한가요? 예약자 이름은 박서준 입니다', false],
    [320, '카드 결제 되나요? 현금영수증은 minji.kim@example.com 으로 보내주세요', false],
    [410, '답변이 너무 늦네요. 정말 불쾌합니다', true],
    [640, '개강일이 언제인가요', false],
    [870, '주차 되나요? 위치 알려주세요', false],
    [1180, '필요한 서류가 있나요', false],
    [1500, '왜 답이 없나요? 며칠째 기다리고 있어요 01098765432', true],
    [1750, '가격표 좀 보내주세요 yuna@example.co.kr', false],
    [2300, '환불 계좌는 국민 110-234-567890 최유나 입니다', false],
    [2950, '예약 날짜 변경하고 싶어요', false],
    [3600, '교재는 서울시 강남구 테헤란로 123 4층으로 보내주세요', false],
    [4700, '주민번호 900101-2345678 로 등록 확인 부탁드립니다', false],
    [6100, '안녕하세요 문의드립니다', false],
    [9000, '결제가 안 돼요', false],
  ];
  for (const [m, preview, unread] of unanswered) add('unanswered', m, preview, unread);
  for (let i = 0; i < 24; i++) add('answered', 25 + i * 290, '네 감사합니다');
  for (let i = 0; i < 9; i++) add('done', 500 + i * 1900, '확인했습니다');
  chats.sort((a, b) => b.at - a.at);
  return chats;
}

export function expectedCounts(chats) {
  return {
    all: chats.length,
    unread: chats.filter((c) => c.unread).length,
    unanswered: chats.filter((c) => c.status === 'unanswered').length,
    answered: chats.filter((c) => c.status === 'answered').length,
    done: chats.filter((c) => c.status === 'done').length,
  };
}

const matches = (chat, status) => status === 'all' || (status === 'unread' ? chat.unread : chat.status === status);

const html = (title, body) => `<!doctype html><html lang="ko"><head><meta charset="utf-8"><title>${title}</title>
<style>
body{font:14px sans-serif;margin:16px}
#wrap{height:420px;overflow-y:auto;border:1px solid #ccc}
ul{margin:0;padding:0} li{list-style:none}
#list li{height:56px;border-bottom:1px solid #eee}
#list .link_chat{display:block;height:100%;color:inherit;text-decoration:none}
[hidden]{display:none!important}
.dialog{position:fixed;inset:20% 30%;background:#fff;border:2px solid #333;padding:20px}
button[aria-selected="true"]{font-weight:700}
</style></head><body>${body}</body></html>`;

const REPORT = `
  for (const type of ['click', 'keydown', 'input']) {
    document.addEventListener(type, () => fetch('/api/interaction', { method: 'POST' }), true);
  }`;

const loginPage = () =>
  html(
    '카카오계정',
    `<h1>카카오계정 로그인</h1>
<input id="id" placeholder="아이디"><input id="pw" type="password" placeholder="비밀번호"><button id="btn">로그인</button>
<script>${REPORT}
  const next = new URLSearchParams(location.search).get('continue') || '/';
  setInterval(async () => { const s = await (await fetch('/api/session')).json(); if (s.session) location.href = next; }, 200);
</script>`,
  );

const interstitialPage = () =>
  html(
    '관리자 추가인증',
    `<nav><a href="/_mock/settings"><span>내 계정 정보</span></a></nav>
<main><h2>관리자 추가인증</h2><p>개인정보 보호를 위해 1:1 채팅 메뉴에 접근하려면 추가인증이 필요합니다.</p>
<button>카카오톡으로 인증</button><button>SMS로 인증</button><input placeholder="인증번호 6자리"></main>
<script>${REPORT}
  setInterval(async () => { const s = await (await fetch('/api/session')).json(); if (s.extra) location.reload(); }, 200);
</script>`,
  );

const chatPage = (o) =>
  html(
    '모의 관리자센터',
    `<nav><a href="/_mock/settings"><span>관리자 추가인증 설정</span></a></nav>
<h1>1:1 채팅</h1>
<div id="filters"></div>
<div id="wrap"><ul id="list"></ul><p id="empty" hidden>조건에 맞는 채팅이 없어요</p></div>
<div id="pager"></div>
<script>
const O = ${JSON.stringify(o)};
const LABELS = ${JSON.stringify(STATUS_LABELS)};
const $ = (id) => document.getElementById(id);
const ids = new WeakMap();
let current = ['all'], page = 0, hasMore = false, loading = false, gen = 0, counts = null;

async function api(path) {
  const r = await fetch(path);
  if (r.status === 401) { location.href = '/login?continue=' + encodeURIComponent(location.pathname); throw new Error('login'); }
  if (r.status === 403) { showAuthDialog(); throw new Error('extra_auth'); }
  return r.json();
}
function row(c) {
  const li = document.createElement('li');
  li.className = 'item_chat' + (c.unread ? ' on_unread' : '');
  if (O.rowIds) li.dataset.cid = c.id;
  const time = O.timeAttr ? '<time class="t" datetime="' + c.datetime + '">' + c.timeText + '</time>' : '<span class="t">' + c.timeText + '</span>';
  const inner = '<strong class="tit_name">' + c.name + '</strong><p class="txt_msg">' + c.preview + '</p>' + time + (c.unread ? '<span class="num_unread">2</span>' : '');
  li.innerHTML = O.rowIds ? '<a class="link_chat" href="/_mock/chats/' + c.id + '">' + inner + '</a>' : '<div class="link_chat">' + inner + '</div>';
  ids.set(li, c.id);
  return li;
}
async function load(reset) {
  if (reset) { gen++; page = 0; }
  const my = gen;
  loading = true;
  try {
    const d = await api('/api/chats?statuses=' + current.join(',') + '&page=' + page);
    if (my !== gen) return;
    if (reset || O.paging === 'next') $('list').replaceChildren();
    for (const c of d.items) $('list').append(row(c));
    hasMore = d.hasMore; counts = d.counts;
    $('empty').hidden = d.total !== 0;
    renderFilters(); renderPager(d);
  } finally { loading = false; }
}
function choose(keys) {
  current = keys.length ? keys : ['all'];
  fetch('/api/telemetry', { method: 'POST' });
  load(true).catch(() => {});
}
function renderFilters() {
  const box = $('filters');
  const label = (k) => LABELS[k] + (O.showCounts && counts ? ' <em class="cnt">' + counts[k] + '</em>' : '');
  if (O.filterUi === 'tabs') {
    box.innerHTML = Object.keys(LABELS).map((k) => '<button role="tab" data-k="' + k + '" aria-selected="' + (current[0] === k) + '">' + label(k) + '</button>').join('');
    box.querySelectorAll('button').forEach((b) => (b.onclick = () => choose([b.dataset.k])));
  } else if (O.filterUi === 'dropdown') {
    if (!box.firstChild) {
      box.innerHTML = '<span class="lbl">상담 진행 상태</span> <button id="dd" aria-haspopup="listbox"></button><ul id="menu" role="listbox" hidden></ul>';
      $('dd').onclick = () => ($('menu').hidden = !$('menu').hidden);
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('menu').hidden = true; });
    }
    $('dd').textContent = LABELS[current[0]];
    $('menu').innerHTML = Object.keys(LABELS).map((k) => '<li role="option" data-k="' + k + '" aria-selected="' + (current[0] === k) + '">' + LABELS[k] + '</li>').join('');
    $('menu').querySelectorAll('li').forEach((li) => (li.onclick = () => { $('menu').hidden = true; choose([li.dataset.k]); }));
  } else if (!box.firstChild) {
    // 여러 개를 함께 켤 수 있는 체크박스. 아무것도 안 켜면 전체.
    box.innerHTML = Object.keys(LABELS).filter((k) => k !== 'all').map((k) => '<label><input type="checkbox" data-k="' + k + '"> ' + LABELS[k] + '</label>').join(' ');
    box.querySelectorAll('input').forEach((i) => (i.onchange = () => choose([...box.querySelectorAll('input:checked')].map((x) => x.dataset.k))));
  }
}
function renderPager(d) {
  const p = $('pager');
  if (O.paging === 'next') {
    p.innerHTML = '<button id="prev">이전</button> <span>' + (page + 1) + ' / ' + Math.max(1, d.pages) + '</span> <button id="next">다음</button>';
    $('prev').disabled = page === 0; $('next').disabled = !hasMore;
    $('prev').onclick = () => { page--; load(false); };
    $('next').onclick = () => { page++; load(false); };
  } else if (O.paging === 'more') {
    p.innerHTML = hasMore ? '<button id="more">더보기</button>' : '';
    if (hasMore) $('more').onclick = () => { page++; load(false); };
  }
}
if (O.paging === 'scroll') {
  $('wrap').addEventListener('scroll', () => {
    const w = $('wrap');
    if (!loading && hasMore && w.scrollTop + w.clientHeight >= w.scrollHeight - 40) { page++; load(false).catch(() => {}); }
  });
}
// 줄을 누르면 채팅이 열리며 읽음 처리된다(쓰기 요청). 수집 도구는 줄을 누르면 안 된다.
$('list').addEventListener('click', (e) => {
  const li = e.target.closest('li');
  if (!li) return;
  e.preventDefault();
  fetch('/api/chats/' + ids.get(li) + '/read', { method: 'POST' });
});
function showAuthDialog() {
  if ($('authdlg')) return;
  const d = document.createElement('div');
  d.id = 'authdlg'; d.className = 'dialog'; d.setAttribute('role', 'dialog'); d.setAttribute('aria-modal', 'true');
  d.innerHTML = '<h2>관리자 추가인증</h2><p>개인정보 보호를 위해 추가인증이 필요합니다.</p><button>카카오톡으로 인증</button><button>SMS로 인증</button><input placeholder="인증번호 6자리">';
  for (const type of ['click', 'keydown', 'input']) d.addEventListener(type, () => fetch('/api/interaction', { method: 'POST' }), true);
  document.body.append(d);
  const t = setInterval(async () => {
    const s = await (await fetch('/api/session')).json();
    if (s.extra) { clearInterval(t); d.remove(); load(true).catch(() => {}); }
  }, 200);
}
load(true).catch(() => {});
</script>`,
  );

/**
 * @param {object} [options]
 * @param {Date} [options.now]            목록의 시각 표기 기준
 * @param {'tabs'|'dropdown'|'checkbox'} [options.filterUi]
 * @param {'scroll'|'next'|'more'} [options.paging]
 * @param {boolean} [options.showCounts]  필터 옆에 건수를 보여 줄지
 * @param {boolean} [options.rowIds]      줄에 링크와 식별자가 있는지
 * @param {boolean} [options.timeAttr]    <time datetime> 을 쓰는지
 * @param {boolean} [options.loggedIn]    처음부터 로그인돼 있는지
 * @param {boolean} [options.extraAuthed] 처음부터 추가인증이 돼 있는지
 * @param {number} [options.expireAfterApiCalls]     목록 요청이 이만큼 지나면 로그인이 풀린다(한 번)
 * @param {number} [options.extraAuthAfterApiCalls]  목록 요청이 이만큼 지나면 추가인증을 다시 요구한다(한 번)
 * @param {boolean} [options.brokenFilters]          필터를 무시하고 항상 전체를 돌려준다
 * @param {boolean} [options.blankChatPage]          채팅 목록 자리에 알 수 없는 화면을 보여 준다
 * @param {boolean} [options.abnormalPage]           채팅 목록 자리에 이상 접속 경고를 보여 준다
 * @param {number} [options.tooManyAfterApiCalls]    목록 요청이 이만큼 지나면 429 로 답한다
 * 돌려주는 객체의 options 를 바꾸면 실행 중에도 동작이 바뀐다.
 */
export async function startMock(options = {}) {
  const o = {
    now: new Date('2026-12-20T06:00:00.000Z'),
    filterUi: 'tabs',
    paging: 'scroll',
    showCounts: true,
    rowIds: true,
    timeAttr: false,
    loggedIn: true,
    extraAuthed: true,
    pageSize: 20,
    expireAfterApiCalls: 0,
    extraAuthAfterApiCalls: 0,
    brokenFilters: false,
    blankChatPage: false,
    abnormalPage: false,
    tooManyAfterApiCalls: 0,
    cacheable: false,
    ...options,
  };
  const chats = o.chats || defaultChats(o.now);
  const state = { session: o.loggedIn, extra: o.extraAuthed, expired: false, reauthed: false };
  const stats = { apiCalls: 0, writes: 0, interactions: 0, telemetry: 0 };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const send = (code, body, type = 'text/html; charset=utf-8', headers = {}) => {
      // cacheable: 브라우저가 응답을 디스크 캐시에 넣어도 된다고 알린다(앱이 캐시를 꺼 두었는지 확인용).
      res.writeHead(code, { 'content-type': type, 'cache-control': o.cacheable && code === 200 ? 'public, max-age=3600' : 'no-store', ...headers });
      res.end(body);
    };
    const json = (code, obj) => send(code, JSON.stringify(obj), 'application/json');

    if (req.method === 'POST') {
      if (/^\/api\/chats\/\d+\/read$/.test(url.pathname)) stats.writes++;
      else if (url.pathname === '/api/interaction') stats.interactions++;
      else if (url.pathname === '/api/telemetry') stats.telemetry++;
      return json(200, {});
    }
    if (url.pathname === '/api/session') return json(200, { session: state.session, extra: state.extra });
    if (url.pathname === '/login') return send(200, loginPage());
    if (url.pathname === '/_mock/chats') {
      if (!state.session) return send(302, '', 'text/plain', { location: '/login?continue=' + encodeURIComponent(url.pathname) });
      if (o.abnormalPage) return send(200, html('카카오계정', '<h1>비정상적인 접근이 감지되었습니다</h1><p>계정 보호를 위해 이용이 일시적으로 제한되었습니다. 본인 확인 후 다시 이용해 주세요.</p><button id="ok">확인</button><script>' + REPORT + '</script>'));
      if (o.blankChatPage) return send(200, html('파트너센터', '<h1>채널을 선택해 주세요</h1><p>관리 중인 채널이 여기에 표시됩니다.</p>'));
      if (!state.extra) return send(200, interstitialPage());
      // 로그인 쿠키 흉내. 값이 디스크에 평문으로 남지 않는지 확인하는 데 쓴다.
      return send(200, chatPage({ filterUi: o.filterUi, paging: o.paging, showCounts: o.showCounts, rowIds: o.rowIds, timeAttr: o.timeAttr }), undefined, {
        'set-cookie': `mock_session=${MOCK_COOKIE}; Max-Age=86400; Path=/; HttpOnly`,
      });
    }
    if (url.pathname === '/api/chats') {
      stats.apiCalls++;
      if (o.expireAfterApiCalls && !state.expired && stats.apiCalls > o.expireAfterApiCalls) {
        state.expired = true;
        state.session = false;
      }
      if (o.extraAuthAfterApiCalls && !state.reauthed && stats.apiCalls > o.extraAuthAfterApiCalls) {
        state.reauthed = true;
        state.extra = false;
      }
      if (o.tooManyAfterApiCalls && stats.apiCalls > o.tooManyAfterApiCalls) return json(429, { reason: 'too_many_requests' });
      if (!state.session) return json(401, { reason: 'login' });
      if (!state.extra) return json(403, { reason: 'extra_auth' });
      const wanted = (url.searchParams.get('statuses') || 'all').split(',');
      const list = o.brokenFilters ? chats : chats.filter((c) => wanted.some((s) => matches(c, s)));
      const page = Number(url.searchParams.get('page') || 0);
      const items = list.slice(page * o.pageSize, (page + 1) * o.pageSize).map((c) => ({
        id: c.id,
        name: c.name,
        preview: c.preview,
        unread: c.unread,
        timeText: listTimeText(c.at, o.now),
        datetime: c.at.toISOString(),
      }));
      // 실제 서버처럼 조금 늦게 답한다.
      return setTimeout(
        () => json(200, { items, total: list.length, pages: Math.ceil(list.length / o.pageSize), hasMore: (page + 1) * o.pageSize < list.length, counts: expectedCounts(chats) }),
        25,
      );
    }
    return send(404, 'not found', 'text/plain');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    chatListUrl: `${origin}/_mock/chats`,
    loginUrlPattern: `^${origin.replace(/[.]/g, '\\.')}/login`,
    chats,
    options: o,
    stats,
    state,
    human: {
      login: () => (state.session = true),
      extraAuth: () => (state.extra = true),
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
