// Rxalign firestore.rules (sürüm 2) sınamaları. Çalıştırma (Java 11+ gerekir):
//   cd tools/rules-test && npm install && npm test
// Bu bilgisayarda (Git Bash): Android Studio'nun Java 21'i; kullanıcı klasöründeki "ı" yüzünden Java'nın yerel soket
// klasörü ASCII bir yere alınır, yoksa emülatör "Unable to establish loopback connection" ile kapanır:
//   JAVA_HOME="/c/Program Files/Android/Android Studio/jbr" PATH="$JAVA_HOME/bin:$PATH" \
//   JAVA_TOOL_OPTIONS="-Djdk.net.unixdomain.tmpdir=C:/Users/Public" npm test
// Çıktıdaki "evaluation error ... false for ..." satırları reddedilmesi beklenen isteklerdir; sonuç satırı "# fail 0" olmalı.
import { readFileSync } from 'node:fs';
import { test, before, after, beforeEach } from 'node:test';
import { initializeTestEnvironment, assertFails, assertSucceeds } from '@firebase/rules-unit-testing';
import {
  doc, getDoc, setDoc, updateDoc, deleteDoc, collection, query, where, getDocs, serverTimestamp, Timestamp, deleteField,
  writeBatch,
} from 'firebase/firestore';

const DAY = 24 * 60 * 60 * 1000;
const future = (d) => Timestamp.fromMillis(Date.now() + d * DAY);
let env;

before(async () => {
  env = await initializeTestEnvironment({
    projectId: 'demo-rxalign',
    firestore: { rules: readFileSync(new URL('../../firestore.rules', import.meta.url), 'utf8'), host: '127.0.0.1', port: 8085 },
  });
});
after(async () => { await env.cleanup(); });

async function seed(fn) {
  await env.withSecurityRulesDisabled(async (ctx) => { await fn(ctx.firestore()); });
}

beforeEach(async () => {
  await env.clearFirestore();
  await seed(async (db) => {
    await setDoc(doc(db, 'rxalign_config/app'), { signup: 'open', trialDays: 14, defaultDevices: 5 });
    await setDoc(doc(db, 'rxalign_config/admins'), { emails: ['admin@example.com'] });
    // Eski klinik: klinik kaydı yok, sahip kaydı eski biçimde (status yok)
    await setDoc(doc(db, 'rxalign_users/u_fgo'), { email: 'klinik@example.com', clinicId: 'fgo', role: 'owner' });
    await setDoc(doc(db, 'rxalign_users/u_fgo_m'), { email: 'asistan@example.com', clinicId: 'fgo', role: 'member', status: 'active' });
    // Deneme kliniği (2 cihaz sınırı, 1 kayıtlı)
    await setDoc(doc(db, 'rxalign_clinics/u_t'), { name: 'Test Klinik', ownerUid: 'u_t', ownerEmail: 't@example.com', plan: 'trial',
      status: 'active', expiresAt: future(10), maxDevices: 2, devices: { aaa: { name: 'Chrome', uid: 'u_t' } } });
    await setDoc(doc(db, 'rxalign_users/u_t'), { email: 't@example.com', clinicId: 'u_t', role: 'owner', status: 'active' });
    await setDoc(doc(db, 'rxalign_users/u_tm'), { email: 'tm@example.com', clinicId: 'u_t', role: 'member', status: 'active' });
    // Süresi dolan klinik
    await setDoc(doc(db, 'rxalign_clinics/u_e'), { name: 'Eski', ownerUid: 'u_e', plan: 'trial', status: 'active', expiresAt: future(-1) });
    await setDoc(doc(db, 'rxalign_users/u_e'), { email: 'e@example.com', clinicId: 'u_e', role: 'owner', status: 'active' });
    // Kapatılan klinik
    await setDoc(doc(db, 'rxalign_clinics/u_s'), { name: 'Kapali', ownerUid: 'u_s', plan: 'paid', status: 'revoked', expiresAt: null });
    await setDoc(doc(db, 'rxalign_users/u_s'), { email: 's@example.com', clinicId: 'u_s', role: 'owner', status: 'active' });
    // Kapatılan hesap, katılma istekleri
    await setDoc(doc(db, 'rxalign_users/u_r'), { email: 'r@example.com', clinicId: 'u_t', role: 'member', status: 'revoked' });
    await setDoc(doc(db, 'rxalign_users/u_p'), { email: 'p@example.com', name: 'P', clinicId: '', role: 'member', status: 'pending',
      joinEmail: 'klinik@example.com' });
    await setDoc(doc(db, 'rxalign_users/u_p2'), { email: 'p2@example.com', name: 'P2', clinicId: '', role: 'member', status: 'pending',
      joinEmail: 't@example.com' });
    for (const [id, cid] of [['f_fgo', 'fgo'], ['f_t', 'u_t'], ['f_e', 'u_e'], ['f_s', 'u_s']]) {
      await setDoc(doc(db, `invisalign_forms/${id}`), { clinicId: cid, hasta_adi: id });
    }
    await setDoc(doc(db, 'invisalign_forms/f_none'), { hasta_adi: 'E' });
    await setDoc(doc(db, 'rxalign_settings/ui_fgo'), { form_view: 'classic' });
    await setDoc(doc(db, 'rxalign_settings/ui_u_t'), { form_view: 'wizard' });
    await setDoc(doc(db, 'rxalign_settings/ui'), { form_view: 'classic' });
  });
});

