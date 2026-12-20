// 사람이 넣은 채팅 목록 주소를 확인한다.

export class ChatUrlError extends Error {}

/**
 * 카카오 주소가 아니면 받지 않는다. 엉뚱한 사이트를 로그인된 화면으로 여는 일을 막기 위해서다.
 * @returns {{href: string, looksLikeChatList: boolean}}
 */
export function parseChatUrl(input, { allowLocal = false } = {}) {
  const text = String(input ?? '')
    .trim()
    .replace(/^["'<]+|["'>]+$/g, '')
    .trim();
  if (!text) throw new ChatUrlError('주소가 비어 있습니다.');
  if (/\s/.test(text)) throw new ChatUrlError('주소에 빈칸이 있습니다. 주소창의 주소만 복사해 주세요.');
  let u;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) ? text : `https://${text}`);
  } catch {
    throw new ChatUrlError('주소 모양이 아닙니다. https:// 로 시작하는 주소를 붙여 넣어 주세요.');
  }
  const local = allowLocal && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new ChatUrlError('https:// 로 시작하는 주소여야 합니다.');
  if (!local && !/(^|\.)kakao\.com$/i.test(u.hostname)) {
    throw new ChatUrlError(`카카오 관리자센터 주소가 아닙니다(${u.hostname}). kakao.com 으로 끝나는 주소여야 합니다.`);
  }
  let pathname = u.pathname;
  try {
    pathname = decodeURIComponent(u.pathname);
  } catch {
    /* 해석할 수 없는 경로는 그대로 둔다 */
  }
  if (/[가-힣]/.test(pathname)) throw new ChatUrlError('예시 주소입니다. 실제 채널의 채팅 목록 주소를 붙여 넣어 주세요.');
  if (u.username || u.password) throw new ChatUrlError('주소에 계정 정보가 들어 있습니다. 주소창의 주소만 복사해 주세요.');
  return { href: u.href, looksLikeChatList: /chat/i.test(u.pathname + u.hash) };
}

// 앱 안의 관리자센터 화면이 열어도 되는 주소. 카카오 로그인 과정에서 거치는 주소만 넣었다.
const ALLOWED_SUFFIXES = ['kakao.com', 'kakaocorp.com', 'kakaocdn.net', 'daum.net'];

/** 관리자센터 화면이 이 주소로 이동해도 되는지. 카카오 주소(https)만 허용한다. */
export function isAllowedUrl(url, { allowLocal = false } = {}) {
  let u;
  try {
    u = new URL(url);
  } catch {
    return false;
  }
  if (allowLocal && u.protocol === 'http:' && ['127.0.0.1', 'localhost'].includes(u.hostname)) return true;
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  return ALLOWED_SUFFIXES.some((suffix) => u.hostname === suffix || u.hostname.endsWith(`.${suffix}`));
}
