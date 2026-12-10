// =====================================================================
//  Ayarlar > Klinik ve ekibim
//  Herkes: klinik adı, lisans durumu.
//  Klinik sahibi: kliniğin ana e-postası (katılmak isteyenler bunu yazar), bekleyen katılma istekleri
//  (onayla / reddet), ekip (üyeyi çıkar), kliniğin cihaz listesi (çıkar), klinik adını değiştirme.
//  Yetkiler firestore.rules'ta: sahip yalnız kendisine gelen istekleri ve kendi kliniğini görür/yönetir.
//  Bağımlılık: js/auth.js (RxAuth).
// =====================================================================
(function () {
    'use strict';
    if (!window.RxAuth) return;
    const DAY = 24 * 60 * 60 * 1000;
    const $ = id => document.getElementById(id);
    const store = () => firebase.firestore();
    const FieldValue = () => firebase.firestore.FieldValue;
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const millis = t => (t && typeof t.toMillis === 'function') ? t.toMillis() : (t && typeof t.seconds === 'number' ? t.seconds * 1000 : null);
    const fmtDate = ms => ms ? new Date(ms).toLocaleDateString('tr-TR') : '';
    const fmtDateTime = ms => ms ? new Date(ms).toLocaleString('tr-TR', { dateStyle: 'short', timeStyle: 'short' }) : '';
    const PLAN = { trial: 'Deneme', free: 'Ücretsiz', paid: 'Ücretli', admin: 'Sınırsız' };

    function injectStyle() {
        if ($('rxTeamStyle')) return;
        const s = document.createElement('style');
        s.id = 'rxTeamStyle';
        s.textContent = `
            .team-block { margin-top: 18px; }
            .team-block h3 { margin: 0 0 8px; font-size: 14px; font-weight: 800; }
            .team-list { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: 8px; }
            .team-list li { display: flex; justify-content: space-between; align-items: center; gap: 10px; flex-wrap: wrap;
                padding: 10px 12px; border: 1px solid var(--line, #D9D7D0); border-radius: 12px; }
            .team-who { display: flex; flex-direction: column; gap: 2px; min-width: 0; }
            .team-who strong { word-break: break-all; }
            .team-who span { font-size: 12px; color: var(--muted, #6B7280); }
            .team-actions { display: flex; gap: 6px; }
            .team-facts { display: grid; grid-template-columns: repeat(auto-fit, minmax(170px, 1fr)); gap: 10px; }
            .team-fact { padding: 10px 12px; border-radius: 12px; background: var(--bg-soft, #F1EFE9); }
            .team-fact span { display: block; font-size: 12px; color: var(--muted, #6B7280); }
            .team-fact strong { word-break: break-all; }
            .team-name-row { display: flex; gap: 8px; flex-wrap: wrap; align-items: center; }
            .team-name-row input { height: 38px; padding: 0 10px; border: 1px solid var(--line, #D9D7D0); border-radius: 10px;
                font: inherit; background: var(--surface, #fff); color: var(--text, #2A2F3A); min-width: 220px; flex: 1; }
            .team-msg { font-size: 13px; font-weight: 600; min-height: 18px; margin-top: 8px; }
            .team-msg.err { color: var(--coral-text, #B3261E); }
            .team-msg.ok { color: var(--ok, #1a7f37); }`;
        document.head.appendChild(s);
    }

    let account = null;
    let clinic = null;

    function msg(text, kind) {
        const el = $('teamMsg');
        if (!el) return;
        el.className = 'team-msg' + (kind ? ' ' + kind : '');
        el.textContent = text || '';
    }
    function fail(err) {
        msg(err && err.code === 'permission-denied' ? 'Bu işlem için yetkiniz yok.' : 'İşlem yapılamadı: ' + ((err && err.message) || err), 'err');
    }

    function licenseText() {
        const exp = millis(clinic && clinic.expiresAt);
        const plan = PLAN[clinic && clinic.plan] || (clinic ? 'Lisans' : 'Sınırsız');
        if (exp === null) return `${plan} · süresiz`;
        const left = Math.ceil((exp - Date.now()) / DAY);
        return left > 0 ? `${plan} · ${fmtDate(exp)} (${left} gün)` : `${plan} · ${fmtDate(exp)} tarihinde doldu, yalnız okuma`;
    }

    function devicesText() {
        if (!clinic) return 'Sınırsız';
        const used = Object.keys(clinic.devices || {}).length;
        const max = Number(clinic.maxDevices) || 0;
        return max ? `${used} / ${max} tarayıcı` : `${used} tarayıcı (sınırsız)`;
    }

    async function render() {
        const owner = RxAuth.isOwner();
        const mainEmail = String(account.member.email || account.user.email || '').toLowerCase();
        const name = (clinic && clinic.name) || account.clinicId;
        $('teamBody').innerHTML = `
            <div class="team-facts">
                <div class="team-fact"><span>Klinik</span><strong>${esc(name)}</strong></div>
                <div class="team-fact"><span>Lisans</span><strong>${esc(licenseText())}</strong></div>
                <div class="team-fact"><span>Cihaz</span><strong>${esc(devicesText())}</strong></div>
                <div class="team-fact"><span>Rolünüz</span><strong>${owner ? 'Klinik sahibi' : 'Ekip üyesi'}</strong></div>
            </div>
            ${owner ? `
            <p class="settings-note" style="margin-top:12px">Ekibinizdeki biri (asistan, ortak hekim) kendi Google hesabıyla Rxalign'a ilk kez girerken
                "Mevcut kliniğe katıl"ı seçip <strong>${esc(mainEmail)}</strong> adresini yazar; istek aşağıda görünür, siz onaylayınca
                kliniğin kayıtlarını görür.</p>
            ${clinic ? `<div class="team-block"><h3>Klinik adı</h3><form class="team-name-row" id="teamNameForm">
                <input id="teamName" maxlength="120" value="${esc(clinic.name || '')}"><button type="submit" class="btn btn-secondary btn-sm">Kaydet</button></form></div>` : ''}
            <div class="team-block"><h3>Bekleyen katılma istekleri</h3><ul class="team-list" id="teamRequests"><li>Yükleniyor…</li></ul></div>
            <div class="team-block"><h3>Ekip</h3><ul class="team-list" id="teamMembers"><li>Yükleniyor…</li></ul></div>
            <div class="team-block"><h3>Cihazlar</h3><ul class="team-list" id="teamDevices"></ul>
                <p class="settings-note">Klinik, cihaz sınırı kadar tarayıcıda açılır. Kullanılmayan tarayıcıyı çıkarınca yeri boşalır;
                çıkarılan tarayıcı bir sonraki girişte yeniden yer ister.</p></div>
            ` : `<p class="settings-note" style="margin-top:12px">Kliniğin ekibini ve cihazlarını klinik sahibi yönetir.</p>`}
            <div class="team-msg" id="teamMsg" role="status"></div>`;
        if (!owner) return;
        const nameForm = $('teamNameForm');
        if (nameForm) nameForm.addEventListener('submit', async e => {
            e.preventDefault();
            const value = $('teamName').value.trim();
            if (value.length < 2) { msg('Klinik adı en az 2 harf olmalı.', 'err'); return; }
            try {
                await store().collection('rxalign_clinics').doc(account.clinicId).update({ name: value });
                clinic.name = value;
                msg('Klinik adı kaydedildi.', 'ok');
            } catch (err) { fail(err); }
        });
        renderDevices();
        await Promise.all([loadRequests(mainEmail), loadMembers()]);
    }

    async function loadRequests(mainEmail) {
        const list = $('teamRequests');
        try {
            const snap = await store().collection('rxalign_users').where('joinEmail', '==', mainEmail).get();
            const rows = [];
            snap.forEach(d => { if (d.data().status === 'pending') rows.push({ id: d.id, ...d.data() }); });
            list.innerHTML = rows.length ? rows.map(r => `<li><div class="team-who"><strong>${esc(r.email)}</strong>
                    <span>${esc(r.name || '')}${r.createdAt ? ' · ' + esc(fmtDateTime(millis(r.createdAt))) : ''}</span></div>
                    <div class="team-actions"><button type="button" class="btn btn-ghost btn-sm" data-reject="${esc(r.id)}">Reddet</button>
                    <button type="button" class="btn btn-primary btn-sm" data-approve="${esc(r.id)}" data-email="${esc(r.email)}">Onayla</button></div></li>`).join('')
                : '<li><span class="settings-note" style="margin:0">Bekleyen istek yok.</span></li>';
        } catch (err) {
            list.innerHTML = '';
            fail(err);
        }
    }

    async function loadMembers() {
        const list = $('teamMembers');
        try {
            const snap = await store().collection('rxalign_users').where('clinicId', '==', account.clinicId).get();
            const rows = [];
            snap.forEach(d => rows.push({ id: d.id, ...d.data() }));
            rows.sort((a, b) => (a.role === 'owner' ? -1 : 1) - (b.role === 'owner' ? -1 : 1));
            list.innerHTML = rows.map(r => {
                const me = r.id === account.user.uid;
                const status = (r.status || 'active') === 'active' ? '' : ' · kapalı';
                return `<li><div class="team-who"><strong>${esc(r.email || r.id)}${me ? ' (siz)' : ''}</strong>
                    <span>${r.role === 'member' ? 'Üye' : 'Sahip'}${status}${r.lastSeenAt ? ' · son giriş ' + esc(fmtDateTime(millis(r.lastSeenAt))) : ''}</span></div>
                    ${r.role === 'member' && !me ? `<div class="team-actions"><button type="button" class="btn btn-ghost btn-sm" data-remove="${esc(r.id)}" data-email="${esc(r.email)}">Ekipten çıkar</button></div>` : ''}</li>`;
            }).join('');
        } catch (err) {
            list.innerHTML = '';
            fail(err);
        }
    }

    function renderDevices() {
        const list = $('teamDevices');
        if (!clinic) {
            list.innerHTML = '<li><span class="settings-note" style="margin:0">Bu kliniğin cihaz listesi yok (sınırsız).</span></li>';
            return;
        }
        const devices = clinic.devices || {};
        const ids = Object.keys(devices).sort((a, b) => (millis(devices[b].at) || 0) - (millis(devices[a].at) || 0));
        let mine = '';
        try { mine = localStorage.getItem('rx_device_id') || ''; } catch (e) { /* yoksay */ }
        list.innerHTML = ids.length ? ids.map(id => {
            const d = devices[id] || {};
            return `<li><div class="team-who"><strong>${esc(d.name || 'Tarayıcı')}${id === mine ? ' (bu tarayıcı)' : ''}</strong>
                <span>${esc(d.email || '')}${d.at ? ' · son ' + esc(fmtDateTime(millis(d.at))) : ''}</span></div>
                <div class="team-actions"><button type="button" class="btn btn-ghost btn-sm" data-device="${esc(id)}">Çıkar</button></div></li>`;
        }).join('') : '<li><span class="settings-note" style="margin:0">Kayıtlı tarayıcı yok.</span></li>';
    }

    async function onClick(e) {
        const approve = e.target.closest('[data-approve]');
        const reject = e.target.closest('[data-reject]');
        const remove = e.target.closest('[data-remove]');
        const device = e.target.closest('[data-device]');
        const users = store().collection('rxalign_users');
        try {
            if (approve) {
                if (!confirm(`${approve.dataset.email} kliniğinize katılacak ve tüm hasta kayıtlarını görecek. Onaylıyor musunuz?`)) return;
                approve.disabled = true;
                await users.doc(approve.dataset.approve).update({
                    clinicId: account.clinicId, status: 'active', role: 'member', joinEmail: FieldValue().delete()
                });
                msg(`${approve.dataset.email} ekibe katıldı.`, 'ok');
            } else if (reject) {
                if (!confirm('İstek reddedilsin mi?')) return;
                await users.doc(reject.dataset.reject).delete();
                msg('İstek reddedildi.', 'ok');
            } else if (remove) {
                if (!confirm(`${remove.dataset.email} ekipten çıkarılsın mı? Kliniğin kayıtlarına erişimi hemen kapanır.`)) return;
                await users.doc(remove.dataset.remove).delete();
                msg(`${remove.dataset.email} ekipten çıkarıldı.`, 'ok');
            } else if (device) {
                if (!confirm('Bu tarayıcı kliniğin cihaz listesinden çıkarılsın mı?')) return;
                await store().collection('rxalign_clinics').doc(account.clinicId).update({ ['devices.' + device.dataset.device]: FieldValue().delete() });
                delete clinic.devices[device.dataset.device];
                renderDevices();
                msg('Tarayıcı çıkarıldı.', 'ok');
                return;
            } else {
                return;
            }
            const mainEmail = String(account.member.email || account.user.email || '').toLowerCase();
            await Promise.all([loadRequests(mainEmail), loadMembers()]);
        } catch (err) {
            if (approve) approve.disabled = false;
            fail(err);
        }
    }

    RxAuth.ready().then(async acc => {
        account = acc;
        const section = $('teamSection');
        if (!section || !acc || !acc.clinicId) return;
        injectStyle();
        section.hidden = false;
        try {
            const snap = await store().collection('rxalign_clinics').doc(acc.clinicId).get();
            clinic = snap.exists ? { ...snap.data() } : null;
        } catch (err) {
            clinic = acc.clinic;
        }
        if (clinic && !clinic.devices) clinic.devices = {};
        $('teamBody').addEventListener('click', onClick);
        render();
    });
})();
