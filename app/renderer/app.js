// 앱 화면(창) 쪽 코드. 화면 본문은 메인 프로세스가 만든 HTML 을 그대로 넣고,
// 여기서는 메뉴 이동, 버튼, 알림, 로그인 화면 자리 맞추기만 한다.
/* global kcb, bindBoard */
(function () {
  var screenEl = document.getElementById('screen');
  var noticesEl = document.getElementById('notices');
  var panel = document.getElementById('login-panel');
  var host = document.getElementById('view-host');
  var view = { screen: 'dashboard', period: 'week' };
  var status = null;
  var lastSig = '';
  var pendingRender = false;
  var seq = 0;

  var NEED = {
    login: '카카오 로그인이 필요합니다. 로그인 화면에서 직접 로그인해 주세요.',
    extra_auth: '관리자 추가인증이 필요합니다. 로그인 화면에서 직접 인증해 주세요.',
  };

  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  function editing() {
    var a = document.activeElement;
    return Boolean(a && screenEl.contains(a) && a.matches('input:not([type="radio"]), textarea') && a.form && formDirty(a.form));
  }
  function formDirty(form) {
    return Array.prototype.some.call(form.elements, function (i) {
      return i.name && i.type !== 'hidden' && i.value !== i.defaultValue;
    });
  }

  function render(keepScroll) {
    if (editing()) {
      pendingRender = true;
      return Promise.resolve();
    }
    pendingRender = false;
    var mine = ++seq;
    var content = screenEl.parentElement;
    var top = content.scrollTop;
    return kcb.view(view).then(function (r) {
      if (mine !== seq || !r) return;
      view.screen = r.screen;
      view.period = r.period;
      screenEl.innerHTML = r.html;
      bindBoard(screenEl);
      content.scrollTop = keepScroll ? top : 0;
      Array.prototype.forEach.call(document.querySelectorAll('.tab'), function (t) {
        if (t.getAttribute('data-nav') === view.screen) t.setAttribute('aria-current', 'page');
        else t.removeAttribute('aria-current');
      });
      document.body.setAttribute('data-screen', view.screen);
    });
  }

  function banner(tone, title, text, button) {
    var b = el('div', 'banner ' + tone);
    b.setAttribute('role', tone === 'critical' ? 'alert' : 'status');
    var body = el('div');
    body.appendChild(el('strong', '', title));
    if (text) body.appendChild(el('span', '', text));
    b.appendChild(body);
    if (button) {
      var btn = el('button', 'btn', button.label);
      btn.type = 'button';
      if (button.act) btn.setAttribute('data-act', button.act);
      if (button.nav) btn.setAttribute('data-nav', button.nav);
      b.appendChild(btn);
    }
    return b;
  }

  function ago(iso) {
    var mins = Math.max(0, Math.floor((Date.now() - new Date(iso).getTime()) / 60000));
    return mins < 1 ? '방금' : mins < 60 ? mins + '분 전' : mins < 1440 ? Math.floor(mins / 60) + '시간 전' : Math.floor(mins / 1440) + '일 전';
  }

  function applyStatus(s) {
    status = s;
    document.getElementById('channel-name').textContent = s.channel ? s.channel.name || '이름 없는 채널' : '채널 없음';

    var login = document.getElementById('login-state');
    login.textContent = '';
    if (s.login === 'ok') {
      login.appendChild(el('span', 'good', '✓ '));
      login.appendChild(document.createTextNode('로그인됨'));
    } else if (s.login === 'needed') {
      login.appendChild(el('span', 'badge warning', s.loginKind === 'extra_auth' ? '! 추가인증 필요' : '! 로그인 필요'));
    } else {
      login.appendChild(el('span', 'muted', '로그인 확인 전'));
    }
    document.getElementById('quota').textContent = '오늘 수집 ' + s.quota.used + '/' + s.quota.limit + '회';

    var btn = document.getElementById('collect');
    var note = document.getElementById('collect-note');
    var why = '';
    if (!s.channel) why = '설정에서 채널을 먼저 추가해 주세요.';
    else if (s.paused) why = '이상 접속 경고로 멈춰 있습니다.';
    else if (s.quota.used >= s.quota.limit) why = '오늘 횟수를 모두 썼습니다.';
    btn.disabled = Boolean(why) || s.collecting || s.viewShown;
    btn.textContent = s.collecting ? '수집 중…' : '지금 수집';
    note.textContent = why || (s.lastCollectedAt ? '마지막 수집 ' + ago(s.lastCollectedAt) : '아직 수집하지 않았습니다.');

    noticesEl.textContent = '';
    if (s.paused) noticesEl.appendChild(banner('critical', '✕ 수집이 멈춰 있습니다', '관리자센터가 이상 접속 경고를 표시했습니다. 계정 상태를 직접 확인한 뒤 설정에서 다시 허용할 수 있습니다.', { label: '설정 보기', nav: 'settings' }));
    if (s.collecting) noticesEl.appendChild(banner('info', '수집 중입니다', s.progress[s.progress.length - 1] || '', { label: '취소', act: 'cancel' }));
    if (s.login === 'needed' && !s.viewShown && !s.collecting) noticesEl.appendChild(banner('warning', '! ' + (s.loginKind === 'extra_auth' ? '관리자 추가인증 필요' : '로그인 필요'), NEED[s.loginKind] || NEED.login, { label: '로그인 화면 열기', act: 'login-open' }));
    if (s.notice && !(s.login === 'needed' && s.notice.text === NEED[s.loginKind])) {
      noticesEl.appendChild(banner(s.notice.tone, s.notice.tone === 'critical' ? '✕ 확인이 필요합니다' : s.notice.tone === 'warning' ? '! 알림' : '알림', s.notice.text, { label: '닫기', act: 'notice-dismiss' }));
    }

    // 로그인 화면
    var hint = document.getElementById('login-hint');
    if (s.paused) hint.textContent = '이상 접속 경고가 표시됐습니다. 안내를 직접 확인해 주세요. 앱은 아무것도 누르지 않습니다.';
    else if (s.blockedHost) hint.textContent = '카카오 밖의 주소(' + s.blockedHost + ')로는 이동하지 않습니다.';
    else if (s.loginKind === 'extra_auth') hint.textContent = '카카오톡이나 문자로 온 인증을 직접 완료해 주세요. 끝나면 이 화면은 자동으로 닫힙니다.';
    else hint.textContent = '직접 로그인해 주세요. "로그인 상태 유지"를 켜면 다음부터 자동으로 로그인됩니다. 끝나면 이 화면은 자동으로 닫힙니다.';
    var wasHidden = panel.hidden;
    panel.hidden = !s.viewShown;
    if (s.viewShown) sendBounds();
    if (wasHidden !== panel.hidden && !panel.hidden) panel.querySelector('button').focus();

    // 화면 본문에 영향을 주는 값이 바뀌었으면 다시 그린다.
    var sig = [s.channel && s.channel.id, s.login, s.loginKind, Boolean(s.paused), s.quota.used, s.collecting, s.lastCollectedAt, s.intervalHours, s.channels.length].join('|');
    if (sig !== lastSig) {
      lastSig = sig;
      render(true);
    }
  }

  function sendBounds() {
    if (panel.hidden) return;
    var r = host.getBoundingClientRect();
    kcb.act('host-bounds', { x: r.left, y: r.top, width: r.width, height: r.height });
  }
  window.addEventListener('resize', sendBounds);

  function act(name, payload) {
    return kcb.act(name, payload).then(function (r) {
      if (r && r.ok === false && r.error) {
        var msg = screenEl.querySelector('[data-form-msg]');
        if (name === 'channel-save' && msg) {
          msg.textContent = r.error;
          msg.hidden = false;
        } else {
          noticesEl.appendChild(banner('warning', '! 알림', r.error));
        }
      }
      return r;
    });
  }

  // 지우기처럼 되돌릴 수 없는 일은 한 번 더 묻는다.
  function confirmBox(text) {
    var dlg = document.getElementById('confirm');
    document.getElementById('confirm-text').textContent = text;
    return new Promise(function (resolve) {
      function done(yes) {
        dlg.removeEventListener('close', onClose);
        yesBtn.removeEventListener('click', onYes);
        noBtn.removeEventListener('click', onNo);
        if (dlg.open) dlg.close();
        resolve(yes);
      }
      var yesBtn = dlg.querySelector('[data-confirm-yes]');
      var noBtn = dlg.querySelector('[data-confirm-no]');
      function onYes() { done(true); }
      function onNo() { done(false); }
      function onClose() { done(false); }
      yesBtn.addEventListener('click', onYes);
      noBtn.addEventListener('click', onNo);
      dlg.addEventListener('close', onClose);
      dlg.showModal();
      noBtn.focus();
    });
  }

  document.addEventListener('click', function (e) {
    var t = e.target.closest('[data-nav], [data-period], [data-act], [data-edit]');
    if (!t || t.disabled) return;
    if (t.hasAttribute('data-nav')) {
      view.screen = t.getAttribute('data-nav');
      render(false).then(function () {
        screenEl.focus();
      });
    } else if (t.hasAttribute('data-period')) {
      view.period = t.getAttribute('data-period');
      render(true).then(function () {
        var same = screenEl.querySelector('[data-period="' + view.period + '"]');
        if (same) same.focus();
      });
    } else if (t.hasAttribute('data-edit')) {
      var c = JSON.parse(t.getAttribute('data-edit'));
      var form = screenEl.querySelector('[data-form="channel"]');
      form.elements.id.value = c.id;
      form.elements.name.value = c.name || '';
      form.elements.url.value = c.url;
      form.querySelector('[data-form-title]').textContent = '채널 수정';
      form.elements.name.focus();
    } else {
      var name = t.getAttribute('data-act');
      var payload = t.getAttribute('data-payload') || undefined;
      var confirmText = t.getAttribute('data-confirm');
      if (!confirmText) act(name, payload);
      else
        confirmBox(confirmText).then(function (yes) {
          if (yes) act(name, payload);
        });
    }
  });

  document.addEventListener('change', function (e) {
    var t = e.target;
    if (t.matches && t.matches('[data-act-change]') && t.checked) act(t.getAttribute('data-act-change'), t.value);
  });

  document.addEventListener('submit', function (e) {
    var form = e.target;
    if (!form.matches('[data-form="channel"]')) return;
    e.preventDefault();
    var payload = { id: form.elements.id.value, name: form.elements.name.value, url: form.elements.url.value };
    act('channel-save', payload).then(function (r) {
      if (r && r.ok) {
        form.reset();
        if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
        render(true);
      }
    });
  });

  document.addEventListener('reset', function (e) {
    var form = e.target;
    if (!form.matches('[data-form="channel"]')) return;
    form.elements.id.value = '';
    form.querySelector('[data-form-title]').textContent = '채널 추가';
    var msg = form.querySelector('[data-form-msg]');
    msg.hidden = true;
  });

  document.addEventListener('focusout', function () {
    if (pendingRender) setTimeout(function () { if (pendingRender) render(true); }, 0);
  });

  kcb.onStatus(applyStatus);
  kcb.onChanged(function () {
    render(true);
  });
  setInterval(function () {
    if (status) applyStatus(status);
  }, 60000);

  kcb.status().then(function (s) {
    if (!s.channel) view.screen = 'settings';
    lastSig = '';
    applyStatus(s);
  });
})();
