// PC에 저장된 집계를 현황판 서버로 보낸다. 보내는 것은 data/ 에 있는 것과 같은 값
// (상태별 건수, 미응답 상담의 마지막 메시지 시각·상태, 날짜별 기록, 마지막 실행 상태)뿐이다.

import { loadBoardData } from './store.js';

export class UploadError extends Error {}

export function uploadTarget(cfg) {
  const url = (cfg.upload && cfg.upload.url) || '';
  const token = process.env.BOARD_UPLOAD_TOKEN || (cfg.upload && cfg.upload.token) || '';
  return { url, token };
}

export async function uploadBoard(cfg) {
  const { url, token } = uploadTarget(cfg);
  if (!url) throw new UploadError('config.json 의 upload.url 에 현황판 서버 주소가 없습니다.');
  if (!token) throw new UploadError('업로드 토큰이 없습니다. 환경변수 BOARD_UPLOAD_TOKEN 또는 config.json 의 upload.token 에 넣어 주세요.');
  let target;
  try {
    target = new URL('/api/upload', url);
  } catch {
    throw new UploadError('upload.url 이 올바른 주소가 아닙니다.');
  }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname);
  // 토큰이 평문으로 나가지 않게, 내 컴퓨터가 아닌 주소는 https 만 받는다.
  if (target.protocol !== 'https:' && !local) throw new UploadError('upload.url 은 https 주소여야 합니다.');

  const data = loadBoardData(cfg);
  const body = {
    latest: data.latest,
    history: data.history,
    status: data.status,
    board: { channelName: cfg.channelName, timezone: cfg.timezone, overdueHours: cfg.overdueHours, staleMinutes: cfg.staleMinutes },
  };
  let res;
  try {
    res = await fetch(target, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new UploadError(`현황판 서버에 연결하지 못했습니다: ${e.cause?.code || e.name}`);
  }
  if (!res.ok) {
    let detail = '';
    try {
      detail = (await res.json()).error || '';
    } catch {
      /* 본문이 JSON 이 아님 */
    }
    throw new UploadError(`현황판 서버가 ${res.status} 로 답했습니다. ${detail}`.trim());
  }
  return target.origin;
}
