import test from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMessage, maskPII, CATEGORIES, CATEGORY_KEYS, TOPICS, TOPIC_KEYS, categoryLabel, topicLabel } from '../src/analysis.js';

test('문의 유형은 요청한 여섯 가지다', () => {
  assert.deepEqual(
    CATEGORIES.map((c) => c.label),
    ['가격', '일정', '신청 방법', '환불·취소', '불만', '기타'],
  );
  assert.deepEqual(CATEGORY_KEYS, ['price', 'schedule', 'apply', 'refund', 'complaint', 'other']);
  for (const t of TOPICS) assert.ok(CATEGORY_KEYS.includes(t.category), t.key);
  assert.equal(new Set(TOPIC_KEYS).size, TOPIC_KEYS.length);
  assert.equal(categoryLabel('refund'), '환불·취소');
  assert.equal(topicLabel('refund_request'), '환불 요청·방법');
});

test('전화번호·이메일·주민번호·긴 숫자·주소를 가린다', () => {
  const cases = [
    ['010-1234-5678로 연락주세요', '010-1234-5678', '[전화번호]'],
    ['01012345678 입니다', '01012345678', '[전화번호]'],
    ['+82 10 1234 5678 로 주세요', '1234 5678', '[전화번호]'],
    ['02-345-6789 로 전화 주세요', '345-6789', '[전화번호]'],
    ['공일공 일이삼사 오육칠팔 입니다', '일이삼사', '[전화번호]'],
    ['메일은 minji.kim@example.co.kr 이에요', 'example', '[이메일]'],
    ['주민번호 900101-1234567 입니다', '1234567', '[주민번호]'],
    ['국민 123456-78-901234 로 입금했어요', '901234', '[번호]'],
    ['주문번호 20261220001 확인해 주세요', '20261220001', '[번호]'],
    ['서울시 강남구 테헤란로 123 4층으로 보내주세요', '테헤란로', '[주소]'],
    ['101동 1203호입니다', '1203', '[주소]'],
  ];
  for (const [input, secret, token] of cases) {
    const out = maskPII(input);
    assert.ok(!out.includes(secret), `${input} → ${out}`);
    assert.ok(out.includes(token), `${input} → ${out}`);
  }
});

test('이름을 가린다: 목록에 표시된 이름, 성을 뺀 이름, 스스로 밝힌 이름', () => {
  assert.equal(maskPII('김민지입니다 환불 문의요', { names: ['김민지'] }), '[이름]입니다 환불 문의요');
  assert.ok(!maskPII('민지 엄마인데요 일정 문의드려요', { names: ['김민지'] }).includes('민지'));
  assert.ok(!maskPII('예약자 이름은 박서준 입니다').includes('박서준'));
  assert.ok(!maskPII('저는 박서준입니다').includes('박서준'));
  assert.ok(!maskPII('입금자명: 최유나').includes('최유나'));
  // 한 글자 이름은 글 전체를 망가뜨리므로 그 글자만으로는 가리지 않는다.
  assert.equal(maskPII('김치 주문이요', { names: ['김'] }), '김치 주문이요');
});

test('유형과 주제를 분류한다', () => {
  const cases = [
    ['수강료가 얼마인가요?', 'price', 'price_amount'],
    ['3개월 등록하면 할인되나요?', 'price', 'price_discount'],
    ['카드 결제 되나요?', 'price', 'price_payment'],
    ['개강일이 언제인가요', 'schedule', 'schedule_when'],
    ['주말에도 영업하시나요', 'schedule', 'schedule_hours'],
    ['예약 날짜 변경하고 싶어요', 'schedule', 'schedule_change'],
    ['배송 언제 오나요', 'schedule', 'schedule_delivery'],
    ['얼마나 걸리나요?', 'schedule', 'schedule_when'],
    ['신청은 어디서 하나요?', 'apply', 'apply_how'],
    ['예약 가능한가요?', 'apply', 'apply_reserve'],
    ['필요한 서류가 있나요', 'apply', 'apply_docs'],
    ['주차 되나요? 위치 알려주세요', 'apply', 'apply_location'],
    ['환불 받고 싶은데 어떻게 하나요', 'refund', 'refund_request'],
    ['예약 취소 가능한가요?', 'refund', 'refund_cancel'],
    ['취소 수수료 있나요', 'refund', 'refund_fee'],
    ['교환하고 싶습니다', 'refund', 'refund_exchange'],
    ['답변이 너무 늦네요. 정말 불쾌합니다', 'complaint', 'complaint_delay'],
    ['환불해 주세요. 정말 화가 납니다', 'complaint', 'complaint_service'],
    ['결제가 안 돼요', 'complaint', 'complaint_defect'],
    ['인증번호가 안 와요', 'other', 'other_account'],
    ['안녕하세요', 'other', null],
    ['오후 3:00', 'other', null],
    ['', 'other', null],
  ];
  for (const [text, category, topic] of cases) {
    const r = analyzeMessage(text);
    assert.equal(r.category, category, text);
    assert.equal(r.topic, topic, text);
  }
});

test('급함과 불만을 표시한다', () => {
  assert.equal(analyzeMessage('급합니다 오늘 안에 답변 부탁드려요').urgent, true);
  assert.equal(analyzeMessage('빠른 확인 부탁드립니다').urgent, true);
  assert.equal(analyzeMessage('수강료가 얼마인가요?').urgent, false);
  assert.equal(analyzeMessage('왜 답이 없나요? 며칠째 기다리고 있어요').complaint, true);
  assert.equal(analyzeMessage('개강일이 언제인가요').complaint, false);
});

test('결과에는 고정 라벨만 있고 받은 글자가 들어가지 않는다', () => {
  const text = '저는 박서준입니다. 010-9876-5432 seojun@example.com 환불해 주세요 정말 화가 납니다 급해요';
  const r = analyzeMessage(text, { names: ['박서준'] });
  assert.deepEqual(Object.keys(r).sort(), ['category', 'complaint', 'topic', 'urgent']);
  assert.ok(CATEGORY_KEYS.includes(r.category));
  assert.ok(r.topic === null || TOPIC_KEYS.includes(r.topic));
  assert.equal(typeof r.urgent, 'boolean');
  assert.equal(typeof r.complaint, 'boolean');
  const dump = JSON.stringify(r);
  for (const secret of ['박서준', '서준', '9876', '5432', 'seojun', 'example']) assert.ok(!dump.includes(secret), secret);
});

test('이름에 정규식 기호가 있어도 문제없이 가린다', () => {
  assert.equal(maskPII('고객(VIP)+님 문의', { names: ['고객(VIP)+'] }), '[이름]님 문의');
});
