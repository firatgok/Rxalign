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

beforeEach(async () => {
  await env.clearFirestore();
  await env.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    await setDoc(doc(db, 'rxalign_config/app'), { signup: 'open', trialDays: 14, defaultDevices: 3 });
    await setDoc(doc(db, 'rxalign_config/admins'), { emails: ['admin@example.com'] });
    // Eski kayıt biçimi: status/plan/expiresAt yok
    await setDoc(doc(db, 'rxalign_users/u_fgo'), { email: 'klinik@example.com', clinicId: 'fgo', role: 'owner' });
    await setDoc(doc(db, 'rxalign_users/u_t'), { email: 't@example.com', clinicId: 'u_t', role: 'owner', status: 'active', plan: 'trial',
      expiresAt: future(10), maxDevices: 2, devices: { aaa: { name: 'Chrome' } } });
    await setDoc(doc(db, 'rxalign_users/u_e'), { email: 'e@example.com', clinicId: 'u_e', status: 'active', plan: 'trial', expiresAt: future(-1) });
    await setDoc(doc(db, 'rxalign_users/u_r'), { email: 'r@example.com', clinicId: 'u_r', status: 'revoked' });
    await setDoc(doc(db, 'rxalign_users/u_p'), { email: 'p@example.com', clinicId: 'u_p', status: 'pending' });
    await setDoc(doc(db, 'invisalign_forms/f_fgo'), { clinicId: 'fgo', hasta_adi: 'A' });
    await setDoc(doc(db, 'invisalign_forms/f_t'), { clinicId: 'u_t', hasta_adi: 'B' });
    await setDoc(doc(db, 'invisalign_forms/f_e'), { clinicId: 'u_e', hasta_adi: 'C' });
    await setDoc(doc(db, 'invisalign_forms/f_r'), { clinicId: 'u_r', hasta_adi: 'D' });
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

function trial(uid, email, over = {}) {
  return {
    email, name: 'Dr Deneme', clinicId: uid, role: 'owner', plan: 'trial', status: 'active',
    expiresAt: Timestamp.fromMillis(Date.now() + 14 * DAY - 3600 * 1000), maxDevices: 3, devices: {},
    createdAt: serverTimestamp(), lastSeenAt: serverTimestamp(), ...over,
  };
}

// ---- Formlar ----
test('kimliksiz okuma kapalı', async () => {
  const db = env.unauthenticatedContext().firestore();
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDocs(collection(db, 'invisalign_forms')));
});

test('eski biçimli klinik hesabı kendi kliniğini okur, başkasınınkini okuyamaz', async () => {
  const db = fgo();
  await assertSucceeds(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_t')));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_none')));
  await assertSucceeds(getDocs(query(collection(db, 'invisalign_forms'), where('clinicId', '==', 'fgo'))));
  await assertFails(getDocs(query(collection(db, 'invisalign_forms'), where('clinicId', '==', 'u_t'))));
  await assertFails(getDocs(collection(db, 'invisalign_forms')));
});

test('klinik hesabı kendi kliniğine yazar, klinik değiştiremez', async () => {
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

test('süresi dolan hesap okur, yazamaz', async () => {
  const db = google('u_e', 'e@example.com');
  await assertSucceeds(getDoc(doc(db, 'invisalign_forms/f_e')));
  await assertFails(updateDoc(doc(db, 'invisalign_forms/f_e'), { checked_in: true }));
  await assertFails(setDoc(doc(db, 'invisalign_forms/n'), { clinicId: 'u_e' }));
  await assertFails(deleteDoc(doc(db, 'invisalign_forms/f_e')));
});

test('kapatılan ve onay bekleyen hesap kendi kliniğini okuyamaz', async () => {
  await assertFails(getDoc(doc(google('u_r', 'r@example.com'), 'invisalign_forms/f_r')));
  await assertFails(getDocs(query(collection(google('u_p', 'p@example.com'), 'invisalign_forms'), where('clinicId', '==', 'u_p'))));
});

test('kaydı olmayan giriş yapmış hesap hiçbir formu okuyamaz', async () => {
  const db = google('u_x', 'x@example.com');
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDocs(query(collection(db, 'invisalign_forms'), where('clinicId', '==', 'u_x'))));
});

// ---- Deneme kaydı ----
test('Google ile yeni hesap kendi deneme kaydını açar', async () => {
  const db = google('u_new', 'new@example.com');
  await assertSucceeds(setDoc(doc(db, 'rxalign_users/u_new'), trial('u_new', 'new@example.com')));
  await assertSucceeds(setDoc(doc(db, 'invisalign_forms/n1'), { clinicId: 'u_new', hasta_adi: 'Y' }));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
});

test('deneme kaydında hile reddedilir', async () => {
  const db = google('u_new', 'new@example.com');
  const ref = doc(db, 'rxalign_users/u_new');
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { clinicId: 'fgo' })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { expiresAt: future(30) })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { plan: 'paid' })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { maxDevices: 0 })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { email: 'baska@example.com' })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { role: 'owner', note: 'x' })));
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { devices: { a: {} } })));
  await assertFails(setDoc(doc(db, 'rxalign_users/u_other'), trial('u_other', 'new@example.com')));
  await assertFails(setDoc(doc(pw('u_pw', 'pw@example.com'), 'rxalign_users/u_pw'), trial('u_pw', 'pw@example.com')));
  await assertFails(setDoc(doc(google('u_nv', 'nv@example.com', false), 'rxalign_users/u_nv'), trial('u_nv', 'nv@example.com')));
});

