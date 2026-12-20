// 현황판 화면에서 도는 부분: 그래프 도움말(마우스·키보드)과 "오래된 자료" 경고.
// 파일 한 장짜리 현황판에는 그대로 들어가고, 데스크톱 앱은 화면을 바꿀 때마다 bindBoard 를 부른다.
// 표시하는 값은 모두 화면을 만든 쪽이 넣어 둔 숫자와 고정 문구이고, textContent 로만 넣는다.

/* eslint-disable no-var */
function bindBoard(root) {
  var doc = root.ownerDocument || root;
  var tip = doc.getElementById('kcb-tip');
  if (!tip) {
    tip = doc.createElement('div');
    tip.id = 'kcb-tip';
    tip.className = 'tip';
    tip.setAttribute('role', 'status');
    tip.hidden = true;
    doc.body.appendChild(tip);
  }
  function el(tag, cls, text) {
    var e = doc.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function show(title, rows, x, y) {
    tip.textContent = '';
    if (title) tip.appendChild(el('div', 'tip-title', title));
    rows.forEach(function (r) {
      var row = el('div', 'tip-row');
      if (r.key) row.appendChild(el('span', 'key ' + r.key));
      row.appendChild(el('strong', '', r.value));
      if (r.name) row.appendChild(el('span', 'tip-name', r.name));
      tip.appendChild(row);
    });
    tip.hidden = false;
    var w = tip.offsetWidth;
    var h = tip.offsetHeight;
    var vw = doc.documentElement.clientWidth;
    var top = y - h - 10;
    tip.style.left = Math.min(Math.max(8, x - w / 2), Math.max(8, vw - w - 8)) + 'px';
    tip.style.top = (top < 8 ? y + 18 : top) + 'px';
  }
  function hide() {
    tip.hidden = true;
  }
  function each(selector, fn) {
    Array.prototype.forEach.call(root.querySelectorAll(selector), function (node) {
      if (node.__kcbBound) return;
      node.__kcbBound = true;
      fn(node);
    });
  }

  // 막대·칸·비율: 표시 하나가 곧 대상이다.
  each('[data-tip]', function (mark) {
    var d = JSON.parse(mark.getAttribute('data-tip'));
    function at() {
      var r = (mark.querySelector('[data-mark]') || mark).getBoundingClientRect();
      show(d.t, d.rows, r.left + r.width / 2, r.top);
    }
    mark.addEventListener('pointerenter', at);
    mark.addEventListener('pointerleave', hide);
    mark.addEventListener('focus', at);
    mark.addEventListener('blur', hide);
  });

  // 선 그래프: 가장 가까운 날짜를 찾아 세로선과 그날의 값을 모두 보여 준다.
  each('[data-trend]', function (plot) {
    var pts = JSON.parse(plot.getAttribute('data-trend'));
    var names = JSON.parse(plot.getAttribute('data-series'));
    var hair = plot.querySelector('.hair');
    var cur = pts.length - 1;
    function at(i) {
      cur = i;
      var p = pts[i];
      var r = plot.getBoundingClientRect();
      hair.style.left = p.x + '%';
      hair.hidden = false;
      show(
        p.label,
        p.v.map(function (v, k) {
          return { key: 's' + (k + 1), value: v + '건', name: names[k] };
        }),
        r.left + (r.width * p.x) / 100,
        r.top,
      );
    }
    function off() {
      hair.hidden = true;
      hide();
    }
    plot.addEventListener('pointermove', function (e) {
      var r = plot.getBoundingClientRect();
      var x = ((e.clientX - r.left) / r.width) * 100;
      var best = 0;
      for (var i = 1; i < pts.length; i++) if (Math.abs(pts[i].x - x) < Math.abs(pts[best].x - x)) best = i;
      at(best);
    });
    plot.addEventListener('pointerleave', off);
    plot.addEventListener('focus', function () {
      at(cur);
    });
    plot.addEventListener('blur', off);
    plot.addEventListener('keydown', function (e) {
      if (e.key === 'ArrowLeft' && cur > 0) at(cur - 1);
      else if (e.key === 'ArrowRight' && cur < pts.length - 1) at(cur + 1);
      else return;
      e.preventDefault();
    });
  });

  // 수집한 지 오래됐으면 경고를 띄운다. 화면을 열어 둔 채 시간이 지나도 갱신된다.
  var win = doc.defaultView;
  if (win.__kcbStaleTimer) win.clearInterval(win.__kcbStaleTimer);
  function tick() {
    var time = doc.querySelector('[data-collected]');
    var stale = doc.querySelector('[data-stale]');
    if (!time) {
      if (stale) stale.hidden = true;
      return;
    }
    var limit = Number(time.getAttribute('data-stale-minutes')) || 120;
    var mins = Math.max(0, Math.floor((Date.now() - new Date(time.getAttribute('datetime')).getTime()) / 60000));
    var text = mins < 1 ? '방금' : mins < 60 ? mins + '분 전' : mins < 1440 ? Math.floor(mins / 60) + '시간 전' : Math.floor(mins / 1440) + '일 전';
    var age = doc.querySelector('[data-age]');
    if (age) age.textContent = '(' + text + ')';
    if (stale) {
      stale.hidden = mins <= limit;
      var st = stale.querySelector('[data-stale-text]');
      if (st) st.textContent = '마지막 수집이 ' + text + '입니다. 지금 상태와 다를 수 있으니 다시 수집해 주세요.';
    }
  }
  tick();
  win.__kcbStaleTimer = win.setInterval(tick, 30000);
}
