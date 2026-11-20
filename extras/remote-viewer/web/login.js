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
