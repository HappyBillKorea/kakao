import test from 'node:test';
import assert from 'node:assert/strict';
import { categoryBreakdown, hourGrid, periodRange, responseSummary, topicTop, volumeSeries, waitDistribution } from '../src/stats.js';

const ev = (date, hour, extra = {}) => ({ date, hour, weekday: new Date(`${date}T00:00:00Z`).getUTCDay(), category: null, topic: null, urgent: false, complaint: false, responseMinutes: null, source: 'observed', ...extra });

test('기간: 오늘, 이번 주(월요일 시작), 이번 달', () => {
  assert.deepEqual(periodRange('today', '2026-12-20'), { period: 'today', from: '2026-12-20', to: '2026-12-20', label: '오늘' });
  // 2026-12-20 은 일요일이다. 그 주는 14일(월)부터 20일(일)까지.
  assert.deepEqual(periodRange('week', '2026-12-20'), { period: 'week', from: '2026-12-14', to: '2026-12-20', label: '이번 주' });
  assert.deepEqual(periodRange('week', '2026-12-21'), { period: 'week', from: '2026-12-21', to: '2026-12-27', label: '이번 주' });
  assert.deepEqual(periodRange('month', '2026-02-10'), { period: 'month', from: '2026-02-01', to: '2026-02-28', label: '이번 달' });
  assert.equal(periodRange('month', '2028-02-10').to, '2028-02-29');
  assert.equal(periodRange('nonsense', '2026-12-20').period, 'today');
});

test('기간별 문의량: 오늘은 시간대별, 그 밖에는 날짜별', () => {
  const today = volumeSeries([ev('2026-12-20', 9), ev('2026-12-20', 9), ev('2026-12-20', 23), ev('2026-12-20', null)], periodRange('today', '2026-12-20'));
  assert.equal(today.unit, 'hour');
  assert.equal(today.buckets.length, 24);
  assert.deepEqual([today.buckets[9].count, today.buckets[23].count, today.unknown, today.total, today.max], [2, 1, 1, 4, 2]);

  const week = volumeSeries([ev('2026-12-14', 9), ev('2026-12-16', null), ev('2026-12-16', 13), ev('2026-12-20', 1)], periodRange('week', '2026-12-20'));
  assert.equal(week.unit, 'day');
  assert.deepEqual(week.buckets.map((b) => b.label), ['월', '화', '수', '목', '금', '토', '일']);
  assert.deepEqual(week.buckets.map((b) => b.count), [1, 0, 2, 0, 0, 0, 1]);
  assert.equal(volumeSeries([], periodRange('month', '2026-12-20')).buckets.length, 31);
});

test('요일·시간대별 문의량은 시각을 아는 문의만 센다', () => {
  const g = hourGrid([ev('2026-12-14', 9), ev('2026-12-14', 9), ev('2026-12-20', 22), ev('2026-12-15', null)]);
  assert.deepEqual(g.rows.map((r) => r.label), ['월', '화', '수', '목', '금', '토', '일']);
  assert.equal(g.rows[0].cells[9], 2);
  assert.equal(g.rows[6].cells[22], 1);
  assert.deepEqual([g.max, g.known, g.unknown], [2, 3, 1]);
});

test('평균 첫 응답 시간은 응답 시각을 아는 문의만으로 계산한다', () => {
  assert.deepEqual(responseSummary([ev('2026-12-20', 9)]), { n: 0, averageMinutes: null, medianMinutes: null });
  const r = responseSummary([ev('2026-12-20', 9, { responseMinutes: 10 }), ev('2026-12-20', 9, { responseMinutes: 30 }), ev('2026-12-20', 9, { responseMinutes: 110 }), ev('2026-12-20', 9)]);
  assert.deepEqual(r, { n: 3, averageMinutes: 50, medianMinutes: 30 });
});

test('문의 유형 비율과 자주 묻는 질문', () => {
  const events = [
    ev('2026-12-20', 9, { category: 'price', topic: 'price_amount' }),
    ev('2026-12-20', 9, { category: 'price', topic: 'price_amount' }),
    ev('2026-12-20', 9, { category: 'refund', topic: 'refund_request' }),
    ev('2026-12-20', 9, { category: 'other', topic: null }),
    ev('2026-12-20', 9, { source: 'inferred' }),
  ];
  const cats = categoryBreakdown(events);
  assert.equal(cats.total, 4, '내용을 읽지 못한 문의는 비율에서 뺀다');
  assert.equal(cats.items.length, 6, '여섯 유형을 모두 보여 준다');
  assert.deepEqual(cats.items.slice(0, 3).map((i) => [i.label, i.count, i.share]), [['가격', 2, 0.5], ['환불·취소', 1, 0.25], ['기타', 1, 0.25]]);
  const top = topicTop(events, 10);
  assert.deepEqual(top.items.map((i) => [i.label, i.count]), [['가격·비용이 얼마인지', 2], ['환불 요청·방법', 1]]);
  assert.ok(topicTop(Array.from({ length: 30 }, (_, i) => ev('2026-12-20', 9, { category: 'other', topic: ['price_amount', 'price_discount', 'price_payment', 'schedule_when', 'schedule_hours', 'schedule_change', 'schedule_delivery', 'apply_how', 'apply_reserve', 'apply_docs', 'apply_eligibility', 'apply_location'][i % 12] })), 10).items.length === 10);
});

test('미응답 대기 시간 분포: 기준 시간 이상 구간의 합이 초과 건수와 같다', () => {
  const at = '2026-12-20T06:00:00.000Z';
  const hoursAgo = (h) => new Date(Date.parse(at) - h * 3_600_000).toISOString();
  const latest = { collectedAt: at, unanswered: [0.5, 3, 20, 30, 80, 200].map((h) => ({ lastMessageAt: hoursAgo(h), lastMessageAtLatest: null })).concat([{ lastMessageAt: null }]) };
  const d = waitDistribution(latest, 24);
  assert.deepEqual(d.buckets.map((b) => b.count), [1, 1, 1, 1, 1, 1]);
  assert.equal(d.buckets.filter((b) => b.overdue).reduce((s, b) => s + b.count, 0), 3);
  assert.deepEqual([d.known, d.unknown], [6, 1]);
});