const pw = (uid, email) => env.authenticatedContext(uid, { email, email_verified: false, firebase: { sign_in_provider: 'password' } }).firestore();
const google = (uid, email, verified = true) =>
  env.authenticatedContext(uid, { email, email_verified: verified, firebase: { sign_in_provider: 'google.com' } }).firestore();
const fgo = () => pw('u_fgo', 'klinik@example.com');
const admin = () => google('u_admin', 'admin@example.com');
const formsOf = (db, cid) => getDocs(query(collection(db, 'invisalign_forms'), where('clinicId', '==', cid)));

function newOwner(uid, email, over = {}) {
  return { email, name: 'Dr Yeni', clinicId: uid, role: 'owner', status: 'active', createdAt: serverTimestamp(), lastSeenAt: serverTimestamp(), ...over };
}
function newClinic(uid, email, over = {}) {
  return { name: 'Yeni Klinik', ownerUid: uid, ownerEmail: email, plan: 'trial', status: 'active',
    expiresAt: Timestamp.fromMillis(Date.now() + 14 * DAY - 3600 * 1000), maxDevices: 5, devices: {}, createdAt: serverTimestamp(), ...over };
}
function joinReq(email, joinEmail, over = {}) {
  return { email, name: 'Asistan', clinicId: '', role: 'member', status: 'pending', joinEmail, createdAt: serverTimestamp(),
    lastSeenAt: serverTimestamp(), ...over };
}
function openClinic(db, uid, email, userOver = {}, clinicOver = {}) {
  const batch = writeBatch(db);
  batch.set(doc(db, `rxalign_users/${uid}`), newOwner(uid, email, userOver));
  batch.set(doc(db, `rxalign_clinics/${uid}`), newClinic(uid, email, clinicOver));
  return batch.commit();
}

// ---- Formlar ----
test('kimliksiz okuma kapalı', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDocs(collection(db, 'invisalign_forms')));
  await assertFails(getDoc(doc(db, 'rxalign_clinics/u_t')));
});

test('eski klinik (kayıtsız) sahibi ve üyesi kendi kliniğini okur/yazar, başkasınınkini göremez', async () => {
  for (const db of [fgo(), google('u_fgo_m', 'asistan@example.com')]) {
    await assertSucceeds(getDoc(doc(db, 'invisalign_forms/f_fgo')));
    await assertSucceeds(formsOf(db, 'fgo'));
    await assertFails(getDoc(doc(db, 'invisalign_forms/f_t')));
    await assertFails(getDoc(doc(db, 'invisalign_forms/f_none')));
    await assertFails(formsOf(db, 'u_t'));
    await assertFails(getDocs(collection(db, 'invisalign_forms')));
  }
  const db = fgo();
  await assertSucceeds(setDoc(doc(db, 'invisalign_forms/new1'), { clinicId: 'fgo', hasta_adi: 'X' }));
  await assertFails(setDoc(doc(db, 'invisalign_forms/new2'), { clinicId: 'u_t', hasta_adi: 'X' }));
  await assertFails(setDoc(doc(db, 'invisalign_forms/new3'), { hasta_adi: 'X' }));
  await assertSucceeds(updateDoc(doc(db, 'invisalign_forms/f_fgo'), { checked_in: true }));
  await assertFails(updateDoc(doc(db, 'invisalign_forms/f_fgo'), { clinicId: 'u_t' }));
  await assertFails(updateDoc(doc(db, 'invisalign_forms/f_fgo'), { clinicId: deleteField() }));
  await assertFails(deleteDoc(doc(db, 'invisalign_forms/f_t')));
  await assertSucceeds(deleteDoc(doc(db, 'invisalign_forms/f_fgo')));
});

