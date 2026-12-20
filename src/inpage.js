// 관리자센터 페이지 안에서 실행되는 코드. frame.evaluate(inPage, {...}) 로 넘기므로
// 이 함수 하나가 바깥 변수 없이 스스로 완결돼야 한다.
//
// 개인정보 원칙: 고객 이름과 대화 내용은 페이지 밖으로 내보내지 않는다.
// 밖으로 나가는 것은 줄을 구분하는 키, 시각 표기, 그리고 개수뿐이다.

export function inPage({ op, cfg, labels = [], otherLabels = [], details = false, allowOpener = true, openerSkip = 0 }) {
  const sel = cfg.selectors || {};
  const norm = (t) => (t || '').replace(/\s+/g, ' ').trim();
  const qsa = (s, root = document) => {
    try {
      return Array.from(root.querySelectorAll(s));
    } catch {
      return [];
    }
  };
  const visible = (el) => {
    if (!el || !el.isConnected) return false;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none';
  };
  const cls = (el) => (typeof el.className === 'string' ? el.className : el.getAttribute('class') || '');

  const TIME_PATTERNS = [
    /^(?:(?:오전|오후|AM|PM)\s*)?\d{1,2}:\d{2}(?::\d{2})?(?:\s*(?:AM|PM))?$/i,
    /^(?:방금|방금 전|조금 전|지금|오늘|어제|그제|그저께)$/,
    /^\d+\s*(?:초|분|시간|일)\s*전$/,
    /^(?:오늘|어제|그제|그저께)\s*(?:오전|오후)?\s*\d{1,2}:\d{2}$/,
    /^[일월화수목금토]요일$/,
    /^(?:\d{2,4}\s*[.\-/년]\s*)?\d{1,2}\s*[.\-/월]\s*\d{1,2}\s*[.일]?(?:\s*\(?[일월화수목금토]\)?(?:요일)?)?(?:\s*(?:오전|오후|AM|PM)?\s*\d{1,2}:\d{2}(?::\d{2})?)?$/i,
  ];
  const looksLikeTime = (t) => t.length <= 30 && TIME_PATTERNS.some((re) => re.test(t));

  const ROW_SEL = 'li, tr, [role="listitem"], [role="row"], [role="option"]';

  function timeLeaves(root) {
    const out = [];
    for (const el of qsa('time, span, em, div, p, td, small, strong, b', root)) {
      if (el.tagName !== 'TIME' && el.childElementCount > 0) continue;
      const t = norm(el.textContent);
      if (!t || t.length > 30) continue;
      if (el.tagName === 'TIME' || looksLikeTime(t)) out.push(el);
    }
    return out;
  }

  let rowsCache = null;
  /** 채팅 목록의 줄들을 찾는다. 설정이 없으면 "시각 표기가 들어 있는 목록 항목"을 줄로 본다. */
  function findRows() {
    if (rowsCache) return rowsCache;
    if (sel.row) return (rowsCache = { rows: qsa(sel.row).filter(visible), mode: 'config' });
    const groups = new Map();
    for (const leaf of timeLeaves(document)) {
      if (!visible(leaf)) continue;
      const row = leaf.closest(ROW_SEL);
      if (!row) continue;
      let depth = 0;
      for (let p = row; p; p = p.parentElement) depth++;
      const key = row.tagName + ':' + depth;
      if (!groups.has(key)) groups.set(key, new Set());
      groups.get(key).add(row);
    }
    let best = null;
    for (const set of groups.values()) if (!best || set.size > best.size) best = set;
    const rows = best ? Array.from(best) : [];
    rows.sort((a, b) => (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
    return (rowsCache = { rows, mode: 'auto' });
  }
  const rowSet = () => new Set(findRows().rows);
  const insideRow = (el, set) => {
    for (let p = el; p; p = p.parentElement) if (set.has(p)) return true;
    return false;
  };

  function hashKey(row) {
    // 줄 내용의 해시. 원문은 페이지 밖으로 나가지 않는다.
    let h = 0x811c9dc5;
    const t = row.textContent || '';
    for (let i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return 'h:' + (h >>> 0).toString(36) + ':' + t.length;
  }
  function rowKey(row) {
    if (sel.rowKeyAttr) {
      const holder = row.hasAttribute(sel.rowKeyAttr) ? row : row.querySelector('[' + sel.rowKeyAttr + ']');
      const v = holder && holder.getAttribute(sel.rowKeyAttr);
      if (v) return { key: 'a:' + v, mode: 'attr' };
    }
    const linkRe = new RegExp(cfg.chatLinkPattern);
    const link = [row, ...qsa('a[href]', row)].find((el) => linkRe.test(el.getAttribute('href') || ''));
    if (link) return { key: 'l:' + link.getAttribute('href').split(/[?#]/)[0], mode: 'link' };
    for (const el of [row, ...qsa('*', row).slice(0, 40)]) {
      for (const at of Array.from(el.attributes)) {
        if (!/^data-/.test(at.name) || !/(id|key)$/i.test(at.name)) continue;
        if (/test|qa|cy/i.test(at.name)) continue;
        if (at.value && at.value.length < 80 && /\d/.test(at.value)) return { key: 'd:' + at.name + '=' + at.value, mode: 'data' };
      }
    }
    return { key: hashKey(row), mode: 'hash' };
  }

  const leafSig = (leaf, row) => {
    let depth = 0;
    for (let p = leaf; p && p !== row; p = p.parentElement) depth++;
    return leaf.tagName + '|' + cls(leaf) + '|' + depth;
  };
  let commonSig;
  function commonTimeSig() {
    if (commonSig !== undefined) return commonSig;
    const freq = new Map();
    for (const row of findRows().rows) for (const leaf of timeLeaves(row)) freq.set(leafSig(leaf, row), (freq.get(leafSig(leaf, row)) || 0) + 1);
    commonSig = null;
    let top = 0;
    for (const [sig, n] of freq) if (n > top) [commonSig, top] = [sig, n];
    return commonSig;
  }

  function rowDetails(row) {
    let tEl = sel.rowTime ? row.querySelector(sel.rowTime) : null;
    if (!tEl) {
      // 고객 메시지가 우연히 "어제"나 "오후 3:00" 같은 글자일 수 있다.
      // 그래서 줄마다 같은 자리에 반복해서 나오는 요소를 시각 칸으로 본다.
      const leaves = timeLeaves(row);
      const common = commonTimeSig();
      tEl = leaves.find((e) => leafSig(e, row) === common) || leaves.find((e) => e.tagName === 'TIME') || leaves[0] || null;
    }
    const times = [];
    if (tEl) {
      for (const n of ['datetime', 'data-time', 'data-timestamp', 'data-datetime', 'data-date', 'title', 'aria-label']) {
        const v = tEl.getAttribute(n);
        if (v) times.push(norm(v));
      }
    }
    for (const at of Array.from(row.attributes)) {
      if (/time|stamp|date|-at$/i.test(at.name) && /^\d{10,13}$|^\d{4}-\d{2}-\d{2}T/.test(at.value)) times.push(at.value);
    }
    if (tEl) times.push(norm(tEl.textContent));
    const out = { times: times.filter((t) => t && t.length <= 40) };
    if (details === 'full') Object.assign(out, rowTexts(row, tEl));
    return out;
  }

  /**
   * 줄에서 고객 이름과 마지막 메시지 미리보기를 고른다. 문의 유형을 분류하는 데만 쓰고,
   * 부른 쪽에서 분류가 끝나면 버린다(저장하지 않는다).
   */
  function rowTexts(row, tEl) {
    const pick = (s) => {
      try {
        const el = s ? row.querySelector(s) : null;
        return el ? norm(el.textContent) : '';
      } catch {
        return '';
      }
    };
    let name = pick(sel.rowName);
    let text = pick(sel.rowPreview);
    if (!name || !text) {
      // 글자가 직접 들어 있는 요소만 본다. 시각 칸과 숫자만 있는 배지(읽지 않은 수)는 뺀다.
      const blocks = [];
      for (const el of qsa('*', row)) {
        if (el === tEl || (tEl && tEl.contains(el))) continue;
        const own = Array.from(el.childNodes).some((n) => n.nodeType === 3 && norm(n.nodeValue));
        if (!own || !visible(el)) continue;
        if (blocks.some((b) => b.el.contains(el))) continue;
        const t = norm(el.textContent);
        if (!t || /^[\d,+]+$/.test(t)) continue;
        blocks.push({ el, t });
      }
      if (!name && blocks.length > 1) name = blocks[0].t;
      if (!text) {
        const rest = blocks.filter((b) => b.t !== name);
        text = rest.reduce((best, b) => (b.t.length > best.length ? b.t : best), '');
      }
    }
    return { name: name.slice(0, 60), text: text.slice(0, 300) };
  }

  const re = (list) => new RegExp(list.join('|'));
  const isSelected = (el) => {
    let p = el;
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
      for (const a of ['aria-selected', 'aria-checked', 'aria-pressed', 'aria-current']) {
        const v = p.getAttribute(a);
        if (v === 'true' || v === 'page') return true;
      }
      const box = p.matches('input[type="checkbox"], input[type="radio"]') ? p : p.querySelector(':scope > input[type="checkbox"], :scope > input[type="radio"]');
      if (box && box.checked) return true;
      if (/(^|[\s_-])(active|selected|on|current|checked)([\s_-]|$)/i.test(cls(p))) return true;
    }
    return false;
  };
  const isCheckboxLike = (el) => {
    let p = el;
    for (let i = 0; i < 3 && p; i++, p = p.parentElement) {
      if (p.getAttribute('role') === 'checkbox' || p.getAttribute('role') === 'menuitemcheckbox') return true;
      if (p.matches('input[type="checkbox"]') || p.querySelector(':scope > input[type="checkbox"]')) return true;
    }
    return false;
  };
  const isDisabled = (el) => el.disabled === true || el.getAttribute('aria-disabled') === 'true' || /(^|[\s_-])disabled([\s_-]|$)/i.test(cls(el));
  const stripCount = (t) =>
    norm(t)
      .replace(/\s*[([]?\s*\d[\d,]*\+?\s*[)\]]?\s*(건|개)?$/, '')
      .trim();
  const clearTags = (name) => qsa('[' + name + ']').forEach((el) => el.removeAttribute(name));

  /** 화면 문구가 list 중 하나와 같은 요소를 찾는다. 채팅 줄 안의 요소는 건드리지 않는다. */
  function findByLabel(list, set) {
    let best = null;
    for (const el of qsa('button, a, [role], li, label, span, div, strong, em, p, option')) {
      const t = norm(el.textContent);
      if (!t || t.length > 40) continue;
      if (!list.includes(stripCount(t)) && !list.includes(t)) continue;
      if (el.tagName !== 'OPTION' && (!visible(el) || insideRow(el, set))) continue;
      if (!best || best.contains(el)) best = el;
    }
    return best;
  }

  // ---------------------------------------------------------------- state
  if (op === 'state') {
    const { rows, mode } = findRows();
    const set = new Set(rows);
    const authRe = re(cfg.extraAuthTextPatterns);
    const emptyRe = re(cfg.emptyStateTextPatterns);
    const errorRe = re(cfg.errorTextPatterns);
    const abnormalRe = cfg.abnormalTextPatterns && cfg.abnormalTextPatterns.length ? re(cfg.abnormalTextPatterns) : null;
    const shortText = (el) => {
      const t = norm(el.textContent);
      return t.length <= 80 ? t : '';
    };

    let authDialog = false;
    if (sel.authPrompt) authDialog = qsa(sel.authPrompt).some(visible);
    else {
      authDialog = qsa('[role="dialog"], [role="alertdialog"], [aria-modal="true"], dialog[open]').some(
        (d) => visible(d) && authRe.test(d.innerText || '') && !qsa(ROW_SEL, d).some((r) => set.has(r)),
      );
    }
    const chrome = qsa('h1, h2, h3, h4, [role="heading"], button, strong, p, label, span, div').filter(
      (el) => el.childElementCount === 0 && visible(el) && !insideRow(el, set),
    );
    // 메뉴나 링크에 적힌 "추가인증 설정" 같은 문구는 인증 화면이 아니다.
    const NAV = 'a, nav, [role="navigation"], [role="menu"], [role="menubar"], footer, aside';
    const authText = chrome.some((el) => !el.closest(NAV) && authRe.test(shortText(el)));
    const empty = sel.emptyState ? qsa(sel.emptyState).some(visible) : chrome.some((el) => emptyRe.test(shortText(el)));
    const error = chrome.some((el) => errorRe.test(shortText(el)));
    // 이상 접속 경고. 채팅 줄 안의 글자(고객 메시지)는 보지 않는다.
    const abnormal = Boolean(abnormalRe) && chrome.some((el) => !el.closest(NAV) && abnormalRe.test(shortText(el)));
    return { rows: rows.length, rowMode: mode, authDialog, authText, empty, error, abnormal };
  }

  // -------------------------------------------------------------- harvest
  if (op === 'harvest') {
    const { rows, mode } = findRows();
    let keys = rows.map(rowKey);
    // 키가 겹치면 그 방식은 줄을 구분하지 못하는 것이므로 내용 해시로 바꾼다.
    if (new Set(keys.map((k) => k.key)).size !== keys.length) keys = rows.map((r) => ({ key: hashKey(r), mode: 'hash' }));
    const items = rows.map((row, i) => (details ? { key: keys[i].key, ...rowDetails(row) } : { key: keys[i].key }));
    const busy = qsa('[aria-busy="true"], [class*="loading" i], [class*="spinner" i], [class*="skeleton" i]').some(visible);
    return { items, rowMode: mode, keyMode: keys.length ? keys[0].mode : 'none', busy };
  }

  // --------------------------------------------------------------- filter
  if (op === 'filter') {
    clearTags('data-kcb-target');
    clearTags('data-kcb-off');
    const set = rowSet();
    const el = findByLabel(labels, set);
    if (el && el.tagName === 'OPTION') {
      const select = el.closest('select');
      if (select) {
        select.setAttribute('data-kcb-target', '1');
        return { kind: 'select', value: el.value, selected: select.value === el.value, count: null };
      }
    }
    if (el) {
      // 여러 개를 동시에 켤 수 있는 체크박스형 필터면, 켜져 있는 다른 상태를 먼저 꺼야 한다.
      let off = 0;
      if (isCheckboxLike(el)) {
        for (const other of otherLabels) {
          const o = findByLabel(other, set);
          if (o && o !== el && isCheckboxLike(o) && isSelected(o)) o.setAttribute('data-kcb-off', String(off++));
        }
      }
      el.setAttribute('data-kcb-target', '1');
      const text = norm(el.textContent);
      const tail = text.slice(stripCount(text).length);
      const m = tail.match(/\d[\d,]*/);
      return { kind: 'click', selected: isSelected(el), count: m && !/\+/.test(tail) ? Number(m[0].replace(/,/g, '')) : null, off };
    }
    if (!allowOpener) return { kind: 'none' };
    // 필터가 드롭다운 안에 숨어 있을 수 있다. 드롭다운을 여는 버튼을 찾는다.
    // 후보: 설정한 버튼, 지금 선택된 상태의 이름이 적힌 버튼, "상담 진행 상태" 같은 이름표.
    // 다른 상태의 이름이 화면에 여러 개 보이면 그것들은 탭이나 체크박스다. 누르면 필터가 바뀌므로
    // 드롭다운 버튼으로 쓰지 않는다. 이름이 딱 하나만 보일 때만 "지금 선택된 값을 보여 주는 버튼"으로 본다.
    const shown = otherLabels.map((group) => findByLabel(group, set)).filter(Boolean);
    const trigger = shown.length === 1 && !isCheckboxLike(shown[0]) ? shown[0] : null;
    const cands = [];
    for (const c of [sel.filterOpener ? qsa(sel.filterOpener).find(visible) : null, trigger, findByLabel(cfg.filterOpenerLabels, set)]) {
      if (c && !cands.includes(c)) cands.push(c);
    }
    const opener = cands[openerSkip];
    if (!opener) return { kind: 'none' };
    opener.setAttribute('data-kcb-target', '1');
    return { kind: 'opener' };
  }

  // -------------------------------------------------------------- advance
  if (op === 'advance') {
    clearTags('data-kcb-target');
    const { rows } = findRows();
    const set = new Set(rows);
    const last = rows[rows.length - 1];
    const after = (el) => !last || Boolean(last.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING);
    let btn = null;
    if (sel.nextButton) btn = qsa(sel.nextButton).find((el) => visible(el) && !isDisabled(el)) || null;
    else {
      // 다음 페이지/더보기 버튼은 목록 뒤에 온다. 목록 앞이나 줄 안의 버튼은 누르지 않는다.
      btn =
        qsa('button, a, [role="button"]').find((el) => {
          if (!visible(el) || isDisabled(el) || insideRow(el, set) || !after(el)) return false;
          const t = norm(el.textContent);
          const a = norm(el.getAttribute('aria-label') || el.getAttribute('title') || '');
          return /^(다음|다음 페이지|더보기|더 보기)$/.test(t) || /^(다음|다음 페이지|next page|next)$/i.test(a) || el.getAttribute('rel') === 'next';
        }) || null;
    }
    if (btn) {
      btn.setAttribute('data-kcb-target', '1');
      return { kind: 'button' };
    }
    // 무한 스크롤: 목록을 감싼 스크롤 영역을 끝까지 내린다.
    let moved = false;
    let sc = last ? last.parentElement : null;
    while (sc && sc !== document.body && sc !== document.documentElement) {
      const st = getComputedStyle(sc);
      if (/(auto|scroll)/.test(st.overflowY) && sc.scrollHeight > sc.clientHeight + 1) break;
      sc = sc.parentElement;
    }
    if (sc && sc !== document.body && sc !== document.documentElement) {
      const before = sc.scrollTop;
      sc.scrollTop = sc.scrollHeight;
      moved = sc.scrollTop !== before;
    } else {
      const before = window.scrollY;
      window.scrollTo(0, document.documentElement.scrollHeight);
      moved = window.scrollY !== before;
    }
    if (last && !moved) last.scrollIntoView({ block: 'end' });
    return { kind: 'scroll', moved };
  }

  // ---------------------------------------------------------------- probe
  if (op === 'probe') {
    // 화면 구조만 남기고 글자는 가린다. 필터 이름처럼 화면 자체의 낱말만 그대로 둔다.
    const words = [
      ...Object.values(cfg.statuses).flatMap((s) => s.labels),
      ...cfg.filterOpenerLabels,
      '전체', '채팅', '상담', '목록', '필터', '검색', '다음', '이전', '더보기', '완료', '답변', '진행', '중', '상태', '라벨', '담당자', '기간',
      '정렬', '최신순', '오래된순', '추가인증', '인증', '관리자', '설정', '메뉴', '채널', '홈', '오전', '오후', '어제', '방금', '분 전', '시간 전', '일 전', '월', '일', '년', '건', '개', '총', '로그인',
    ].sort((a, b) => b.length - a.length);
    const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const vocab = new RegExp('^(?:' + words.map(esc).join('|') + '|[\\s\\d,.:()+\\-/·|>])+$');
    const mask = (t) => {
      t = norm(t);
      if (!t) return '';
      if (t.length <= 30 && vocab.test(t)) return t;
      return t.slice(0, 24).replace(/\p{L}/gu, 'x').replace(/\d/g, '0') + (t.length > 24 ? '…' : '');
    };
    const maskHref = (h) => h.split(/[?#]/)[0].replace(/[A-Za-z0-9_-]{6,}|\d+/g, ':id');
    const sig = (el) => el.tagName + '.' + (cls(el).trim().split(/\s+/)[0] || '');
    const lines = [];
    const walk = (el, depth) => {
      if (lines.length > 2500 || depth > 45) return;
      const tag = el.tagName.toLowerCase();
      if (['script', 'style', 'noscript', 'link', 'meta', 'head', 'template'].includes(tag)) return;
      let line = '  '.repeat(depth) + tag;
      const c = cls(el).trim();
      if (c) line += '.' + c.split(/\s+/).slice(0, 4).join('.');
      // 화면 코드가 정한 값이라 그대로 보여 준다.
      for (const a of ['role', 'aria-selected', 'aria-checked', 'aria-current', 'type', 'datetime']) {
        if (el.hasAttribute(a)) line += `[${a}=${el.getAttribute(a).slice(0, 30)}]`;
      }
      const data = Array.from(el.attributes).filter((a) => a.name.startsWith('data-') && !a.name.startsWith('data-kcb')).map((a) => a.name);
      if (data.length) line += '[' + data.slice(0, 4).join(',') + ']';
      if (el.hasAttribute('aria-label')) line += `[aria-label="${mask(el.getAttribute('aria-label'))}"]`;
      if (tag === 'a' && el.hasAttribute('href')) line += `[href=${maskHref(el.getAttribute('href'))}]`;
      if (tag === 'iframe') line += `[src=${maskHref(el.getAttribute('src') || '')}]`;
      if (!visible(el)) line += ' (숨김)';
      if (tag === 'svg') {
        lines.push(line);
        return;
      }
      // 이 요소에 직접 적힌 글자만 본다(자식 요소의 글자는 자식 줄에 나온다).
      const own = mask(
        Array.from(el.childNodes)
          .filter((n) => n.nodeType === Node.TEXT_NODE)
          .map((n) => n.textContent)
          .join(' '),
      );
      if (own) line += ` "${own}"`;
      lines.push(line);
      const kids = Array.from(el.children);
      for (let i = 0; i < kids.length; ) {
        let j = i;
        while (j < kids.length && sig(kids[j]) === sig(kids[i])) j++;
        // 같은 구조가 길게 반복되면(채팅 줄) 앞의 둘만 남긴다. 필터처럼 몇 개 안 되면 모두 보여 준다.
        const show = j - i > 6 ? 2 : j - i;
        for (let k = i; k < i + show; k++) walk(kids[k], depth + 1);
        if (j - i > show) lines.push('  '.repeat(depth + 1) + `… 같은 구조 ${j - i - show}개 더`);
        i = j;
      }
    };
    if (document.body) walk(document.body, 0);
    const { rows, mode } = findRows();
    return { lines, rows: rows.length, rowMode: mode };
  }

  throw new Error('unknown op: ' + op);
}
