// =====================================================================
//  Rxalign girişi, lisans ve klinik ayrımı (Firebase Authentication + Firestore)
//
//  Giriş: Google (önerilen) ya da e-posta/şifre (yönetici tarafından açılmış klinik hesapları).
//  Google ile ilk girişte seçim: yeni klinik (deneme başlar, kişi sahip olur) ya da mevcut kliniğe katılma
//  isteği (kliniğin ana e-postası; sahip Ayarlar > Ekibim'den onaylar, js/team.js).
//  Hesap kaydı: rxalign_users/<uid> { email, name, clinicId, role, status, joinEmail, createdAt, lastSeenAt }.
//  Klinik kaydı: rxalign_clinics/<clinicId> { name, ownerUid, ownerEmail, plan, status, expiresAt, maxDevices,
//  devices }. Lisans ve cihaz sınırı kliniğe aittir. Kurallar (firestore.rules) veriyi bunlara bağlar: yalnız kendi
//  kliniğinin formları, süresi dolan klinik yalnız okur.
//  Ayarlar: rxalign_config/app { trialDays, signup: open|approval|closed, defaultDevices }.
//
//  Yükleme sırası: firebase-app-compat, firebase-auth-compat, firebase-firestore-compat,
//  firebase-config.js, js/auth.js. app.js'e bağımlı değildir (eski/ sayfalarında da çalışır).
//  Yönetim sayfası bu dosyadan önce window.RX_AUTH_ADMIN = true koyar: hesap kaydı aranmaz.
//
//  Kullanım: [data-rx-account] içine hesap e-postası yazılır, [data-rx-signout] tıklanınca çıkış.
//  window.RxAuth: { ready(), user(), account(), clinicId(), formsQuery(), settingsRef(name), readOnly(), isOwner(),
//                   blockWrite(), licenseLine(), signOut(), openInIds(), idsProtocolUrl(), extensionSend() }
// =====================================================================