test('süresi dolan klinik okur, yazamaz', async () => {
  const db = google('u_e', 'e@example.com');
  await assertSucceeds(getDoc(doc(db, 'invisalign_forms/f_e')));
  await assertSucceeds(getDoc(doc(db, 'rxalign_clinics/u_e')));
  await assertFails(updateDoc(doc(db, 'invisalign_forms/f_e'), { checked_in: true }));
  await assertFails(setDoc(doc(db, 'invisalign_forms/n'), { clinicId: 'u_e' }));
  await assertFails(deleteDoc(doc(db, 'invisalign_forms/f_e')));
  await assertFails(setDoc(doc(db, 'rxalign_settings/ui_u_e'), { form_view: 'wizard' }));
});

test('kapatılan klinik, kapatılan hesap ve bekleyen istek kayıt göremez', async () => {
  await assertFails(getDoc(doc(google('u_s', 's@example.com'), 'invisalign_forms/f_s')));
  await assertFails(getDoc(doc(google('u_r', 'r@example.com'), 'invisalign_forms/f_t')));
  await assertFails(getDoc(doc(google('u_p', 'p@example.com'), 'invisalign_forms/f_fgo')));
  await assertFails(formsOf(google('u_p', 'p@example.com'), ''));
  await assertFails(formsOf(google('u_x', 'x@example.com'), 'u_x'));
});

// ---- Yeni klinik ----
test('Google ile yeni klinik açılır, boş başlar', async () => {
  const db = google('u_new', 'new@example.com');
  await assertSucceeds(openClinic(db, 'u_new', 'new@example.com'));
  await assertSucceeds(getDoc(doc(db, 'rxalign_clinics/u_new')));
  await assertSucceeds(setDoc(doc(db, 'invisalign_forms/n1'), { clinicId: 'u_new', hasta_adi: 'Y' }));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
});

test('yeni klinikte hile reddedilir', async () => {
  const db = google('u_new', 'new@example.com');
  await assertFails(setDoc(doc(db, 'rxalign_users/u_new'), newOwner('u_new', 'new@example.com')));
  await assertFails(setDoc(doc(db, 'rxalign_clinics/u_new'), newClinic('u_new', 'new@example.com')));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', { clinicId: 'fgo' }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { expiresAt: future(30) }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { plan: 'paid' }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { maxDevices: 0 }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { devices: { a: {} } }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { ownerEmail: 'baska@example.com' }));
  await assertFails(openClinic(db, 'u_new', 'new@example.com', { role: 'owner', note: 'x' }));
  await assertFails(openClinic(pw('u_pw', 'pw@example.com'), 'u_pw', 'pw@example.com'));
  await assertFails(openClinic(google('u_nv', 'nv@example.com', false), 'u_nv', 'nv@example.com'));
  // Başkasının adına klinik
  const b = writeBatch(db);
  b.set(doc(db, 'rxalign_users/u_other'), newOwner('u_other', 'new@example.com'));
  b.set(doc(db, 'rxalign_clinics/u_other'), newClinic('u_other', 'new@example.com'));
  await assertFails(b.commit());
  // Var olan kliniğin üzerine
  await assertFails(setDoc(doc(db, 'rxalign_clinics/u_t'), newClinic('u_t', 'new@example.com')));
});

test('kayıt onaylı ya da kapalıyken yeni klinik', async () => {
  await seed(async (db) => setDoc(doc(db, 'rxalign_config/app'), { signup: 'approval', trialDays: 7, defaultDevices: 5 }));
  const db = google('u_new', 'new@example.com');
  await assertFails(openClinic(db, 'u_new', 'new@example.com', {}, { expiresAt: future(6) }));
  await assertSucceeds(openClinic(db, 'u_new', 'new@example.com', { status: 'pending' }, { expiresAt: future(6) }));
  await assertFails(getDoc(doc(db, 'rxalign_clinics/u_new')));
  await seed(async (d) => setDoc(doc(d, 'rxalign_config/app'), { signup: 'closed', trialDays: 7, defaultDevices: 5 }));
  const db2 = google('u_new2', 'new2@example.com');
  await assertFails(openClinic(db2, 'u_new2', 'new2@example.com', { status: 'pending' }, { expiresAt: future(6) }));
  // Kayıt kapalıyken bile katılma isteği bırakılabilir (sahip onaylar)
  await assertSucceeds(setDoc(doc(db2, 'rxalign_users/u_new2'), joinReq('new2@example.com', 'klinik@example.com')));
});

