#!/usr/bin/env node
// 현황판을 보여 주는 서버. Railway 같은 곳에 올려 팀이 주소로 볼 수 있게 한다.
//
// 이 서버는 수집을 하지 않는다. 수집은 사람이 로그인할 수 있는 PC에서 하고,
// 그 PC가 집계 숫자만 /api/upload 로 보낸다. 받은 값은 허용 목록으로 다시 걸러 저장한다.
//
// 환경변수
//   BOARD_PASSWORD      현황판을 볼 때 묻는 비밀번호(8자 이상). 없으면 현황판을 열지 않는다.
//   BOARD_UPLOAD_TOKEN  PC가 집계를 올릴 때 쓰는 토큰(16자 이상). 없으면 올리기를 받지 않는다.
//   BOARD_DATA_DIR      자료를 둘 폴더. 기본값 ./data
//   PORT                들을 포트. 기본값 3000

import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveConfig } from './config.js';
import { importBoardData, loadBoardData, loadJson, saveJson } from './store.js';
import { renderDashboard } from './dashboard.js';

const MAX_BODY = 2 * 1024 * 1024;
const safeEqual = (a, b) => {
  const h = (v) => crypto.createHash('sha256').update(String(v)).digest();
  return crypto.timingSafeEqual(h(a), h(b));
};

const page = (title, body) => `<!doctype html><html lang="ko"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>${title}</title>
<style>body{font:15px/1.6 system-ui,-apple-system,"Segoe UI","Malgun Gothic",sans-serif;max-width:640px;margin:48px auto;padding:0 20px;color:#191919}
code{font:13px ui-monospace,Menlo,Consolas,monospace;background:#f1f1f1;padding:1px 5px;border-radius:4px}</style></head>
<body><h1>${title}</h1>${body}</body></html>`;

/** 현황판 화면 설정으로 받아들이는 값. 그 밖의 값은 버린다. */
function sanitizeBoard(board) {
  const b = board && typeof board === 'object' ? board : {};
  const out = {};
  if (typeof b.channelName === 'string') out.channelName = b.channelName.slice(0, 60);
  if (typeof b.timezone === 'string' && /^[A-Za-z_]+\/[A-Za-z_+\-/]+$|^UTC$/.test(b.timezone)) out.timezone = b.timezone;
  if (Number.isFinite(b.overdueHours) && b.overdueHours > 0 && b.overdueHours <= 24 * 30) out.overdueHours = b.overdueHours;
  if (Number.isFinite(b.staleMinutes) && b.staleMinutes > 0 && b.staleMinutes <= 60 * 24 * 30) out.staleMinutes = b.staleMinutes;
  return out;
}

/**
 * @param {{password?: string, uploadToken?: string, dataDir?: string}} options
 */
