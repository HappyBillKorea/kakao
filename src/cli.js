#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { loadConfig, requireChatListUrl, ConfigError, STATUS_KEYS } from './config.js';
import { collect, loginOnly, probe } from './collect.js';
import { EXIT, NeedsHuman, ScreenError } from './session.js';
import { recordRun, recordFailure, compareWithPrevious, loadBoardData, overdueCounts } from './store.js';
import { writeDashboard } from './dashboard.js';

const USAGE = `사용법: node src/cli.js <명령> [--headless]

  login       브라우저를 열어 사람이 직접 로그인·추가인증을 해 둔다
  collect     채팅 목록을 읽어 집계를 저장하고 현황판을 새로 만든다
  dashboard   저장된 집계로 현황판만 다시 만든다
  probe       화면 구조를 글자를 가린 채 out/probe.txt 로 저장한다

  --headless  브라우저 창 없이 실행한다. 로그인이나 추가인증이 필요하면 기다리지 않고 종료한다
              (종료 코드 2: 로그인 필요, 3: 추가인증 필요, 4: 화면 인식 실패)`;

function printSummary(cfg, snap) {
  const { history } = loadBoardData(cfg);
  const cmp = compareWithPrevious(history, snap.date);
  const od = overdueCounts(snap, cfg.overdueHours);
  console.log('\n수집 결과');
  for (const k of STATUS_KEYS) {
    const shown = snap.displayed[k];
    const check = shown == null ? '화면에 숫자 없음' : shown === snap.counts[k] ? `화면 ${shown} · 일치` : `화면 ${shown} · 불일치`;
    console.log(`  ${cfg.statuses[k].title.padEnd(6, ' ')} ${String(snap.counts[k]).padStart(6)}건   (${check})`);
  }
  console.log(`  미응답 중 ${cfg.overdueHours}시간 초과 ${od.sure}건` + (od.maybe ? `, 초과 가능 ${od.maybe}건` : ''));
  if (cmp) {
    const d = cmp.delta.unanswered;
    const base = cmp.isYesterday ? '어제' : cmp.prevDate;
    console.log(`  미응답: ${base}보다 ${d === 0 ? '변동 없음' : `${Math.abs(d)}건 ${d > 0 ? '늘어남' : '줄어듦'}`}`);
  } else {
    console.log('  미응답: 비교할 이전 날짜 기록이 아직 없습니다.');
  }
  for (const w of snap.notes.warnings) console.log(`  [확인 필요] ${w}`);
  if (snap.notes.nonGetRequests.length) {
    console.log('  수집 중 페이지가 보낸 GET 이외의 요청:');
    for (const r of snap.notes.nonGetRequests) console.log(`    ${r.request} ×${r.count}`);
  }
}

async function main(argv) {
  const cmd = argv[0];
  const headless = argv.includes('--headless');
  if (!cmd || cmd === 'help' || cmd === '--help') {
    console.log(USAGE);
    return EXIT.ok;
  }
  const cfg = loadConfig();

  if (cmd === 'dashboard') {
    console.log(`현황판: ${writeDashboard(cfg)}`);
    return EXIT.ok;
  }
  if (!['login', 'collect', 'probe'].includes(cmd)) {
    console.error(USAGE);
    return EXIT.error;
  }
  requireChatListUrl(cfg);

  if (cmd === 'login') {
    console.log('브라우저를 엽니다. 채팅 목록이 보일 때까지 기다립니다.');
    await loginOnly(cfg, { headless });
    console.log('채팅 목록을 확인했습니다. 로그인 상태가 브라우저 프로필에 남았습니다.');
    return EXIT.ok;
  }
  if (cmd === 'probe') {
    const text = await probe(cfg, { headless, interactive: !headless });
    fs.mkdirSync(cfg.outDir, { recursive: true });
    const file = path.join(cfg.outDir, 'probe.txt');
    fs.writeFileSync(file, text);
    console.log(`화면 구조를 저장했습니다: ${file}\n고객 이름과 대화 내용은 가려져 있습니다. 공유하기 전에 한 번 훑어봐 주세요.`);
    return EXIT.ok;
  }

  // collect
  console.log(headless ? '창 없이 수집합니다.' : '브라우저를 열어 수집합니다.');
  try {
    const raw = await collect(cfg, { headless });
    const snap = recordRun(cfg, raw);
    printSummary(cfg, snap);
    console.log(`\n현황판: ${writeDashboard(cfg)}`);
    return EXIT.ok;
  } catch (e) {
    if (e instanceof NeedsHuman || e instanceof ScreenError) {
      // 실패도 현황판에 드러나야 한다. 집계 기록은 건드리지 않는다.
      recordFailure(cfg, { reason: e instanceof NeedsHuman ? e.kind : e.code, message: e.message });
      writeDashboard(cfg);
      console.error(`\n수집 실패: ${e.message}`);
      return e instanceof NeedsHuman ? EXIT[e.kind] : EXIT.screen;
    }
    throw e;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (e) => {
    console.error(e instanceof ConfigError ? `설정 오류: ${e.message}` : e);
    process.exit(EXIT.error);
  },
);
