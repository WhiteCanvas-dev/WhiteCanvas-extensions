// remote-viewer の専用タブ（sandbox iframe の中で動く。spec-08 §8.3h）。
// 外とのやり取りは wcPage.call でこの Extension の provides（plugins/main.js）を呼ぶだけ。
// inline の onclick は CSP で動かないので、イベントは addEventListener で付ける。

(function () {
  var t = wcPage.t;
  var esc = wcPage.escapeHtml;
  var $ = function (id) { return document.getElementById(id); };

  var state = null; // remoteViewer.state の戻り値
  var selectedUrl = null; // QR に出している接続先
  var busy = false; // 保存などの処理が残っている間 true（時々の読み直しを止める）
  var pending = 0;
  var queue = Promise.resolve();

  function applyI18n() {
    document.querySelectorAll('[data-i18n]').forEach(function (el) {
      el.textContent = t(el.getAttribute('data-i18n'));
    });
    $('ms-pw').placeholder = t('remoteViewer.password.placeholder');
    $('ms-exclude').placeholder = t('remoteViewer.config.excludeTagsPlaceholder');
    wcPage.setTitle(t('remoteViewer.title'));
  }

  // Native のエラー（"RPC エラー: {...message...}" の形で届く）から、訳のあるコードを取り出す
  function errorText(e) {
    var s = String(e && e.message ? e.message : e);
    var m = /(passwordTooShort|portInUse|bindFailed|secrets)/.exec(s);
    if (m) {
      var key = 'remoteViewer.error.' + m[1];
      var tr = t(key);
      if (tr !== key) return tr;
    }
    return s;
  }

  function formatDate(ms) {
    if (!ms) return '—';
    return new Date(Number(ms)).toLocaleString(wcPage.locale === 'en' ? 'en-US' : 'ja-JP', {
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
    });
  }

  function render() {
    if (!state) return;
    var c = state.config;
    var st = state.status || {};
    $('ms-enabled').checked = !!c.enabled;
    $('ms-lan').checked = !!c.lan;
    $('ms-port').value = c.port;
    $('ms-write').checked = !!c.allowWrite;
    $('ms-days').value = c.sessionDays;
    $('ms-maxedge').value = c.maxEdge;
    $('ms-exclude').value = (c.excludeTags || []).join(', ');
    renderTranscode(c);

    // 状態
    var badge = $('ms-badge');
    badge.className = 'ms-badge ' + (st.running ? 'ms-badge--on' : 'ms-badge--off');
    badge.textContent = st.running ? (st.lan ? t('remoteViewer.status.runningLan') : t('remoteViewer.status.runningLocal')) : t('remoteViewer.status.stopped');
    // LAN に公開しているのに、Windows でネットワークが「パブリック」になっている（ファイアウォールで止められやすい）
    var pub = st.running && st.lan && st.publicNetworks && st.publicNetworks.length ? st.publicNetworks : null;
    $('ms-public').hidden = !pub;
    if (pub) $('ms-public').textContent = t('remoteViewer.connect.publicNetwork', { names: pub.join(', ') });
    var err = $('ms-error');
    if (st.error) {
      err.hidden = false;
      err.textContent = errorText(st.error);
    } else {
      err.hidden = true;
    }

    // ソース（何も選ばなければすべて）
    var chosen = c.libraryIds || [];
    $('ms-sources').innerHTML = (state.sources || [])
      .map(function (s) {
        var checked = chosen.indexOf(s.libraryId) >= 0 ? ' checked' : '';
        return '<label class="ms-source"><input type="checkbox" value="' + esc(s.libraryId) + '"' + checked + ' /> ' +
          '<span>' + esc(s.name) + '</span> <small class="ms-hint">' + esc(s.path || '') + '</small></label>';
      })
      .join('');

    // パスワード
    $('ms-pw-state').textContent = state.auth && state.auth.hasPassword ? t('remoteViewer.password.isSet') : t('remoteViewer.password.notSet');
    $('ms-pw-clear').hidden = !(state.auth && state.auth.hasPassword);

    renderConnect();
    renderSessions();
  }

  function renderConnect() {
    var st = state.status || {};
    var urls = st.running ? st.urls || [] : [];
    $('ms-connect-off').hidden = urls.length > 0;
    $('ms-connect-on').hidden = urls.length === 0;
    if (!urls.length) return;
    // 既定は LAN の先頭（スマホで読むため）。無ければこの PC の URL
    var urlList = urls.map(function (u) { return u.url; });
    if (!selectedUrl || urlList.indexOf(selectedUrl) < 0) {
      var lan = urls.filter(function (u) { return u.kind === 'lan'; })[0];
      selectedUrl = (lan || urls[0]).url;
    }
    $('ms-urls').innerHTML = urls
      .map(function (u) {
        var checked = u.url === selectedUrl ? ' checked' : '';
        var kind = u.kind === 'lan' ? t('remoteViewer.connect.kindLan') : t('remoteViewer.connect.kindLocal');
        return '<label class="ms-url"><input type="radio" name="ms-url" value="' + esc(u.url) + '"' + checked + ' /> ' +
          '<code>' + esc(u.url) + '</code> <small class="ms-hint">' + esc(kind) + '</small></label>';
      })
      .join('');
    if (st.lan && urls.filter(function (u) { return u.kind === 'lan'; }).length === 0) {
      $('ms-urls').insertAdjacentHTML('beforeend', '<p class="ms-hint">' + esc(t('remoteViewer.connect.noLanAddress')) + '</p>');
    }
    loadQr();
  }

  function loadQr() {
    var url = selectedUrl;
    wcPage.call('remoteViewer.loginUrl', { url: url }).then(function (r) {
      if (url !== selectedUrl) return;
      // QR コードの SVG は Native が作ったもの（文字列から組み立てた図形だけ）
      $('ms-qr').innerHTML = r.svg;
      $('ms-login-url').value = r.url;
    }).catch(function (e) {
      $('ms-qr').textContent = errorText(e);
    });
  }

  function renderSessions() {
    var list = state.sessions || [];
    $('ms-sessions-empty').hidden = list.length > 0;
    $('ms-sessions-table').hidden = list.length === 0;
    $('ms-revoke-all').hidden = list.length < 2;
    $('ms-sessions').innerHTML = list
      .slice()
      .sort(function (a, b) { return b.lastSeen - a.lastSeen; })
      .map(function (s) {
        var method = s.method === 'password' ? t('remoteViewer.sessions.byPassword') : t('remoteViewer.sessions.byQr');
        return '<tr><td>' + esc(s.label) + '</td><td>' + esc(method) + '</td><td>' + esc(formatDate(s.lastSeen)) + '</td>' +
          '<td><button type="button" class="ms-btn ms-btn--small" data-revoke="' + esc(s.id) + '">' + esc(t('remoteViewer.sessions.revoke')) + '</button></td></tr>';
      })
      .join('');
  }

  function readForm() {
    var ids = [];
    document.querySelectorAll('#ms-sources input[type=checkbox]').forEach(function (el) {
      if (el.checked) ids.push(el.value);
    });
    return {
      enabled: $('ms-enabled').checked,
      lan: $('ms-lan').checked,
      port: Number($('ms-port').value),
      allowWrite: $('ms-write').checked,
      sessionDays: Number($('ms-days').value),
      maxEdge: Number($('ms-maxedge').value),
      libraryIds: ids,
      excludeTags: $('ms-exclude').value.split(/[,、\n]/).map(function (s) { return s.trim(); }).filter(Boolean),
      transcode: $('ms-tc-target').value,
      transcodeMaxHeight: Number($('ms-tc-height').value),
      transcodeQuality: $('ms-tc-quality').value,
      transcodeEncoder: $('ms-tc-encoder').value,
      transcodeCacheGb: Number($('ms-tc-cache').value),
    };
  }

  // 頼みごとは捨てずに順番に処理する。以前は処理中に押した操作を捨てていて、「待ち受けをオン」の保存の最中に
  // 押した「LAN に公開する」の保存が消え、保存が終わると画面も保存済みの値（LAN はオフ）に描き直されていた。
  // 設定は押した時点のフォームの値で頼む（呼び出し側で readForm() してから渡す）
  function run(api, params, after) {
    pending++;
    busy = true;
    document.body.classList.add('ms-busy');
    var p = queue
      .then(function () { return wcPage.call(api, params || {}); })
      .then(function (s) {
        state = s;
        render();
        if (after) after();
      })
      .catch(function (e) {
        var err = $('ms-error');
        err.hidden = false;
        err.textContent = errorText(e);
        throw e;
      })
      .finally(function () {
        pending--;
        if (pending === 0) {
          busy = false;
          document.body.classList.remove('ms-busy');
        }
      });
    queue = p.catch(function () {});
    return p;
  }

  var ENCODER_NAMES = ['h264_nvenc', 'h264_amf', 'h264_mf_hw', 'h264_mf'];
  function encoderLabel(name) {
    var key = 'remoteViewer.encoder.' + name;
    var s = t(key);
    return s === key ? name : s;
  }

  // 動画の変換（T241）。エンコーダーの一覧は、この PC で使えるもの（本体が試して覚えている）と「自動」
  function renderTranscode(c) {
    $('ms-tc-target').value = c.transcode;
    $('ms-tc-height').value = String(c.transcodeMaxHeight);
    $('ms-tc-quality').value = c.transcodeQuality;
    $('ms-tc-cache').value = c.transcodeCacheGb;
    var avail = (state.encoders && state.encoders.available) || [];
    var opts = ['auto'].concat(ENCODER_NAMES.filter(function (n) { return avail.indexOf(n) >= 0; }));
    // 保存してあるエンコーダーが今は使えないときも、選んだままに見せる（自動で使えるものに替わる）
    if (opts.indexOf(c.transcodeEncoder) < 0) opts.push(c.transcodeEncoder);
    $('ms-tc-encoder').innerHTML = opts.map(function (n) {
      var label = n === 'auto' ? t('remoteViewer.transcode.encoderAuto') : encoderLabel(n);
      if (n !== 'auto' && avail.indexOf(n) < 0) label += ' — ' + t('remoteViewer.transcode.encoderMissing');
      return '<option value="' + esc(n) + '">' + esc(label) + '</option>';
    }).join('');
    $('ms-tc-encoder').value = c.transcodeEncoder;
    $('ms-tc-available').textContent = avail.length
      ? avail.map(encoderLabel).join(wcPage.locale === 'en' ? ', ' : '、')
      : t('remoteViewer.transcode.noEncoder');
  }

  function flashSaved() {
    var el = $('ms-saved');
    el.hidden = false;
    setTimeout(function () { el.hidden = true; }, 2000);
  }

  function bind() {
    $('ms-save').addEventListener('click', function () {
      run('remoteViewer.saveConfig', { config: readForm() }, flashSaved).catch(function () {});
    });
    // チェックはすぐ反映する（保存ボタンを探させない）。数字と文字の欄は「保存して反映する」で
    ['ms-enabled', 'ms-lan', 'ms-write'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        run('remoteViewer.saveConfig', { config: readForm() }).catch(function () {});
      });
    });
    // 選ぶ欄もすぐ反映する（数字の欄は「保存して反映する」で）
    ['ms-tc-target', 'ms-tc-height', 'ms-tc-quality', 'ms-tc-encoder'].forEach(function (id) {
      $(id).addEventListener('change', function () {
        run('remoteViewer.saveConfig', { config: readForm() }).catch(function () {});
      });
    });
    $('ms-tc-redetect').addEventListener('click', function () {
      run('remoteViewer.redetectEncoders').catch(function () {});
    });
    $('ms-sources').addEventListener('change', function () {
      run('remoteViewer.saveConfig', { config: readForm() }).catch(function () {});
    });
    $('ms-urls').addEventListener('change', function (e) {
      if (e.target && e.target.name === 'ms-url') {
        selectedUrl = e.target.value;
        loadQr();
      }
    });
    $('ms-login-url').addEventListener('focus', function () { this.select(); });
    $('ms-regen').addEventListener('click', function () {
      run('remoteViewer.regenerateToken').catch(function () {});
    });
    $('ms-pw-set').addEventListener('click', function () {
      var pw = $('ms-pw').value;
      var errEl = $('ms-pw-error');
      errEl.hidden = true;
      run('remoteViewer.setPassword', { password: pw }, function () { $('ms-pw').value = ''; flashSaved(); })
        .catch(function (e) {
          errEl.hidden = false;
          errEl.textContent = errorText(e);
        });
    });
    $('ms-pw-clear').addEventListener('click', function () {
      run('remoteViewer.clearPassword').catch(function () {});
    });
    $('ms-sessions').addEventListener('click', function (e) {
      var id = e.target && e.target.getAttribute && e.target.getAttribute('data-revoke');
      if (id) run('remoteViewer.revokeSession', { id: id }).catch(function () {});
    });
    $('ms-revoke-all').addEventListener('click', function () {
      run('remoteViewer.revokeAll').catch(function () {});
    });
  }

  applyI18n();
  bind();
  run('remoteViewer.state').catch(function () {});
  // ログイン中の機器・状態を見えている間だけ時々読み直す
  setInterval(function () {
    if (!document.hidden && !busy) {
      wcPage.call('remoteViewer.state').then(function (s) {
        state = s;
        renderSessions();
      }).catch(function () {});
    }
  }, 15000);
})();
