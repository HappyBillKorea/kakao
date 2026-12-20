import test from 'node:test';
import assert from 'node:assert/strict';
import { parseListTime, dayKey, addDays } from '../src/timeparse.js';

const TZ = 'Asia/Seoul';
// 2026-12-20 (일) 15:00 KST
const NOW = new Date('2026-12-20T06:00:00.000Z');
const p = (s) => parseListTime(s, NOW, TZ);
const iso = (r) => r && [r.start.toISOString(), r.end.toISOString(), r.precision];

test('오늘 시각 표기', () => {
  assert.deepEqual(iso(p('오후 2:10')), ['2026-12-20T05:10:00.000Z', '2026-12-20T05:10:00.000Z', 'minute']);
  assert.deepEqual(iso(p('오전 12:05')), ['2026-12-19T15:05:00.000Z', '2026-12-19T15:05:00.000Z', 'minute']);
  assert.deepEqual(iso(p('오후 12:30')), ['2026-12-20T03:30:00.000Z', '2026-12-20T03:30:00.000Z', 'minute']);
  assert.deepEqual(iso(p('09:12')), ['2026-12-20T00:12:00.000Z', '2026-12-20T00:12:00.000Z', 'minute']);
  assert.equal(p('2:10 PM').start.toISOString(), '2026-12-20T05:10:00.000Z');
});

test('지금보다 뒤 시각이면 어제로 본다', () => {
  assert.equal(p('오후 11:50').start.toISOString(), '2026-12-19T14:50:00.000Z');
});

test('날짜만 있으면 하루 범위로 돌려준다', () => {
  assert.deepEqual(iso(p('어제')), ['2026-12-18T15:00:00.000Z', '2026-12-19T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('12월 18일')), ['2026-12-17T15:00:00.000Z', '2026-12-18T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('12월 18일 (금)')), ['2026-12-17T15:00:00.000Z', '2026-12-18T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('2025. 12. 30.')), ['2025-12-29T15:00:00.000Z', '2025-12-30T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('25.12.30')), ['2025-12-29T15:00:00.000Z', '2025-12-30T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('12/18')), ['2026-12-17T15:00:00.000Z', '2026-12-18T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('2일 전')), ['2026-12-17T15:00:00.000Z', '2026-12-18T14:59:59.000Z', 'day']);
  assert.deepEqual(iso(p('그제')), ['2026-12-17T15:00:00.000Z', '2026-12-18T14:59:59.000Z', 'day']);
});

test('오늘은 지금까지만', () => {
  assert.deepEqual(iso(p('오늘')), ['2026-12-19T15:00:00.000Z', NOW.toISOString(), 'day']);
});

test('연도가 없는 날짜가 미래면 작년으로 본다', () => {
  assert.equal(p('12월 25일').start.toISOString(), '2025-12-24T15:00:00.000Z');
});

test('요일 표기는 가장 가까운 지난 요일', () => {
  assert.equal(p('금요일').start.toISOString(), '2026-12-17T15:00:00.000Z');
  assert.equal(p('일요일').start.toISOString(), '2026-12-12T15:00:00.000Z'); // 오늘이 일요일이면 7일 전
});

test('날짜와 시각이 함께 있으면 분 단위', () => {
  assert.deepEqual(iso(p('어제 오후 3:21')), ['2026-12-19T06:21:00.000Z', '2026-12-19T06:21:00.000Z', 'minute']);
  assert.deepEqual(iso(p('2026년 12월 18일 오후 3:21')), ['2026-12-18T06:21:00.000Z', '2026-12-18T06:21:00.000Z', 'minute']);
  assert.deepEqual(iso(p('12월 18일 오전 9:05')), ['2026-12-18T00:05:00.000Z', '2026-12-18T00:05:00.000Z', 'minute']);
});

test('상대 표기', () => {
  assert.equal(p('방금').start.toISOString(), NOW.toISOString());
  assert.equal(p('5분 전').start.toISOString(), '2026-12-20T05:55:00.000Z');
  assert.deepEqual(iso(p('3시간 전')), ['2026-12-20T02:00:00.000Z', '2026-12-20T03:00:00.000Z', 'hour']);
});

test('기계가 읽는 형식', () => {
  assert.deepEqual(iso(p('2026-12-19T03:00:00.000Z')), ['2026-12-19T03:00:00.000Z', '2026-12-19T03:00:00.000Z', 'exact']);
  assert.equal(p('2026-12-19T12:00:00').start.toISOString(), '2026-12-19T03:00:00.000Z'); // 시간대가 없으면 설정한 시간대로
  assert.equal(p('2026-12-19T12:00:00+09:00').start.toISOString(), '2026-12-19T03:00:00.000Z');
  assert.equal(p('1797649200000').start.toISOString(), new Date(1797649200000).toISOString());
  assert.equal(p('1797649200').start.toISOString(), new Date(1797649200000).toISOString());
});

test('시각이 아닌 글자는 해석하지 않는다', () => {
  for (const s of ['', '   ', '안녕하세요', '오후 3:21에 갈게요', '문의 12월 18일', '25:99', '오후 13:00', '13월 40일', '내일', '3:21 maybe', null, undefined]) {
    assert.equal(p(s), null, JSON.stringify(s));
  }
  assert.equal(p('가'.repeat(41)), null);
});

test('날짜 키', () => {
  assert.equal(dayKey(NOW, TZ), '2026-12-20');
  assert.equal(dayKey(new Date('2026-12-20T15:00:00.000Z'), TZ), '2026-12-21'); // KST 자정
  assert.equal(addDays('2026-12-20', -1), '2026-12-19');
  assert.equal(addDays('2026-01-01', -1), '2025-12-31');
});
