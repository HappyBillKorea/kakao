import fs from 'node:fs';
import path from 'node:path';

export const STATUS_KEYS = ['all', 'unread', 'unanswered', 'answered', 'done'];

export const DEFAULTS = {
  // 관리자센터 1:1 채팅 목록 주소. 예: https://business.kakao.com/_채널ID/chats
  chatListUrl: '',
  channelName: '',
  timezone: 'Asia/Seoul',
  overdueHours: 24,
  // 현황판을 열었을 때 수집한 지 이 시간이 넘었으면 "오래된 자료" 경고를 띄운다.
  staleMinutes: 120,
  // 로그인·추가인증을 사람이 끝낼 때까지 기다리는 최대 시간.
  humanWaitMinutes: 15,
  // 'chrome' 으로 두면 설치된 Chrome 을 쓴다. 비우면 Playwright Chromium.
  browserChannel: '',
  profileDir: '.browser-profile',
  dataDir: 'data',
  outDir: 'out',

  // 이 주소로 넘어가 있으면 "로그인 필요" 상태로 본다.
  loginUrlPatterns: ['^https://accounts\\.kakao\\.com/'],
  // 화면에 이 문구가 보이면 "관리자 추가인증 필요" 상태로 본다.
  extraAuthTextPatterns: ['추가\\s*인증', '2단계\\s*인증', '인증\\s*번호', '인증\\s*요청', '인증을\\s*완료', '카카오톡으로\\s*인증'],
  emptyStateTextPatterns: ['(채팅|상담|대화|내역|결과|목록|채팅방|메시지)[^.\\n]{0,15}없(습니다|어요|음)'],
  errorTextPatterns: ['오류가 발생했어요', '오류가 발생했습니다', '페이지를 찾을 수 없'],
  // 화면에 이 문구가 보이면 "이상 접속 경고"로 보고 즉시 멈춘다. 경고를 넘기거나 닫으려 하지 않는다.
  abnormalTextPatterns: [
    '비정상적인\\s*(접근|접속|활동|요청|로그인|이용)',
    '이상\\s*(접속|징후|로그인)',
    '자동화된\\s*(접근|접속|프로그램|요청)',
    '(접근|접속|이용)이\\s*(일시적으로\\s*)?(제한|차단)',
    '보호\\s*조치',
    '로봇이\\s*아닙니다',
    '자동\\s*입력\\s*방지',
  ],

  // 상태별 필터. labels 는 관리자센터 화면에 보이는 필터 이름 후보다.
  // url 을 적으면 필터를 누르는 대신 그 주소로 바로 이동한다.
  statuses: {
    all: { title: '총 문의', labels: ['전체', '전체 상담', '모든 상담'], url: '' },
    unread: { title: '읽지 않음', labels: ['읽지 않은 상담', '읽지 않음', '안읽음', '안 읽음'], url: '' },
    unanswered: { title: '미응답', labels: ['답변하지 않은 상담', '답변하지 않음', '미답변', '미응답'], url: '' },
    answered: { title: '답변함', labels: ['답변한 상담', '답변함', '답변 완료', '답변완료'], url: '' },
    done: { title: '완료', labels: ['완료된 상담', '상담 완료', '상담완료'], url: '' },
  },
  // 필터가 드롭다운 안에 있을 때 그 드롭다운을 여는 버튼의 이름 후보.
  filterOpenerLabels: ['상담 진행 상태', '상담 상태', '진행 상태', '필터'],

  // 자동 인식이 맞지 않을 때만 채운다. `npm run probe` 결과를 보고 CSS 선택자를 적는다.
  selectors: {
    row: '', // 채팅 목록의 한 줄
    rowKeyAttr: '', // 줄마다 고유한 값이 들어 있는 속성 이름 (예: data-chat-id)
    rowTime: '', // 줄 안에서 마지막 메시지 시각이 적힌 요소
    rowName: '', // 줄 안에서 고객 이름이 적힌 요소 (분석 전에 이름을 가리는 데만 쓴다)
    rowPreview: '', // 줄 안에서 마지막 메시지 미리보기가 적힌 요소 (문의 유형 분류에만 쓰고 저장하지 않는다)
    filterOpener: '', // 필터 드롭다운을 여는 버튼
    nextButton: '', // 다음 페이지 또는 더보기 버튼
    emptyState: '', // 목록이 비었을 때 나오는 안내 요소
    authPrompt: '', // 관리자 추가인증 화면에만 있는 요소
  },
  // 줄 안의 채팅방 링크 주소 모양. 줄을 구분하는 고유 키로만 쓰고 저장하지 않는다.
  chatLinkPattern: '/chats/[^/?#]+',

  // 수집한 집계를 현황판 서버로 보낼 때 쓴다. 토큰은 환경변수 BOARD_UPLOAD_TOKEN 으로 줘도 된다.
  upload: {
    url: '',
    token: '',
  },
  readOnly: {
    // 수집 중에 이 정규식에 맞는 주소로 가는 GET 이외의 요청을 막는다.
    blockUrlPatterns: [],
  },
  limits: {
    maxItemsPerStatus: 20000,
    settleTimeoutMs: 15000,
    // 화면이 멈췄는지 확인하는 간격과, 목록 끝에서 더 불러오는 것이 있는지 기다리는 시간.
    pollMs: 250,
    idleWaitMs: 900,
    pageTimeoutMs: 45000,
    // 로그인·추가인증 화면이 이만큼 이어져야 그 상태로 받아들인다(화면이 넘어가는 순간의 오판 방지).
    humanConfirmMs: 2500,
    // 알아볼 수 없는 화면이 이만큼 이어지면 채팅 목록 주소를 다시 연다.
    unknownGraceMs: 12000,
    humanGraceMs: 20000,
  },
};

