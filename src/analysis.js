// 문의 메시지 한 줄을 읽어 유형·주제를 정한다.
//
// 지키는 것
//   - 분류 전에 개인정보(이름, 전화번호, 이메일, 주민번호, 계좌·주문번호 같은 긴 숫자, 주소)를 가린다.
//   - 돌려주는 값은 이 파일에 미리 정해 둔 라벨뿐이다. 받은 글자는 결과에 한 글자도 들어가지 않는다.
//     그래서 저장되는 분석 결과로는 어떤 고객인지, 무슨 말을 했는지 알 수 없다.
//   - 메시지를 어디에도 보내지 않는다. 낱말 규칙만으로 이 PC 안에서 분류한다.

export const CATEGORIES = [
  { key: 'price', label: '가격' },
  { key: 'schedule', label: '일정' },
  { key: 'apply', label: '신청 방법' },
  { key: 'refund', label: '환불·취소' },
  { key: 'complaint', label: '불만' },
  { key: 'other', label: '기타' },
];
export const CATEGORY_KEYS = CATEGORIES.map((c) => c.key);

// 자주 묻는 질문의 주제. 화면에는 이 이름만 나오고 고객이 쓴 문장은 나오지 않는다.
// 같은 유형 안에서는 위에 있는 주제가 동점일 때 이긴다.
const TOPIC_RULES = [
  // 불만
  { key: 'complaint_delay', category: 'complaint', label: '답변·처리가 늦다는 불만', re: [/답(변|장)?\s*(이|을|도|은)?\s*(없|안\s*(오|주|해|하))/, /연락\s*(이|도|은)?\s*(없|안\s*(오|주|되))/, /(너무|계속|아직도?|며칠째|몇\s*번째)\s*[^.!?]{0,12}(늦|기다|안\s*오|없)/, /언제까지\s*기다/, /지연/] },
  { key: 'complaint_service', category: 'complaint', label: '응대·서비스에 대한 불만', re: [/불친절/, /불쾌/, /실망/, /화가?\s*(나|납|났)/, /짜증/, /최악/, /엉망/, /어이\s*(가\s*)?없/, /황당/, /불만/, /항의/, /신고/, /소비자\s*(원|보호)/, /책임\s*지/, /무시/] },
  { key: 'complaint_defect', category: 'complaint', label: '오류·하자·누락 문제', re: [/오류/, /에러/, /고장/, /불량/, /하자/, /파손/, /누락/, /잘못\s*(왔|온|됐|된|보내|배송|결제|입금|안내)/, /안\s*(돼|되|됩|됨|됐)/, /먹통/, /작동\s*(이|을)?\s*안/] },
  // 환불·취소
  { key: 'refund_fee', category: 'refund', label: '취소 수수료·위약금', re: [/위약금/, /(취소|환불|해지)\s*수수료/] },
  { key: 'refund_exchange', category: 'refund', label: '교환·반품', re: [/교환/, /반품/] },
  { key: 'refund_request', category: 'refund', label: '환불 요청·방법', re: [/환불/, /환급/, /돌려\s*(받|주)/, /반환/] },
  { key: 'refund_cancel', category: 'refund', label: '취소·해지 요청·방법', re: [/취소/, /해지/, /철회/, /탈퇴/] },
  // 가격
  { key: 'price_discount', category: 'price', label: '할인·쿠폰·이벤트', re: [/할인/, /쿠폰/, /이벤트/, /프로모션/, /적립/, /포인트/, /무료/] },
  { key: 'price_payment', category: 'price', label: '결제 수단·영수증', re: [/결제/, /카드/, /계좌/, /이체/, /입금/, /무통장/, /할부/, /영수증/, /세금\s*계산서/] },
  { key: 'price_amount', category: 'price', label: '가격·비용이 얼마인지', re: [/얼마(?!나)/, /가격/, /비용/, /금액/, /요금/, /수강료/, /이용료/, /견적/, /단가/, /[0-9,]+\s*(원|만\s*원)/] },
  // 일정
  { key: 'schedule_delivery', category: 'schedule', label: '배송·도착 시기', re: [/배송/, /택배/, /도착/, /발송/, /출고/, /송장/] },
  { key: 'schedule_hours', category: 'schedule', label: '영업·운영 시간', re: [/영업\s*시간/, /운영\s*시간/, /몇\s*시\s*(까지|부터|에\s*(열|닫|끝))/, /휴무/, /쉬는\s*날/, /공휴일/, /주말에도?/, /오픈/, /문\s*(열|닫)/] },
  { key: 'schedule_change', category: 'schedule', label: '예약·일정 변경', re: [/변경/, /연기/, /미루/, /바꾸|바꿀|바꿔/, /옮기|옮길|옮겨/, /당기|당길|당겨/] },
  { key: 'schedule_when', category: 'schedule', label: '일정·날짜가 언제인지', re: [/언제/, /일정/, /날짜/, /몇\s*시/, /며칠/, /얼마나\s*걸리/, /소요/, /개강/, /시작일?/, /기간/, /요일/, /마감일?/] },
  // 신청 방법
  { key: 'apply_how', category: 'apply', label: '신청·등록 방법', re: [/신청/, /등록/, /접수/, /가입/, /수강\s*하(고|려)/, /어떻게\s*(하|해|신청|등록)/, /방법/, /절차/] },
  { key: 'apply_reserve', category: 'apply', label: '예약 방법·가능 여부', re: [/예약/, /자리\s*(가|는)?\s*(있|남)/, /정원/, /대기/, /가능\s*(한가요|할까요|한지|해요|합니까)/] },
  { key: 'apply_docs', category: 'apply', label: '필요한 서류·준비물', re: [/서류/, /준비물/, /제출/, /증빙/, /신분증/, /양식/] },
  { key: 'apply_eligibility', category: 'apply', label: '대상·자격 조건', re: [/자격/, /조건/, /대상/, /나이/, /초보/, /처음인데/, /누구나/] },
  { key: 'apply_location', category: 'apply', label: '위치·오시는 길·주차', re: [/위치/, /주소/, /어디/, /주차/, /오시는\s*길/, /찾아\s*가/, /지점/] },
  // 기타
  { key: 'other_account', category: 'other', label: '계정·로그인·인증 문제', re: [/로그인/, /비밀\s*번호/, /인증\s*번호/, /아이디/, /계정/, /본인\s*인증/] },
  { key: 'other_contact', category: 'other', label: '전화·상담원 연결 요청', re: [/전화/, /통화/, /연락\s*(주|부탁|바랍|드릴|가능)/, /상담원/, /담당자/] },
];