// ---- Katılma isteği ----
test('katılma isteği açılır; hileli istek reddedilir', async () => {
  const db = google('u_j', 'j@example.com');
  const ref = doc(db, 'rxalign_users/u_j');
  await assertFails(setDoc(ref, joinReq('j@example.com', 'klinik@example.com', { clinicId: 'fgo' })));
  await assertFails(setDoc(ref, joinReq('j@example.com', 'klinik@example.com', { status: 'active' })));
  await assertFails(setDoc(ref, joinReq('j@example.com', 'klinik@example.com', { role: 'owner' })));
  await assertFails(setDoc(ref, joinReq('j@example.com', 'Klinik@Example.com')));
  await assertFails(setDoc(ref, joinReq('j@example.com', 'j@example.com')));
  await assertFails(setDoc(doc(pw('u_jp', 'jp@example.com'), 'rxalign_users/u_jp'), joinReq('jp@example.com', 'klinik@example.com')));
  await assertSucceeds(setDoc(ref, joinReq('j@example.com', 'klinik@example.com')));
  await assertFails(updateDoc(ref, { clinicId: 'fgo', status: 'active' }));
  await assertFails(formsOf(db, 'fgo'));
  await assertSucceeds(deleteDoc(ref));
});

test('sahip kendisine gelen isteği görür ve onaylar; onaylanan kliniği görür', async () => {
  const owner = fgo();
  await assertSucceeds(getDocs(query(collection(owner, 'rxalign_users'), where('joinEmail', '==', 'klinik@example.com'))));
  await assertFails(getDocs(query(collection(owner, 'rxalign_users'), where('joinEmail', '==', 't@example.com'))));
  await assertFails(updateDoc(doc(owner, 'rxalign_users/u_p'), { clinicId: 'fgo', status: 'active', role: 'owner', joinEmail: deleteField() }));
  await assertFails(updateDoc(doc(owner, 'rxalign_users/u_p'), { clinicId: 'u_t', status: 'active', role: 'member', joinEmail: deleteField() }));
  await assertFails(updateDoc(doc(owner, 'rxalign_users/u_p2'), { clinicId: 'fgo', status: 'active', role: 'member', joinEmail: deleteField() }));
  await assertFails(updateDoc(doc(google('u_fgo_m', 'asistan@example.com'), 'rxalign_users/u_p'),
    { clinicId: 'fgo', status: 'active', role: 'member', joinEmail: deleteField() }));
  await assertSucceeds(updateDoc(doc(owner, 'rxalign_users/u_p'), { clinicId: 'fgo', status: 'active', role: 'member', joinEmail: deleteField() }));
  await assertSucceeds(formsOf(google('u_p', 'p@example.com'), 'fgo'));
});

test('sahip isteği reddeder, ekibini listeler, üyeyi çıkarır', async () => {
  const owner = google('u_t', 't@example.com');
  await assertSucceeds(deleteDoc(doc(owner, 'rxalign_users/u_p2')));
  await assertFails(deleteDoc(doc(owner, 'rxalign_users/u_p')));
  await assertSucceeds(getDocs(query(collection(owner, 'rxalign_users'), where('clinicId', '==', 'u_t'))));
  await assertFails(getDocs(query(collection(owner, 'rxalign_users'), where('clinicId', '==', 'fgo'))));
  await assertFails(getDocs(query(collection(google('u_tm', 'tm@example.com'), 'rxalign_users'), where('clinicId', '==', 'u_t'))));
  await assertFails(deleteDoc(doc(google('u_tm', 'tm@example.com'), 'rxalign_users/u_t')));
  await assertFails(deleteDoc(doc(owner, 'rxalign_users/u_fgo_m')));
  await assertSucceeds(deleteDoc(doc(owner, 'rxalign_users/u_tm')));
  await assertFails(formsOf(google('u_tm', 'tm@example.com'), 'u_t'));
});

// ---- Kendi kaydı ----
test('kişi kendi kaydında yalnız son görülmeyi değiştirir', async () => {
  const db = google('u_tm', 'tm@example.com');
  const ref = doc(db, 'rxalign_users/u_tm');
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(updateDoc(ref, { lastSeenAt: serverTimestamp() }));
  for (const change of [{ role: 'owner' }, { clinicId: 'fgo' }, { status: 'active', note: 'x' }]) {
    await assertFails(updateDoc(ref, { ...change, lastSeenAt: serverTimestamp() }));
  }
  await assertFails(getDoc(doc(db, 'rxalign_users/u_fgo')));
  await assertFails(getDocs(collection(db, 'rxalign_users')));
});