test('kayıt onaylı ya da kapalıyken', async () => {
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'rxalign_config/app'), { signup: 'approval', trialDays: 7, defaultDevices: 3 });
  });
  const db = google('u_new', 'new@example.com');
  const ref = doc(db, 'rxalign_users/u_new');
  await assertFails(setDoc(ref, trial('u_new', 'new@example.com', { expiresAt: future(6) })));
  await assertSucceeds(setDoc(ref, trial('u_new', 'new@example.com', { status: 'pending', expiresAt: future(6) })));
  await env.withSecurityRulesDisabled(async (ctx) => {
    await setDoc(doc(ctx.firestore(), 'rxalign_config/app'), { signup: 'closed', trialDays: 7, defaultDevices: 3 });
  });
  const db2 = google('u_new2', 'new2@example.com');
  await assertFails(setDoc(doc(db2, 'rxalign_users/u_new2'), trial('u_new2', 'new2@example.com', { status: 'pending', expiresAt: future(6) })));
});

// ---- Kendi kaydını güncelleme ----
test('tarayıcı ekleme sınır içinde serbest; sınır, çıkarma ve plan değişikliği kapalı', async () => {
  const db = google('u_t', 't@example.com');
  const ref = doc(db, 'rxalign_users/u_t');
  await assertSucceeds(getDoc(ref));
  await assertSucceeds(updateDoc(ref, { 'devices.bbb': { name: 'Edge', at: serverTimestamp() }, lastSeenAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { 'devices.ccc': { name: 'Firefox', at: serverTimestamp() }, lastSeenAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { 'devices.aaa': deleteField(), lastSeenAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { plan: 'paid', lastSeenAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { expiresAt: future(300), lastSeenAt: serverTimestamp() }));
  await assertFails(updateDoc(ref, { clinicId: 'fgo', lastSeenAt: serverTimestamp() }));
  await assertFails(getDoc(doc(db, 'rxalign_users/u_fgo')));
  await assertFails(getDocs(collection(db, 'rxalign_users')));
});

test('sınırsız (eski biçimli) hesap tarayıcı ekleyebilir', async () => {
  const ref = doc(fgo(), 'rxalign_users/u_fgo');
  for (const id of ['d1', 'd2', 'd3', 'd4']) {
    await assertSucceeds(updateDoc(ref, { [`devices.${id}`]: { name: 'Chrome', at: serverTimestamp() }, lastSeenAt: serverTimestamp() }));
  }
});

// ---- Yönetim ----
test('yönetici hesapları yönetir ama hasta formlarını göremez', async () => {
  const db = admin();
  await assertSucceeds(getDocs(collection(db, 'rxalign_users')));
  await assertSucceeds(updateDoc(doc(db, 'rxalign_users/u_t'), { clinicId: 'fgo', plan: 'paid', expiresAt: null, 'devices.aaa': deleteField() }));
  await assertSucceeds(setDoc(doc(db, 'rxalign_config/app'), { signup: 'closed', trialDays: 30, defaultDevices: 2 }));
  await assertFails(setDoc(doc(db, 'rxalign_config/app'), { signup: 'herkes', trialDays: 30, defaultDevices: 2 }));
  await assertFails(setDoc(doc(db, 'rxalign_config/admins'), { emails: ['x@example.com'] }));
  await assertFails(getDoc(doc(db, 'invisalign_forms/f_fgo')));
  await assertFails(getDocs(collection(db, 'invisalign_forms')));
});

test('doğrulanmamış e-postalı ya da listede olmayan kişi yönetici değil', async () => {
  await assertFails(getDocs(collection(google('u_admin', 'admin@example.com', false), 'rxalign_users')));
  await assertFails(getDocs(collection(google('u_t', 't@example.com'), 'rxalign_users')));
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
  const expired = google('u_e', 'e@example.com');
  await assertFails(setDoc(doc(expired, 'rxalign_settings/ui_u_e'), { form_view: 'wizard' }));
});