export const TOPICS = TOPIC_RULES.map(({ key, label, category }) => ({ key, label, category }));
export const TOPIC_KEYS = TOPICS.map((t) => t.key);

const CATEGORY_LABEL = new Map(CATEGORIES.map((c) => [c.key, c.label]));
const TOPIC_LABEL = new Map(TOPICS.map((t) => [t.key, t.label]));
export const categoryLabel = (key) => CATEGORY_LABEL.get(key) || '기타';
export const topicLabel = (key) => TOPIC_LABEL.get(key) || '';

// 고르는 순서: 불만의 말투(지연·응대 불만) → 환불·취소 → 나머지는 맞은 낱말이 많은 주제.
// 불만과 환불은 놓치면 안 되므로, 다른 낱말이 더 많이 맞아도 먼저 고른다.
const PRIORITY = ['complaint', 'refund', 'price', 'schedule', 'apply', 'other'];
const tierOf = (rule) => (rule.key === 'complaint_delay' || rule.key === 'complaint_service' ? 0 : rule.category === 'refund' ? 1 : 2);

const URGENT = [/급(합니다|해요|한|하게|해서|히)/, /긴급/, /시급/, /빨리/, /빠른\s*(답|확인|처리|연락|회신)/, /(지금|오늘)\s*(당장|바로|안에|중에|중으로|까지)/, /당장/, /바로\s*(답|확인|처리|연락)/, /asap/, /서둘러/];
const COMPLAINT_TONE = TOPIC_RULES.filter((t) => t.key === 'complaint_delay' || t.key === 'complaint_service').flatMap((t) => t.re);