// ---- Cihaz sınırı (klinik başına) ----
test('üye kliniğe cihaz ekler, sınırı aşamaz, çıkaramaz; sahip çıkarır', async () => {
  const member = google('u_tm', 'tm@example.com');
  const ref = doc(member, 'rxalign_clinics/u_t');
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(updateDoc(ref, { 'devices.bbb': { name: 'Edge', uid: 'u_tm', at: serverTimestamp() } }));
  await assertFails(updateDoc(ref, { 'devices.ccc': { name: 'Firefox', uid: 'u_tm', at: serverTimestamp() } }));
  await assertFails(updateDoc(ref, { 'devices.aaa': deleteField() }));
  await assertFails(updateDoc(ref, { name: 'Baska Ad' }));
  for (const change of [{ maxDevices: 0 }, { expiresAt: future(300) }, { plan: 'paid' }, { status: 'active', ownerUid: 'u_tm' }]) {
    await assertFails(updateDoc(ref, change));
  }
  const owner = doc(google('u_t', 't@example.com'), 'rxalign_clinics/u_t');
  await assertSucceeds(updateDoc(owner, { 'devices.aaa': deleteField(), name: 'Yeni Ad' }));
  await assertFails(updateDoc(owner, { maxDevices: 9 }));
  await assertFails(updateDoc(doc(fgo(), 'rxalign_clinics/u_t'), { 'devices.zzz': { name: 'X' } }));
});

test('süresi dolan klinikte de cihaz eklenebilir (okumak için)', async () => {
  await seed(async (db) => updateDoc(doc(db, 'rxalign_clinics/u_e'), { maxDevices: 3, devices: {} }));
  await assertSucceeds(updateDoc(doc(google('u_e', 'e@example.com'), 'rxalign_clinics/u_e'), { 'devices.d1': { name: 'Chrome' } }));
});

// ---- Yönetim ----
test('yönetici klinikleri ve hesapları yönetir ama hasta formlarını göremez', async () => {
  const db = admin();
  await assertSucceeds(getDocs(collection(db, 'rxalign_users')));
  await assertSucceeds(getDocs(collection(db, 'rxalign_clinics')));
  await assertSucceeds(updateDoc(doc(db, 'rxalign_users/u_tm'), { clinicId: 'fgo' }));
  await assertSucceeds(updateDoc(doc(db, 'rxalign_clinics/u_t'), { plan: 'paid', expiresAt: null, maxDevices: 10 }));
  await assertSucceeds(setDoc(doc(db, 'rxalign_clinics/fgo'), { name: 'FGO', ownerUid: 'u_fgo', plan: 'admin', status: 'active', expiresAt: null, maxDevices: 0, devices: {} }));
  await assertSucceeds(setDoc(doc(db, 'rxalign_config/app'), { signup: 'closed', trialDays: 30, defaultDevices: 2 }));
  await assertFails(setDoc(doc(db, 'rxalign_config/app'), { signup: 'herkes', trialDays: 30, defaultDevices: 2 }));
  await assertFails(setDoc(doc(db, 'rxalign_config/admins'), { emails: ['x@example.com'] }));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDocs(collection(db, 'invisalign_forms')));
});

test('doğrulanmamış e-postalı ya da listede olmayan kişi yönetici değil', async () => {
  await assertFails(getDocs(collection(google('u_admin', 'admin@example.com', false), 'rxalign_users')));
  await assertFails(getDocs(collection(google('u_t', 't@example.com'), 'rxalign_clinics')));
  await assertFails(setDoc(doc(google('u_t', 't@example.com'), 'rxalign_config/app'), { signup: 'open', trialDays: 365, defaultDevices: 0 }));
  await assertFails(getDoc(doc(google('u_t', 't@example.com'), 'rxalign_config/admins')));
  await assertSucceeds(getDoc(doc(google('u_t', 't@example.com'), 'rxalign_config/app')));
});

// ---- Ayarlar ----
test('ayarlar klinik başına', async () => {
  const db = fgo();
  await assertSucceeds(getDoc(doc(db, 'rxalign_settings/ui_fgo')));
  await assertSucceeds(setDoc(doc(db, 'rxalign_settings/ui_fgo'), { form_view: 'wizard' }, { merge: true }));
  await assertSucceeds(setDoc(doc(db, 'rxalign_settings/form_defaults_fgo'), { a: 1 }, { merge: true }));
  await assertFails(getDoc(doc(db, 'rxalign_settings/ui_u_t')));
  await assertFails(getDoc(doc(db, 'rxalign_settings/ui')));
  await assertSucceeds(getDoc(doc(google('u_tm', 'tm@example.com'), 'rxalign_settings/ui_u_t')));
});