export function merge(base, over) {
  if (over === undefined || over === null) return base;
  if (Array.isArray(base) || typeof base !== 'object' || base === null) return over;
  const out = { ...base };
  for (const k of Object.keys(over)) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  return out;
}

export class ConfigError extends Error {}

/** 기본값 위에 사용자 설정을 덮어쓴다. root 는 상대 경로의 기준 폴더. */
export function resolveConfig(user = {}, root = process.cwd()) {
  const cfg = merge(DEFAULTS, user);
  cfg.root = root;
  for (const k of ['profileDir', 'dataDir', 'outDir']) cfg[k] = path.resolve(root, cfg[k]);
  for (const k of STATUS_KEYS) {
    if (!cfg.statuses[k] || !Array.isArray(cfg.statuses[k].labels)) throw new ConfigError(`config.statuses.${k}.labels 가 없습니다.`);
  }
  for (const k of ['loginUrlPatterns', 'extraAuthTextPatterns', 'emptyStateTextPatterns', 'errorTextPatterns', 'abnormalTextPatterns']) {
    for (const p of cfg[k]) {
      try {
        new RegExp(p);
      } catch {
        throw new ConfigError(`config.${k} 의 정규식이 잘못됐습니다: ${p}`);
      }
    }
  }
  return cfg;
}

export function loadConfig(file = 'config.json', root = process.cwd()) {
  const full = path.resolve(root, file);
  let user = {};
  if (fs.existsSync(full)) {
    try {
      // 메모장이 붙이는 BOM 이 있어도 읽는다.
      user = JSON.parse(fs.readFileSync(full, 'utf8').replace(/^\uFEFF/, ''));
    } catch (e) {
      throw new ConfigError(`${file} 을(를) 읽지 못했습니다: ${e.message}`);
    }
  }
  return resolveConfig(user, root);
}

/** 브라우저를 여는 명령에서만 부른다. */
export function requireChatListUrl(cfg) {
  let u;
  try {
    u = new URL(cfg.chatListUrl);
  } catch {
    throw new ConfigError(
      'config.json 에 chatListUrl 이 없습니다. config.example.json 을 config.json 으로 복사한 뒤 ' +
        '관리자센터 1:1 채팅 목록 주소를 적어 주세요. 예: https://business.kakao.com/_채널ID/chats',
    );
  }
  if (!/^https?:$/.test(u.protocol)) throw new ConfigError('chatListUrl 은 http(s) 주소여야 합니다.');
  if (/[가-힣]/.test(decodeURIComponent(u.pathname))) throw new ConfigError('chatListUrl 의 "_채널ID" 부분을 실제 채널 주소로 바꿔 주세요.');
  return u;
}
