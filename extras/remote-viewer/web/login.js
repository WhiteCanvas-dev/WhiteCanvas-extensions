// ログインの画面（パスワード）。QR コードの URL（/auth?t=...）で来たときはサーバーがそのままログインさせる
(function () {
  var t = WC.t;
  WC.applyI18n();
  var form = document.getElementById('login-form');
  var input = document.getElementById('login-password');
  var errEl = document.getElementById('login-error');

  function showError(msg) {
    errEl.hidden = false;
    errEl.textContent = msg;
  }

  // QR の URL が使えなかったとき・断られたとき（サーバーが ?e= を付けてここへ戻す）
  var e = new URLSearchParams(location.search).get('e');
  if (e === 'token') showError(t('login.tokenInvalid'));
  if (e === 'locked') showError(t('login.locked', { min: 15 }));
  // URL に残ったエラーの印を消す（再読み込みで同じ表示を出さない）
  if (e) history.replaceState(null, '', '/login');

  // QR コードの URL を貼り付けてログイン（T251）。URL の t= を取り出し、このページ（アプリ）の中で /auth へ移る。
  // ホーム画面に追加したアプリで開いていて、パスワードが無い・QR コードを読むと Safari で開いてしまうとき用
  var pasteForm = document.getElementById('paste-form');
  var pasteInput = document.getElementById('paste-url');
  var pasteErr = document.getElementById('paste-error');
  // ホーム画面のアプリで開いているときは、はじめから開いておく
  var standalone = window.navigator.standalone === true || (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches);
  if (standalone) document.getElementById('login-paste').open = true;
  pasteForm.addEventListener('submit', function (ev) {
    ev.preventDefault();
    var raw = pasteInput.value.trim();
    var token = null;
    try {
      token = new URL(raw, location.href).searchParams.get('t');
    } catch (err) {
      token = null;
    }
    // URL でなく、トークンだけを貼った（16 進の並び）ときも受け付ける
    if (!token && /^[0-9a-f]{16,}$/i.test(raw)) token = raw;
    if (!token) {
      pasteErr.hidden = false;
      pasteErr.textContent = t('login.pasteInvalid');
      return;
    }
    location.replace('/auth?t=' + encodeURIComponent(token));
  });

  form.addEventListener('submit', function (ev) {
    ev.preventDefault();
    errEl.hidden = true;
    fetch('/api/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify({ password: input.value }),
    })
      .then(function (r) {
        return r.json().catch(function () { return {}; }).then(function (body) {
          if (r.ok) {
            location.replace('/');
            return;
          }
          if (body.error === 'wrongPassword') showError(t('login.wrongPassword'));
          else if (body.error === 'locked') showError(t('login.locked', { min: Math.ceil((body.retryAfter || 60) / 60) }));
          else if (body.error === 'noPassword') showError(t('login.noPassword'));
          else showError(t('login.error'));
          input.select();
        });
      })
      .catch(function () { showError(t('login.error')); });
  });
})();