// ------------------------------------------------------------ 개인정보 가리기
const escapeRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const EMAIL = /[A-Za-z0-9._%+-]+\s?@\s?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/g;
const RRN = /\d{6}\s*[-–~]\s*[1-8]\d{6}/g;
const PHONES = [
  /(?:\+?82[-.\s]?)?0?1[016789][-.\s]?\d{3,4}[-.\s]?\d{4}/g, // 휴대전화
  /0\d{1,2}[-.\s)]\s?\d{3,4}[-.\s]?\d{4}/g, // 지역번호가 있는 전화
  /1[5-8]\d{2}[-.\s]?\d{4}/g, // 대표번호
];
// 한글로 읽어 적은 전화번호(공일공 ...)
const SPOKEN_PHONE = /공\s*일\s*[공일육칠팔구](?:\s*[-.]?\s*[공영일이삼사오육칠팔구]){7,8}/g;
// 계좌·카드·주문번호처럼 숫자가 7개 이상 이어지는 것(사이의 빈칸·붙임표 포함)
const LONG_NUMBER = /\d(?:[\s-]?\d){6,}/g;
const REGION = '(?:서울|부산|대구|인천|광주|대전|울산|세종|경기|강원|충북|충남|전북|전남|경북|경남|제주|충청|전라|경상)';
const ADDRESS = new RegExp(`${REGION}[가-힣]{0,5}\\s*[가-힣]{1,8}(?:시|군|구)(?:\\s*[가-힣0-9]{1,12}(?:읍|면|동|로|길|가))?(?:\\s*\\d+(?:-\\d+)?(?:번길|번지|호|층|동)?)*`, 'g');
// 지역 이름 없이 적은 도로명·동호수
const DETAIL_ADDRESS = /[가-힣0-9]{2,12}(?:로|길)\s*\d+(?:-\d+)?(?:\s*번길\s*\d+|\s*번지|(?:\s*,?\s*\d+\s*(?:동|호|층))+)|\d+\s*동\s*\d+\s*호/g;
// 스스로 이름을 밝히는 표현
const NAME_INTRO = [
  /((?:이름|성함)\s*(?:은|는|이|:)?\s*)(?!\[)[가-힣]{2,4}/g,
  /((?:예약자|신청자|입금자|주문자|수령인|받는\s*(?:분|사람))\s*(?:명)?\s*(?:은|는|이|:)?\s*)(?!이름|성함|\[)[가-힣]{2,4}/g,
  /((?:저는|전|제가|저)\s+)[가-힣]{2,4}(?=\s*(?:입니다|이에요|예요|이라고|라고|인데요|입니다만))/g,
  /[가-힣]{2,4}(?=\s*(?:이라고\s*합니다|라고\s*합니다|(?:의\s*)?(?:엄마|아빠|보호자|학부모)(?:입니다|예요|에요|인데)))/g,
];

/**
 * 개인정보로 보이는 부분을 가린 글자를 돌려준다.
 * @param {string} text
 * @param {{names?: string[]}} [options] names: 목록에 표시된 고객 이름처럼, 미리 알고 있어 가려야 할 이름
 */
export function maskPII(text, { names = [] } = {}) {
  let out = String(text ?? '').normalize('NFKC');
  for (const raw of names) {
    const name = String(raw ?? '').normalize('NFKC').trim();
    if (name.length < 2) continue;
    out = out.replace(new RegExp(escapeRe(name).replace(/\s+/g, '\\s*'), 'gi'), '[이름]');
    // 성을 뺀 이름만 부르는 경우(홍길동 → 길동)
    if (/^[가-힣]{3,4}$/.test(name)) out = out.replace(new RegExp(escapeRe(name.slice(1)), 'g'), '[이름]');
  }
  out = out.replace(EMAIL, '[이메일]').replace(RRN, '[주민번호]');
  for (const re of PHONES) out = out.replace(re, '[전화번호]');
  out = out.replace(SPOKEN_PHONE, '[전화번호]').replace(ADDRESS, '[주소]').replace(DETAIL_ADDRESS, '[주소]').replace(LONG_NUMBER, '[번호]');
  out = out.replace(NAME_INTRO[0], '$1[이름]').replace(NAME_INTRO[1], '$1[이름]').replace(NAME_INTRO[2], '$1[이름]').replace(NAME_INTRO[3], '[이름]');
  return out;
}

// ------------------------------------------------------------------ 분류
/**
 * 메시지 한 줄의 유형·주제·급함·불만 여부.
 * 결과에는 고정 라벨만 들어 있고, 받은 글자는 들어 있지 않다.
 * @returns {{category: string, topic: string|null, urgent: boolean, complaint: boolean}}
 */
export function analyzeMessage(text, options = {}) {
  const masked = maskPII(text, options)
    .replace(/\[(이름|이메일|주민번호|전화번호|번호|주소)\]/g, ' ')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
  let best = null;
  for (const rule of TOPIC_RULES) {
    const score = rule.re.reduce((n, re) => n + (re.test(masked) ? 1 : 0), 0);
    if (!score) continue;
    const cand = { rule, score, tier: tierOf(rule), rank: PRIORITY.indexOf(rule.category) };
    if (!best || cand.tier < best.tier || (cand.tier === best.tier && (score > best.score || (score === best.score && cand.rank < best.rank)))) best = cand;
  }
  const complaintTone = COMPLAINT_TONE.some((re) => re.test(masked));
  const category = best ? best.rule.category : 'other';
  return {
    category,
    topic: best ? best.rule.key : null,
    urgent: URGENT.some((re) => re.test(masked)),
    complaint: category === 'complaint' || complaintTone,
  };
}
