// 채팅 목록에 보이는 "마지막 메시지 시각" 표기를 실제 시각 범위로 바꾼다.
//
// 목록은 "오후 3:21"처럼 분 단위로 보여 줄 때도 있고 "어제", "12월 18일"처럼
// 날짜만 보여 줄 때도 있다. 날짜만 있으면 정확한 시각을 알 수 없으므로
// 하나의 시각이 아니라 [start, end] 범위로 돌려준다.

const fmtCache = new Map();

function formatter(tz) {
  let f = fmtCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      weekday: 'short',
    });
    fmtCache.set(tz, f);
  }
  return f;
}

const DOW = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

/** 주어진 순간을 시간대 기준 달력 값으로 푼다. */
export function zonedParts(date, tz) {
  const out = {};
  for (const p of formatter(tz).formatToParts(date)) out[p.type] = p.value;
  return {
    y: Number(out.year),
    m: Number(out.month),
    d: Number(out.day),
    h: Number(out.hour),
    mi: Number(out.minute),
    s: Number(out.second),
    dow: DOW[out.weekday],
  };
}

function tzOffsetMs(date, tz) {
  const p = zonedParts(date, tz);
  const asUtc = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi, p.s);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** 시간대 기준 달력 값을 실제 순간으로 바꾼다. 일·월이 범위를 넘어도 된다(d=0, d=32 등). */
export function fromZoned(y, m, d, h, mi, s, tz) {
  const guess = Date.UTC(y, m - 1, d, h, mi, s);
  let t = guess - tzOffsetMs(new Date(guess), tz);
  t = guess - tzOffsetMs(new Date(t), tz);
  return new Date(t);
}

/** 시간대 기준 날짜 키 'YYYY-MM-DD'. */
export function dayKey(date, tz) {
  const p = zonedParts(date, tz);
  return `${p.y}-${String(p.m).padStart(2, '0')}-${String(p.d).padStart(2, '0')}`;
}

/** 날짜 키에 일수를 더한다. */
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d + n));
  return `${t.getUTCFullYear()}-${String(t.getUTCMonth() + 1).padStart(2, '0')}-${String(t.getUTCDate()).padStart(2, '0')}`;
}

const exact = (d) => (Number.isNaN(d.getTime()) ? null : { start: d, end: d, precision: 'exact' });

const WEEKDAYS = ['일', '월', '화', '수', '목', '금', '토'];

/**
 * @param {string} raw   화면 표기 또는 datetime 속성 값
 * @param {Date} now     수집 시각
 * @param {string} tz    IANA 시간대
 * @returns {{start: Date, end: Date, precision: 'exact'|'minute'|'hour'|'day'} | null}
 *          해석할 수 없으면 null. 시각 표기 외의 글자가 섞여 있으면 해석하지 않는다.
 */