(function () {
    'use strict';
    if (typeof firebase === 'undefined' || !firebase.auth) {
        console.warn('Rxalign girişi: firebase-auth-compat yüklenmemiş.');
        return;
    }
    var auth;
    try { auth = firebase.auth(); } catch (e) { console.error('Rxalign girişi başlatılamadı:', e); return; }
    try { auth.languageCode = 'tr'; } catch (e) { /* yoksay */ }

    var ADMIN_MODE = !!window.RX_AUTH_ADMIN;
    var GATE_ID = 'rxAuthGate';
    var DAY = 24 * 60 * 60 * 1000;
    var SEEN_EVERY = 6 * 60 * 60 * 1000; // son görülme / tarayıcı kaydı en sık 6 saatte bir yazılır
    var sawSignedOut = false;
    var account = null; // { user, member, clinicId, readOnly, plan, expiresAt }
    var resolveReady;
    var ready = new Promise(function (resolve) { resolveReady = resolve; });

    function store() { return firebase.firestore(); }
    function ts() { return firebase.firestore.FieldValue.serverTimestamp(); }

    var MESSAGES = {
        'auth/invalid-email': 'E-posta adresi geçersiz.',
        'auth/user-not-found': 'Bu e-posta ile hesap bulunamadı.',
        'auth/wrong-password': 'Şifre hatalı.',
        'auth/invalid-credential': 'E-posta ya da şifre hatalı.',
        'auth/invalid-login-credentials': 'E-posta ya da şifre hatalı.',
        'auth/user-disabled': 'Bu hesap kapatılmış. Klinik yöneticisine başvurun.',
        'auth/too-many-requests': 'Çok fazla deneme yapıldı; birkaç dakika sonra yeniden deneyin.',
        'auth/network-request-failed': 'Sunucuya ulaşılamadı; internet bağlantısını kontrol edin.',
        'auth/missing-password': 'Şifre boş.',
        'auth/operation-not-allowed': 'Bu giriş yolu Firebase konsolunda açılmamış.',
        'auth/admin-restricted-operation': 'Yeni hesap açma şu an kapalı.',
        'auth/unauthorized-domain': 'Bu adres Firebase girişinde yetkili alan adı olarak tanımlı değil.',
        'auth/popup-blocked': 'Tarayıcı giriş penceresini engelledi; açılır pencerelere izin verip yeniden deneyin.',
        'auth/account-exists-with-different-credential': 'Bu e-posta başka bir giriş yoluyla kayıtlı; e-posta ve şifreyle girin.',
        'auth/configuration-not-found': 'Firebase Authentication bu projede henüz açılmamış (konsol > Authentication > Get started).'
    };
    function describe(error) {
        return (error && MESSAGES[error.code]) || (error && error.message) || 'Giriş yapılamadı.';
    }
    function esc(s) {
        return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
            return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
    }

    function injectStyle() {
        if (document.getElementById('rxAuthStyle')) return;
        var style = document.createElement('style');
        style.id = 'rxAuthStyle';
        style.textContent = [
            '#rxAuthGate{position:fixed;inset:0;z-index:9500;display:flex;align-items:center;justify-content:center;padding:16px;',
            'background:rgba(23,26,33,0.72);backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);font-family:var(--font,system-ui,-apple-system,"Segoe UI",sans-serif);}',
            '#rxAuthGate .rx-auth-card{width:100%;max-width:400px;padding:28px;background:var(--surface,#fff);color:var(--text,#2A2F3A);',
            'border-radius:var(--r-panel,18px);box-shadow:0 24px 60px -20px rgba(0,0,0,0.5);display:flex;flex-direction:column;gap:14px;box-sizing:border-box;}',
            '#rxAuthGate h2{margin:0;font-size:20px;font-weight:800;letter-spacing:-0.02em;}',
            '#rxAuthGate p{margin:0;font-size:14px;color:var(--muted,#6B7280);line-height:1.5;}',
            '#rxAuthGate ul{margin:0;padding-left:18px;font-size:13px;color:var(--muted,#6B7280);line-height:1.6;}',
            '#rxAuthGate label{display:block;font-size:13px;font-weight:600;margin-bottom:6px;}',
            '#rxAuthGate input{width:100%;box-sizing:border-box;height:44px;padding:0 12px;font-size:15px;font-family:inherit;color:inherit;',
            'background:var(--surface,#fff);border:1px solid var(--line,#D9D7D0);border-radius:10px;}',
            '#rxAuthGate input:focus{outline:2px solid var(--accent-from,#E8524C);outline-offset:1px;}',
            '#rxAuthGate .rx-auth-error{font-size:13px;font-weight:600;color:var(--coral-text,#B3261E);min-height:18px;}',
            '#rxAuthGate .rx-auth-error:empty{min-height:0;}',
            '#rxAuthGate .rx-auth-info{font-size:13px;font-weight:600;color:var(--ok,#1a7f37);}',
            '#rxAuthGate .rx-auth-actions{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-top:4px;flex-wrap:wrap;}',
            '#rxAuthGate button{height:44px;padding:0 18px;border-radius:12px;border:1px solid transparent;font:inherit;font-size:14px;font-weight:700;cursor:pointer;}',
            '#rxAuthGate .rx-auth-submit{background:linear-gradient(180deg,var(--accent-from,#E8524C),var(--accent-to,#D63B36));color:#fff;flex:1;}',
            '#rxAuthGate .rx-auth-submit[disabled],#rxAuthGate .rx-auth-google[disabled]{opacity:0.6;cursor:default;}',
            '#rxAuthGate .rx-auth-google{display:flex;align-items:center;justify-content:center;gap:10px;width:100%;background:var(--surface,#fff);',
            'color:var(--text,#2A2F3A);border-color:var(--line,#D9D7D0);}',
            '#rxAuthGate .rx-auth-google:hover{border-color:var(--muted,#6B7280);}',
            '#rxAuthGate .rx-auth-secondary{background:transparent;color:var(--text,#2A2F3A);border-color:var(--line,#D9D7D0);}',
            '#rxAuthGate .rx-auth-link{background:transparent;color:var(--muted,#6B7280);padding:0 6px;height:auto;font-weight:600;font-size:13px;text-decoration:underline;}',
            '#rxAuthGate .rx-auth-sep{display:flex;align-items:center;gap:10px;font-size:12px;color:var(--muted,#6B7280);}',
            '#rxAuthGate .rx-auth-sep::before,#rxAuthGate .rx-auth-sep::after{content:"";flex:1;height:1px;background:var(--line,#D9D7D0);}',
            '#rxAuthGate .rx-auth-foot{font-size:12px;color:var(--muted,#6B7280);display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;}',
            '#rxAuthGate .rx-auth-foot a{color:inherit;}',
            '#rxAuthGate [hidden]{display:none !important;}',
            '#rxAuthGate .rx-choice{display:flex;flex-direction:column;gap:10px;}',
            '#rxAuthGate .rx-choice-btn{height:auto;display:flex;flex-direction:column;align-items:flex-start;gap:4px;text-align:left;padding:14px 16px;',
            'background:var(--surface,#fff);color:var(--text,#2A2F3A);border:1px solid var(--line,#D9D7D0);border-radius:14px;}',
            '#rxAuthGate .rx-choice-btn:hover:not([disabled]){border-color:var(--accent-from,#E8524C);}',
            '#rxAuthGate .rx-choice-btn[disabled]{opacity:0.55;cursor:default;}',
            '#rxAuthGate .rx-choice-btn span{font-size:13px;font-weight:500;color:var(--muted,#6B7280);line-height:1.45;}',
            '#rxLicenseBadge{position:fixed;left:12px;bottom:12px;z-index:9000;padding:6px 12px;border-radius:999px;font:600 12px/1.4 var(--font,system-ui,sans-serif);',
            'background:var(--surface,#fff);color:var(--text,#2A2F3A);border:1px solid var(--line,#D9D7D0);box-shadow:0 6px 18px -10px rgba(0,0,0,0.4);cursor:default;}',
            '#rxLicenseBadge.rx-expired{background:#FDECEA;color:#B3261E;border-color:#F5C2BE;}',
            '@media print{#rxLicenseBadge{display:none;}}'
        ].join('');
        document.head.appendChild(style);
    }

    function mountGate(html) {
        injectStyle();
        var gate = document.getElementById(GATE_ID);
        if (!gate) {
            gate = document.createElement('div');
            gate.id = GATE_ID;
            var attach = function () { (document.body || document.documentElement).appendChild(gate); };
            if (document.body) attach(); else document.addEventListener('DOMContentLoaded', attach);
        }
        gate.innerHTML = html;
        return gate;
    }

    var GOOGLE_ICON = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C36.9 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

    // ---- Giriş ekranı ----
    function showSignIn() {
        var gate = mountGate(
            '<form class="rx-auth-card" role="dialog" aria-modal="true" aria-labelledby="rxAuthTitle" autocomplete="on">' +
            '<h2 id="rxAuthTitle">' + (ADMIN_MODE ? 'Rxalign yönetimi' : 'Rxalign girişi') + '</h2>' +
            '<p>' + (ADMIN_MODE
                ? 'Yönetici Google hesabınızla giriş yapın.'
                : 'Google hesabınızla giriş yapın. İlk girişte yeni klinik açabilir ya da kliniğinize katılabilirsiniz. Oturum bu tarayıcıda açık kalır.') + '</p>' +
            '<button type="button" class="rx-auth-google" id="rxAuthGoogle">' + GOOGLE_ICON + '<span>Google ile giriş yap</span></button>' +
            '<div class="rx-auth-error" id="rxAuthError" role="alert"></div>' +
            (ADMIN_MODE ? '' :
                '<div class="rx-auth-sep">ya da</div>' +
                '<button type="button" class="rx-auth-link" id="rxAuthShowPassword">Klinik hesabıyla (e-posta ve şifre) giriş</button>' +
                '<div id="rxAuthPasswordBox" hidden>' +
                '<div style="margin-bottom:12px"><label for="rxAuthEmail">E-posta</label><input id="rxAuthEmail" name="email" type="email" inputmode="email" autocomplete="username"></div>' +
                '<div><label for="rxAuthPassword">Şifre</label><input id="rxAuthPassword" name="password" type="password" autocomplete="current-password"></div>' +
                '<div class="rx-auth-actions" style="margin-top:12px">' +
                '<button type="button" class="rx-auth-link" id="rxAuthReset">Şifremi unuttum</button>' +
                '<button type="submit" class="rx-auth-submit" id="rxAuthSubmit">Giriş yap</button>' +
                '</div></div>') +
            '<div class="rx-auth-foot"><span>Hasta bilgileri yalnız kliniğinizin hesabında tutulur.</span>' +
            (ADMIN_MODE ? '<a href="/">Uygulamaya dön</a>' : '<a href="/admin.html">Yönetim</a>') + '</div>' +
            '</form>');

        var error = gate.querySelector('#rxAuthError');
        var google = gate.querySelector('#rxAuthGoogle');
        function fail(err) {
            error.className = 'rx-auth-error';
            error.textContent = describe(err);
        }

        google.addEventListener('click', function () {
            error.textContent = '';
            google.disabled = true;
            var provider = new firebase.auth.GoogleAuthProvider();
            provider.setCustomParameters({ prompt: 'select_account' });
            auth.signInWithPopup(provider).catch(function (err) {
                if (err && err.code === 'auth/popup-blocked') return auth.signInWithRedirect(provider);
                throw err;
            }).catch(function (err) {
                google.disabled = false;
                if (err && (err.code === 'auth/popup-closed-by-user' || err.code === 'auth/cancelled-popup-request')) return;
                fail(err);
            });
        });

        if (ADMIN_MODE) return;

        var form = gate.querySelector('form');
        var box = gate.querySelector('#rxAuthPasswordBox');
        var showPassword = gate.querySelector('#rxAuthShowPassword');
        var email = gate.querySelector('#rxAuthEmail');
        var password = gate.querySelector('#rxAuthPassword');
        var submit = gate.querySelector('#rxAuthSubmit');
        var reset = gate.querySelector('#rxAuthReset');
        var lastEmail = '';
        try { lastEmail = localStorage.getItem('rx_auth_last_email') || ''; } catch (e) { /* yoksay */ }
        email.value = lastEmail;

        function openPasswordBox() {
            box.hidden = false;
            showPassword.hidden = true;
            setTimeout(function () { (email.value ? password : email).focus(); }, 30);
        }
        showPassword.addEventListener('click', openPasswordBox);
        // Daha önce e-posta/şifreyle girilmiş tarayıcıda (klinik bilgisayarları) şifre alanı açık gelir.
        if (lastEmail) openPasswordBox();

        form.addEventListener('submit', function (e) {
            e.preventDefault();
            if (box.hidden) return;
            error.className = 'rx-auth-error';
            error.textContent = '';
            submit.disabled = true;
            submit.textContent = 'Giriş yapılıyor…';
            var address = email.value.trim();
            auth.signInWithEmailAndPassword(address, password.value).then(function () {
                try { localStorage.setItem('rx_auth_last_email', address); } catch (err) { /* yoksay */ }
                submit.textContent = 'Açılıyor…';
                // onAuthStateChanged sayfayı yeniler; ilk okumalar giriş olmadan başarısız olduğundan temiz başlangıç gerekir.
            }).catch(function (err) {
                fail(err);
                submit.disabled = false;
                submit.textContent = 'Giriş yap';
                password.focus();
                password.select();
            });
        });

        reset.addEventListener('click', function () {
            var address = email.value.trim();
            error.className = 'rx-auth-error';
            if (!address) {
                error.textContent = 'Önce e-posta adresinizi yazın.';
                email.focus();
                return;
            }
            reset.disabled = true;
            auth.sendPasswordResetEmail(address).then(function () {
                error.className = 'rx-auth-info';
                error.textContent = 'Şifre sıfırlama bağlantısı ' + address + ' adresine gönderildi.';
            }).catch(function (err) {
                fail(err);
            }).then(function () { reset.disabled = false; });
        });
    }

    // ---- Bilgi ekranları (giriş yapılmış ama uygulama açılamıyor) ----
    function showNotice(title, bodyHtml, opts) {
        opts = opts || {};
        var user = auth.currentUser;
        var gate = mountGate(
            '<div class="rx-auth-card" role="dialog" aria-modal="true" aria-labelledby="rxAuthTitle">' +
            '<h2 id="rxAuthTitle">' + esc(title) + '</h2>' + bodyHtml +
            (user ? '<p style="font-size:13px">Giriş yapılan hesap: <strong>' + esc(user.email || user.uid) + '</strong></p>' : '') +
            '<div class="rx-auth-error" id="rxAuthError" role="alert"></div>' +
            '<div class="rx-auth-actions">' +
            (opts.extra ? '<button type="button" class="rx-auth-link" id="rxAuthExtra">' + esc(opts.extra.label) + '</button>' : '') +
            (opts.retry ? '<button type="button" class="rx-auth-secondary" id="rxAuthRetry">Yeniden dene</button>' : '') +
            '<button type="button" class="rx-auth-submit" id="rxAuthOut">Başka hesapla gir</button>' +
            '</div></div>');
        gate.querySelector('#rxAuthOut').addEventListener('click', function () { signOut(); });
        var retry = gate.querySelector('#rxAuthRetry');
        if (retry) retry.addEventListener('click', function () { location.reload(); });
        var extra = gate.querySelector('#rxAuthExtra');
        if (extra) extra.addEventListener('click', function () {
            extra.disabled = true;
            Promise.resolve().then(opts.extra.run).catch(function (err) {
                extra.disabled = false;
                gate.querySelector('#rxAuthError').textContent = describe(err);
            });
        });
    }

    function hideGate() {
        var gate = document.getElementById(GATE_ID);
        if (gate) gate.remove();
    }

    function fillAccount(user) {
        var apply = function () {
            var nodes = document.querySelectorAll('[data-rx-account]');
            for (var i = 0; i < nodes.length; i++) nodes[i].textContent = user ? (user.email || user.uid) : '';
            var buttons = document.querySelectorAll('[data-rx-signout]');
            for (var j = 0; j < buttons.length; j++) {
                if (buttons[j].dataset.rxBound) continue;
                buttons[j].dataset.rxBound = '1';
                buttons[j].addEventListener('click', function (e) { e.preventDefault(); signOut(); });
            }
        };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', apply); else apply();
    }

    function signOut() {
        var tellExtension = extensionSend({ type: 'rx-auth-clear' }).catch(function () { /* eklenti yok */ });
        return tellExtension.then(function () { return auth.signOut(); }).then(function () { location.reload(); });
    }

    // ---- Hesap kaydı, klinik, lisans, cihaz sınırı ----
    function millis(t) {
        if (!t) return null;
        if (typeof t.toMillis === 'function') return t.toMillis();
        if (typeof t.seconds === 'number') return t.seconds * 1000;
        return null;
    }

    function signInProvider(user) {
        return user.getIdTokenResult().then(function (r) {
            return (r && r.signInProvider) || (r && r.claims && r.claims.firebase && r.claims.firebase.sign_in_provider) || '';
        });
    }

    function usersRef(uid) { return store().collection('rxalign_users').doc(uid); }
    function clinicsRef(cid) { return store().collection('rxalign_clinics').doc(cid); }

    // Google ile ilk giriş: yeni klinik mi, var olan kliniğe katılma mı?
    function showChoice(user, cfg) {
        var signupOpen = !!cfg && (cfg.signup === 'open' || cfg.signup === 'approval');
        var days = cfg && Number(cfg.trialDays) || 14;
        var suggested = user.displayName ? 'Dr. ' + user.displayName.replace(/^Dr\.?\s*/i, '') : '';
        var gate = mountGate(
            '<div class="rx-auth-card" role="dialog" aria-modal="true" aria-labelledby="rxAuthTitle">' +
            '<h2 id="rxAuthTitle">Rxalign\'a hoş geldiniz</h2>' +
            '<p>Giriş yapılan hesap: <strong>' + esc(user.email || '') + '</strong>. Nasıl devam etmek istersiniz?</p>' +
            '<div class="rx-choice">' +
            '<button type="button" class="rx-choice-btn" data-choice="new"' + (signupOpen ? '' : ' disabled') + '>' +
            '<strong>Yeni klinik oluştur</strong><span>' + (signupOpen
                ? 'Kayıtlarınız bu hesapta tutulur. ' + days + ' günlük deneme başlar' + (cfg.signup === 'approval' ? ' (onaydan sonra)' : '') + '.'
                : 'Yeni klinik kaydı şu an kapalı.') + '</span></button>' +
            '<button type="button" class="rx-choice-btn" data-choice="join"><strong>Mevcut kliniğe katıl</strong>' +
            '<span>Kliniğinizin kayıtlarını görmek için. Klinik sahibi onaylayınca açılır.</span></button>' +
            '</div>' +
            '<form id="rxChoiceNew" hidden><label for="rxClinicName">Klinik adı</label>' +
            '<input id="rxClinicName" maxlength="120" value="' + esc(suggested) + '" placeholder="ör. Dr. Ayşe Yılmaz Ortodonti">' +
            '<div class="rx-auth-actions" style="margin-top:12px"><button type="button" class="rx-auth-link" data-back>Geri</button>' +
            '<button type="submit" class="rx-auth-submit">Kliniği oluştur</button></div></form>' +
            '<form id="rxChoiceJoin" hidden><label for="rxJoinEmail">Kliniğin ana e-posta adresi</label>' +
            '<input id="rxJoinEmail" type="email" inputmode="email" maxlength="200" placeholder="kliniğin Rxalign hesabı">' +
            '<p style="font-size:12px;margin-top:6px">Kliniğin Rxalign\'a giriş yaptığı hesabın e-postası. Klinik sahibi Ayarlar &gt; Ekibim\'den onaylar.</p>' +
            '<div class="rx-auth-actions" style="margin-top:12px"><button type="button" class="rx-auth-link" data-back>Geri</button>' +
            '<button type="submit" class="rx-auth-submit">İstek gönder</button></div></form>' +
            '<div class="rx-auth-error" id="rxAuthError" role="alert"></div>' +
            '<div class="rx-auth-foot"><button type="button" class="rx-auth-link" id="rxAuthOut" style="padding:0">Başka hesapla gir</button></div>' +
            '</div>');
        var error = gate.querySelector('#rxAuthError');
        var choice = gate.querySelector('.rx-choice');
        var formNew = gate.querySelector('#rxChoiceNew');
        var formJoin = gate.querySelector('#rxChoiceJoin');
        function show(which) {
            error.textContent = '';
            choice.hidden = !!which;
            formNew.hidden = which !== 'new';
            formJoin.hidden = which !== 'join';
            var input = which === 'new' ? formNew.querySelector('input') : which === 'join' ? formJoin.querySelector('input') : null;
            if (input) setTimeout(function () { input.focus(); }, 30);
        }
        gate.querySelectorAll('[data-choice]').forEach(function (b) {
            b.addEventListener('click', function () { show(b.dataset.choice); });
        });
        gate.querySelectorAll('[data-back]').forEach(function (b) { b.addEventListener('click', function () { show(null); }); });
        gate.querySelector('#rxAuthOut').addEventListener('click', function () { signOut(); });
        function busy(form, on) {
            var b = form.querySelector('[type=submit]');
            b.disabled = on;
        }

        formNew.addEventListener('submit', function (e) {
            e.preventDefault();
            var name = formNew.querySelector('input').value.trim();
            if (name.length < 2) { error.textContent = 'Klinik adını yazın.'; return; }
            busy(formNew, true);
            var uid = user.uid;
            var batch = store().batch();
            batch.set(usersRef(uid), {
                email: user.email || '', name: user.displayName || '', clinicId: uid, role: 'owner',
                status: cfg.signup === 'approval' ? 'pending' : 'active', createdAt: ts(), lastSeenAt: ts()
            });
            batch.set(clinicsRef(uid), {
                name: name.slice(0, 120), ownerUid: uid, ownerEmail: user.email || '', plan: 'trial', status: 'active',
                // Kural üst sınırı istek anı + trialDays; bilgisayar saati ileride olabilir diye bir saat pay bırakılır.
                expiresAt: firebase.firestore.Timestamp.fromMillis(Date.now() + days * DAY - 60 * 60 * 1000),
                maxDevices: Number(cfg.defaultDevices) || 0, devices: {}, createdAt: ts()
            });
            batch.commit().then(function () { admit(user); }, function (err) {
                busy(formNew, false);
                error.textContent = 'Klinik oluşturulamadı: ' + describe(err);
            });
        });

        formJoin.addEventListener('submit', function (e) {
            e.preventDefault();
            var target = formJoin.querySelector('input').value.trim().toLowerCase();
            if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(target)) { error.textContent = 'Geçerli bir e-posta adresi yazın.'; return; }
            if (target === String(user.email || '').toLowerCase()) { error.textContent = 'Kendi e-postanızı değil, kliniğin ana e-postasını yazın.'; return; }
            busy(formJoin, true);
            usersRef(user.uid).set({
                email: user.email || '', name: user.displayName || '', clinicId: '', role: 'member', status: 'pending',
                joinEmail: target, createdAt: ts(), lastSeenAt: ts()
            }).then(function () { admit(user); }, function (err) {
                busy(formJoin, false);
                error.textContent = 'İstek gönderilemedi: ' + describe(err);
            });
        });
    }

    // Kaydı olmayan hesap: Google ile girildiyse seçim ekranı, değilse bilgi.
    function enroll(user) {
        return signInProvider(user).then(function (provider) {
            if (provider !== 'google.com') {
                showNotice('Bu hesap bir kliniğe bağlı değil',
                    '<p>Hesap kaydı bulunamadı. Google ile giriş yapmayı deneyin ya da klinik yöneticisine başvurun.</p>');
                return;
            }
            return store().collection('rxalign_config').doc('app').get().then(function (snap) {
                showChoice(user, snap.exists ? (snap.data() || {}) : null);
            }, function () { showChoice(user, null); });
        });
    }

    function deviceId() {
        var id = '';
        try { id = localStorage.getItem('rx_device_id') || ''; } catch (e) { /* yoksay */ }
        if (!/^[a-f0-9]{16,40}$/.test(id)) {
            var bytes = new Uint8Array(12);
            (window.crypto || window.msCrypto).getRandomValues(bytes);
            id = Array.prototype.map.call(bytes, function (b) { return ('0' + b.toString(16)).slice(-2); }).join('');
            try { localStorage.setItem('rx_device_id', id); } catch (e) { /* yoksay */ }
        }
        return id;
    }

    function deviceName() {
        var ua = navigator.userAgent || '';
        var browser = /Edg\//.test(ua) ? 'Edge' : /OPR\//.test(ua) ? 'Opera' : /Firefox\//.test(ua) ? 'Firefox'
            : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Tarayıcı';
        var os = /Windows/.test(ua) ? 'Windows' : /Android/.test(ua) ? 'Android' : /iPhone|iPad/.test(ua) ? 'iOS'
            : /Mac OS X/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : '';
        return os ? browser + ' · ' + os : browser;
    }

    // Tarayıcıyı kliniğin cihaz listesine kaydeder (sınır kliniğe ait). false: sınır dolu, ekran gösterildi.
    // Klinik kaydı yoksa (eski klinik) ya da yazma başarısızsa (ör. ağ) uygulama yine açılır.
    function registerDevice(user, cid, clinic, exists) {
        if (!exists) return Promise.resolve(true);
        var id = deviceId();
        var devices = clinic.devices || {};
        var max = Number(clinic.maxDevices) || 0; // 0 = sınırsız
        var known = Object.prototype.hasOwnProperty.call(devices, id);
        var used = Object.keys(devices);
        if (!known && max > 0 && used.length >= max) {
            var list = used.map(function (k) {
                var d = devices[k] || {};
                var at = millis(d.at);
                return '<li>' + esc(d.name || 'Tarayıcı') + (d.email ? ' · ' + esc(d.email) : '') +
                    (at ? ' · son ' + new Date(at).toLocaleDateString('tr-TR') : '') + '</li>';
            }).join('');
            showNotice('Kliniğin cihaz sınırı doldu',
                '<p>' + esc(clinic.name || 'Bu klinik') + ' en fazla ' + max + ' tarayıcıda açılabilir. Kayıtlı tarayıcılar:</p><ul>' + list + '</ul>' +
                '<p>Klinik sahibi Ayarlar &gt; Ekibim\'den kullanılmayan bir tarayıcıyı çıkarabilir. Tarayıcı verisini silmek yeni tarayıcı sayılır.</p>',
                { retry: true });
            return Promise.resolve(false);
        }
        var seenKey = 'rx_seen_' + user.uid;
        var last = 0;
        try { last = Number(localStorage.getItem(seenKey)) || 0; } catch (e) { /* yoksay */ }
        if (known && Date.now() - last < SEEN_EVERY) return Promise.resolve(true);
        var update = {};
        update['devices.' + id] = { name: deviceName(), uid: user.uid, email: user.email || '', at: ts() };
        return Promise.all([
            clinicsRef(cid).update(update),
            usersRef(user.uid).update({ lastSeenAt: ts() })
        ]).then(function () {
            try { localStorage.setItem(seenKey, String(Date.now())); } catch (e) { /* yoksay */ }
            return true;
        }, function (err) {
            console.warn('Rxalign: cihaz kaydı yazılamadı:', err && err.message);
            return true;
        });
    }

    function showBadge(info) {
        if (!info.expiresAt) return;
        var left = Math.ceil((info.expiresAt - Date.now()) / DAY);
        var apply = function () {
            injectStyle();
            var badge = document.getElementById('rxLicenseBadge');
            if (!badge) {
                badge = document.createElement('div');
                badge.id = 'rxLicenseBadge';
                document.body.appendChild(badge);
            }
            var until = new Date(info.expiresAt).toLocaleDateString('tr-TR');
            if (info.readOnly) {
                badge.className = 'rx-expired';
                badge.textContent = (info.plan === 'trial' ? 'Deneme süresi doldu' : 'Lisans süresi doldu') + ' · yalnız okuma';
                badge.title = until + ' tarihinde sona erdi. Kayıtları görebilir ve PDF alabilirsiniz; yeni form kaydedilemez.';
            } else {
                badge.className = '';
                badge.textContent = (info.plan === 'trial' ? 'Deneme' : 'Lisans') + ' · ' + left + ' gün kaldı';
                badge.title = until + ' tarihine kadar geçerli.';
            }
        };
        if (document.body) apply(); else document.addEventListener('DOMContentLoaded', apply);
    }

    // Klinik kaydı: { exists, data } ya da null (klinik kapatılmış, ekran gösterildi).
    // Okuma reddedilirse iki durum var: klinik kapatılmış (sürüm 2 kuralları) ya da sürüm 1 kuralları hâlâ yayında
    // (rxalign_clinics'e kural yok). Ayırmak için kliniğin bir formu denenir: okunuyorsa kayıtsız klinik gibi devam edilir.
    function readClinic(cid) {
        return clinicsRef(cid).get().then(function (snap) {
            return { exists: snap.exists, data: snap.exists ? (snap.data() || {}) : {} };
        }, function (err) {
            if (!err || err.code !== 'permission-denied') throw err;
            return store().collection('invisalign_forms').where('clinicId', '==', cid).limit(1).get().then(function () {
                return { exists: false, data: {} };
            }, function () {
                showNotice('Kliniğin erişimi kapatıldı', '<p>Bu kliniğin Rxalign erişimi kapatılmış. Yeniden açılması için iletişime geçin.</p>');
                return null;
            });
        });
    }

    function admit(user) {
        if (ADMIN_MODE) {
            hideGate();
            fillAccount(user);
            account = { user: user, member: null, clinic: null, clinicId: null, role: null, readOnly: true, plan: null, expiresAt: null };
            resolveReady(account);
            return;
        }
        var ref = usersRef(user.uid);
        ref.get().then(function (snap) {
            if (!snap.exists) return enroll(user);
            var member = snap.data();
            var status = member.status || 'active';
            if (status === 'pending' && !member.clinicId && member.joinEmail) {
                showNotice('Katılma isteğiniz gönderildi',
                    '<p><strong>' + esc(member.joinEmail) + '</strong> hesabının kliniğine katılma isteğiniz bekliyor. ' +
                    'Klinik sahibi Ayarlar &gt; Ekibim\'den onaylayınca bu hesapla kliniğin kayıtları açılır.</p>' +
                    '<p>Onaydan sonra "Yeniden dene"ye basın. Yanlış adres yazdıysanız isteği geri çekip yeniden seçebilirsiniz.</p>',
                    { retry: true, extra: { label: 'İsteği geri çek', run: function () {
                        return ref.delete().then(function () { location.reload(); });
                    } } });
                return;
            }
            if (status === 'pending') {
                showNotice('Hesabınız onay bekliyor',
                    '<p>Kaydınız alındı. Onaylandığında Rxalign bu hesapla açılacak; onaydan sonra "Yeniden dene"ye basın.</p>',
                    { retry: true });
                return;
            }
            if (status !== 'active') {
                showNotice('Erişim kapatıldı', '<p>Bu hesabın Rxalign erişimi kapatılmış. Yeniden açılması için iletişime geçin.</p>');
                return;
            }
            if (!member.clinicId) {
                showNotice('Bu hesap bir kliniğe bağlı değil', '<p>Hesap kaydında klinik bilgisi yok. Yöneticiye başvurun.</p>');
                return;
            }
            var cid = member.clinicId;
            return readClinic(cid).then(function (found) {
                if (!found) return;
                var clinic = found.data;
                return registerDevice(user, cid, clinic, found.exists).then(function (ok) {
                    if (!ok) return;
                    var expiresAt = millis(clinic.expiresAt);
                    account = {
                        user: user,
                        member: member,
                        clinic: found.exists ? clinic : null,
                        clinicId: cid,
                        clinicName: clinic.name || '',
                        role: member.role || 'owner',
                        plan: clinic.plan || '',
                        expiresAt: expiresAt,
                        readOnly: expiresAt !== null && expiresAt <= Date.now()
                    };
                    hideGate();
                    fillAccount(user);
                    showBadge(account);
                    resolveReady(account);
                    syncExtension(user);
                });
            });
        }).catch(function (err) {
            console.error('Rxalign hesap kaydı okunamadı:', err);
            showNotice('Hesap bilgisi okunamadı',
                '<p>' + esc(describe(err)) + '</p><p>İnternet bağlantısını kontrol edip yeniden deneyin.</p>', { retry: true });
        });
    }

    // ---- IDS Yardımcısı köprüsü ----
    // Eklenti (manifest externally_connectable) bu siteden ileti kabul eder. Giriş yapılmış oturumun yenileme
    // anahtarı eklentiye aktarılır; böylece eklentiye ayrıca giriş gerekmez. Arşivdeki "IDS'te aç" düğmesi de
    // bu kanaldan geçer. Eklenti yoksa window.chrome.runtime tanımsızdır; sessizce geçilir.
    var EXTENSION_ID = 'bgepiaaakgecaoehcgjakjcoaejcoiip';
    var NO_EXTENSION = 'IDS Yardımcısı bu tarayıcıda bulunamadı. Eklentinin kurulu olduğu Chrome\'da deneyin.';
    // Eklenti bu tarayıcıda yok (ya da yanıt vermiyor): hata nesnesine noExtension işareti konur; openInIds bu durumda
    // rxalign-ids:// bağlantısına düşer.
    function missingError(text) {
        var e = new Error(text || NO_EXTENSION);
        e.noExtension = true;
        return e;
    }

    function extensionSend(message) {
        return new Promise(function (resolve, reject) {
            var rt = window.chrome && window.chrome.runtime;
            if (!rt || typeof rt.sendMessage !== 'function') return reject(missingError());
            try {
                rt.sendMessage(EXTENSION_ID, message, function (reply) {
                    var err = rt.lastError;
                    if (err) {
                        var text = String(err.message || '');
                        return reject(/Receiving end|Could not establish|Invalid extension/i.test(text)
                            ? missingError('IDS Yardımcısı yanıt vermedi; eklentinin kurulu ve en az 0.35.0 sürümünde olması gerekir.')
                            : new Error(text));
                    }
                    if (!reply || !reply.ok) return reject(new Error(reply && reply.error ? reply.error : 'IDS Yardımcısı yanıt vermedi.'));
                    resolve(reply);
                });
            } catch (e) {
                reject(missingError());
            }
        });
    }

    var extensionSynced = false;
    function syncExtension(user) {
        if (extensionSynced || !user || !user.refreshToken) return;
        extensionSynced = true;
        user.getIdToken().then(function (idToken) {
            return extensionSend({
                type: 'rx-auth-set',
                email: user.email || '',
                uid: user.uid,
                clinicId: account && account.clinicId || '',
                refreshToken: user.refreshToken,
                idToken: idToken,
                expiresAt: Date.now() + 50 * 60 * 1000
            });
        }).then(function () {
            console.log('Rxalign oturumu IDS Yardımcısı\'na aktarıldı.');
        }).catch(function (e) {
            if (e && !e.noExtension) console.warn('IDS Yardımcısı oturum aktarımı:', e.message);
        });
    }

    // Arşivdeki "IDS'te aç": yeni hasta kaydı IDS Yeni hasta sayfasını, refinement kaydı hastanın dosyasını
    // (IDS numarası biliniyorsa) ya da hasta listesini açar. Çözülen değer: 'new' | 'file' | 'list' | 'other'.
    // Eklenti bu tarayıcıda yoksa (ör. site Edge'de, eklenti Chrome'da) rxalign-ids:// bağlantısı çağrılır: kurulum
    // dosyasının ya da güncelleyicinin Windows'a kaydettiği bağlantı türü, eklentinin kurulu olduğu tarayıcıyı ids-ac.html
    // köprü sayfasıyla açar ve istek oradan eklentiye gider ('other'). Bağlantı türü kayıtlı değilse hiçbir şey olmaz.
    function idsProtocolUrl(form, kind) {
        var q = function (v) { return encodeURIComponent(String(v || '').slice(0, 80)); };
        return 'rxalign-ids://open?k=' + kind + '&id=' + q(form.id) + '&a=' + q(form.hasta_adi) + '&s=' + q(form.hasta_soyadi) +
            '&m=' + q(form.hasta_mi) + '&t=' + q(form.form_turu);
    }

    function openInIds(form) {
        var kind = form && form.form_turu === 'refinement' ? 'refinement' : 'new';
        return extensionSend({
            type: 'rx-open',
            kind: kind,
            record: {
                id: form.id,
                hasta_adi: form.hasta_adi || '',
                hasta_soyadi: form.hasta_soyadi || '',
                hasta_mi: form.hasta_mi || '',
                form_turu: form.form_turu || ''
            }
        }).then(function (reply) { return reply.opened; }, function (error) {
            if (!error || !error.noExtension) throw error;
            window.location.assign(idsProtocolUrl(form, kind));
            return 'other';
        });
    }

    // Yalnız yerel geliştirmede: ?rxdemo=choice seçim ekranını sahte hesapla gösterir (yazma yapılamaz, giriş yok).
    if (/^(localhost|127\.0\.0\.1)$/.test(location.hostname) && /[?&]rxdemo=choice\b/.test(location.search)) {
        var demoUser = { uid: 'demo', email: 'hekim@example.com', displayName: 'Ayşe Yılmaz' };
        var showDemo = function () { showChoice(demoUser, { signup: 'open', trialDays: 14, defaultDevices: 5 }); };
        if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', showDemo); else showDemo();
        return;
    }

    auth.onAuthStateChanged(function (user) {
        if (user) {
            if (sawSignedOut) { location.reload(); return; }
            admit(user);
        } else {
            sawSignedOut = true;
            showSignIn();
        }
    }, function (err) {
        console.error('Rxalign girişi durumu okunamadı:', err);
        showSignIn();
    });

    // ---- Klinik kapsamlı Firestore erişimi ----
    // Kurallar her formda clinicId == hesabın kliniği şartını arar; liste sorguları da bu süzgeçle yapılmak zorunda.
    function clinicId() { return ready.then(function (a) { return a.clinicId; }); }

    function formsQuery() {
        return clinicId().then(function (cid) {
            return store().collection('invisalign_forms').where('clinicId', '==', cid);
        });
    }

    // Klinik ayar belgesi: rxalign_settings/<ad>_<clinicId> (ör. ui_fgo, form_defaults_fgo)
    function settingsRef(name) {
        return clinicId().then(function (cid) {
            return store().collection('rxalign_settings').doc(name + '_' + cid);
        });
    }

    window.RxAuth = {
        ready: function () { return ready; },
        user: function () { return auth.currentUser; },
        clinicId: clinicId,
        formsQuery: formsQuery,
        settingsRef: settingsRef,
        readOnly: function () { return !!(account && account.readOnly); },
        isOwner: function () { return !!(account && account.role === 'owner'); },
        // Süresi dolan hesapta yazma öncesi: true dönerse uyarı gösterildi, işlem yapılmamalı.
        blockWrite: function () {
            if (!(account && account.readOnly)) return false;
            alert((account.plan === 'trial' ? 'Deneme süreniz doldu.' : 'Lisans süreniz doldu.') +
                ' Kayıtları görebilir ve PDF alabilirsiniz, ancak yeni kayıt ya da değişiklik yapılamaz.');
            return true;
        },
        account: function () { return account; },
        licenseLine: function () {
            var u = auth.currentUser;
            return 'Rxalign · Licensed to ' + (u && (u.email || u.uid) || '');
        },
        signOut: signOut,
        openInIds: openInIds,
        idsProtocolUrl: idsProtocolUrl,
        extensionSend: extensionSend
    };
})();