export function createBoardServer(options = {}) {
  const password = options.password && options.password.length >= 8 ? options.password : '';
  const uploadToken = options.uploadToken && options.uploadToken.length >= 16 ? options.uploadToken : '';
  const dataDir = path.resolve(options.dataDir || 'data');
  const boardFile = path.join(dataDir, 'board.json');
  const cfgNow = () => resolveConfig({ ...sanitizeBoard(loadJson(boardFile, {})), dataDir }, process.cwd());

  // 비밀번호·토큰을 계속 틀리는 주소는 잠시 막는다.
  const failures = new Map();
  const clientOf = (req) => String(req.headers['x-forwarded-for'] || req.socket.remoteAddress || '').split(',')[0].trim();
  const blocked = (ip) => {
    const f = failures.get(ip);
    return Boolean(f && f.count >= 20 && Date.now() - f.first < 10 * 60_000);
  };
  const fail = (ip) => {
    const f = failures.get(ip);
    if (!f || Date.now() - f.first >= 10 * 60_000) failures.set(ip, { count: 1, first: Date.now() });
    else f.count++;
    if (failures.size > 5000) failures.clear();
  };

  return http.createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    const ip = clientOf(req);
    const send = (code, body, type = 'text/html; charset=utf-8', headers = {}) => {
      res.writeHead(code, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-robots-tag': 'noindex, nofollow',
        'x-content-type-options': 'nosniff',
        'referrer-policy': 'no-referrer',
        ...headers,
      });
      res.end(body);
    };
    const json = (code, obj) => send(code, JSON.stringify(obj), 'application/json; charset=utf-8');

    if (req.method === 'GET' && url.pathname === '/healthz') return send(200, 'ok', 'text/plain; charset=utf-8');
    if (blocked(ip)) return send(429, '잠시 뒤 다시 시도해 주세요.', 'text/plain; charset=utf-8', { 'retry-after': '600' });

    if (req.method === 'POST' && url.pathname === '/api/upload') {
      if (!uploadToken) return json(503, { ok: false, error: 'BOARD_UPLOAD_TOKEN 환경변수가 설정되지 않았습니다(16자 이상).' });
      const m = /^Bearer (.+)$/.exec(req.headers.authorization || '');
      if (!m || !safeEqual(m[1], uploadToken)) {
        fail(ip);
        return json(401, { ok: false, error: '토큰이 맞지 않습니다.' });
      }
      const chunks = [];
      let size = 0;
      let tooBig = false;
      req.on('data', (c) => {
        size += c.length;
        if (size > MAX_BODY) tooBig = true;
        else chunks.push(c);
      });
      req.on('end', () => {
        if (tooBig) return json(413, { ok: false, error: '자료가 너무 큽니다.' });
        try {
          const payload = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const result = importBoardData({ dataDir }, payload);
          saveJson(boardFile, sanitizeBoard(payload.board));
          return json(200, { ok: true, ...result });
        } catch (e) {
          return json(400, { ok: false, error: `자료를 읽지 못했습니다: ${String(e.message).slice(0, 200)}` });
        }
      });
      return undefined;
    }

    if (req.method === 'GET' && url.pathname === '/') {
      if (!password) {
        return send(
          503,
          page(
            '현황판 설정이 필요합니다',
            '<p>이 서버에 <code>BOARD_PASSWORD</code> 환경변수(8자 이상)가 없어 현황판을 열지 않았습니다. ' +
              '집계를 올리려면 <code>BOARD_UPLOAD_TOKEN</code>(16자 이상)도 필요합니다.</p>' +
              '<p>Railway에서는 서비스의 Variables 탭에서 두 값을 추가하면 다시 배포됩니다.</p>',
          ),
        );
      }
      const m = /^Basic (.+)$/.exec(req.headers.authorization || '');
      const given = m ? Buffer.from(m[1], 'base64').toString('utf8') : '';
      // 사용자 이름은 무엇이든 받고 비밀번호만 본다.
      if (!m || !safeEqual(given.slice(given.indexOf(':') + 1), password)) {
        if (m) fail(ip);
        return send(401, '비밀번호가 필요합니다.', 'text/plain; charset=utf-8', { 'www-authenticate': 'Basic realm="board", charset="UTF-8"' });
      }
      const cfg = cfgNow();
      return send(200, renderDashboard(loadBoardData(cfg), cfg));
    }
    return send(404, 'not found', 'text/plain; charset=utf-8');
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const server = createBoardServer({
    password: process.env.BOARD_PASSWORD,
    uploadToken: process.env.BOARD_UPLOAD_TOKEN,
    dataDir: process.env.BOARD_DATA_DIR,
  });
  server.listen(port, () => {
    console.log(`현황판 서버가 ${port} 포트에서 듣고 있습니다.`);
    if (!process.env.BOARD_PASSWORD || process.env.BOARD_PASSWORD.length < 8) console.log('BOARD_PASSWORD(8자 이상)가 없어 현황판은 열리지 않습니다.');
    if (!process.env.BOARD_UPLOAD_TOKEN || process.env.BOARD_UPLOAD_TOKEN.length < 16) console.log('BOARD_UPLOAD_TOKEN(16자 이상)이 없어 집계 올리기는 받지 않습니다.');
  });
}