export function parseListTime(raw, now, tz) {
  if (raw == null) return null;
  let s = String(raw).replace(/\s+/g, ' ').trim();
  if (!s || s.length > 40) return null;

  // 기계가 읽는 형식: epoch, ISO 8601
  if (/^\d{13}$/.test(s)) return exact(new Date(Number(s)));
  if (/^\d{10}$/.test(s)) return exact(new Date(Number(s) * 1000));
  const iso = s.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})?$/);
  if (iso) {
    if (iso[7]) return exact(new Date(s.replace(' ', 'T')));
    return exact(fromZoned(+iso[1], +iso[2], +iso[3], +iso[4], +iso[5], +(iso[6] || 0), tz));
  }

  const today = zonedParts(now, tz);
  const nowMs = now.getTime();

  // 상대 표기
  if (/^(방금|방금 전|지금|조금 전)$/.test(s)) return { start: now, end: now, precision: 'minute' };
  let m = s.match(/^(\d+)\s*초 전$/);
  if (m) return { start: now, end: now, precision: 'minute' };
  m = s.match(/^(\d+)\s*분 전$/);
  if (m) {
    const t = new Date(nowMs - Number(m[1]) * 60_000);
    return { start: t, end: t, precision: 'minute' };
  }
  m = s.match(/^(\d+)\s*시간 전$/);
  if (m) {
    const n = Number(m[1]);
    return { start: new Date(nowMs - (n + 1) * 3_600_000), end: new Date(nowMs - n * 3_600_000), precision: 'hour' };
  }

  // 날짜 부분 찾기 → {y, mo, d} (시간대 기준)
  let date = null;
  const take = (re) => {
    const mm = s.match(re);
    if (!mm) return null;
    s = (s.slice(0, mm.index) + ' ' + s.slice(mm.index + mm[0].length)).trim();
    return mm;
  };
  const inferYear = (mo, d) => {
    // 연도가 없으면 올해로 보고, 그 날짜가 미래면 작년으로 본다.
    const start = fromZoned(today.y, mo, d, 0, 0, 0, tz);
    return start.getTime() > nowMs ? today.y - 1 : today.y;
  };

  if ((m = take(/(\d+)\s*일 전/))) date = { y: today.y, mo: today.m, d: today.d - Number(m[1]) };
  else if ((m = take(/(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})\s*[.일]?/))) date = { y: +m[1], mo: +m[2], d: +m[3] };
  else if ((m = take(/(?<!\d)(\d{2})\s*[.\-/]\s*(\d{1,2})\s*[.\-/]\s*(\d{1,2})\.?/))) date = { y: 2000 + +m[1], mo: +m[2], d: +m[3] };
  else if ((m = take(/(\d{1,2})\s*월\s*(\d{1,2})\s*일/))) date = { y: inferYear(+m[1], +m[2]), mo: +m[1], d: +m[2] };
  else if ((m = take(/(?<![\d:])(\d{1,2})\s*[./]\s*(\d{1,2})\.?(?![\d:])/))) date = { y: inferYear(+m[1], +m[2]), mo: +m[1], d: +m[2] };
  else if ((m = take(/그저께|그제/))) date = { y: today.y, mo: today.m, d: today.d - 2 };
  else if ((m = take(/어제/))) date = { y: today.y, mo: today.m, d: today.d - 1 };
  else if ((m = take(/오늘/))) date = { y: today.y, mo: today.m, d: today.d };
  else if ((m = take(/([일월화수목금토])요일/))) {
    // 요일만 나오면 가장 가까운 지난 그 요일. 오늘과 같은 요일이면 7일 전.
    const diff = (today.dow - WEEKDAYS.indexOf(m[1]) + 7) % 7 || 7;
    date = { y: today.y, mo: today.m, d: today.d - diff };
  }
  // 날짜 뒤에 붙는 요일 표기 "(금)" 은 버린다.
  if (date) s = s.replace(/\(?[일월화수목금토]\)|[일월화수목금토]요일/, '').trim();

  if (date && (date.mo < 1 || date.mo > 12)) return null;

  // 시각 부분 찾기 → {h, mi}
  let time = null;
  if ((m = take(/(오전|오후|AM|PM)?\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?/i))) {
    time = toClock(m[1] || m[4], +m[2], +m[3]);
  } else if ((m = take(/(오전|오후)\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/))) {
    time = toClock(m[1], +m[2], +(m[3] || 0));
  }
  if (time === undefined) return null;

  // 시각 표기 말고 다른 글자가 남아 있으면 시각 칸이 아닌 것으로 본다.
  if (/[\p{L}\p{N}]/u.test(s)) return null;
  if (!date && !time) return null;

  if (date && time) {
    const t = fromZoned(date.y, date.mo, date.d, time.h, time.mi, 0, tz);
    return { start: t, end: t, precision: 'minute' };
  }
  if (time) {
    // 날짜 없이 시각만 있으면 오늘. 지금보다 뒤 시각이면 어제로 본다.
    let t = fromZoned(today.y, today.m, today.d, time.h, time.mi, 0, tz);
    if (t.getTime() > nowMs + 5 * 60_000) t = fromZoned(today.y, today.m, today.d - 1, time.h, time.mi, 0, tz);
    return { start: t, end: t, precision: 'minute' };
  }
  // 날짜만 있음: 그날 0시부터 그날 끝(또는 지금)까지.
  const start = fromZoned(date.y, date.mo, date.d, 0, 0, 0, tz);
  const dayEnd = fromZoned(date.y, date.mo, date.d + 1, 0, 0, 0, tz);
  if (start.getTime() > nowMs) return null;
  const end = new Date(Math.min(dayEnd.getTime() - 1000, nowMs));
  return { start, end, precision: 'day' };
}

function toClock(ampm, h, mi) {
  if (mi > 59) return undefined;
  const tag = (ampm || '').toUpperCase();
  if (tag === '오전' || tag === 'AM') {
    if (h < 1 || h > 12) return undefined;
    return { h: h % 12, mi };
  }
  if (tag === '오후' || tag === 'PM') {
    if (h < 1 || h > 12) return undefined;
    return { h: (h % 12) + 12, mi };
  }
  if (h > 23) return undefined;
  return { h, mi };
}
