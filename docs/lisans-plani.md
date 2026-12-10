# Rxalign: Google girişi, deneme süresi, yönetim, klinik ayrımı

Alignreport'taki (fgoapps.com) hesap/deneme sisteminin Rxalign uyarlaması. Fark: Rxalign'ın verisi Firestore'da olduğundan
lisans ayrı bir sunucuda değil, Firebase içinde tutulur ve **veritabanı kuralları veriyi doğrudan lisansa bağlar**
(erişim kapatılınca bir sonraki okumada kesilir). Cloudflare/D1 ya da hizmet hesabı anahtarı yok.

## Nasıl çalışır

- Site açılınca giriş ekranı gelir: **Google ile giriş yap** (önerilen) ya da **klinik hesabıyla e-posta/şifre** (mevcut hesaplar).
- Google ile ilk kez giren kişiye kendi kliniği açılır (klinik kimliği = hesap kimliği) ve deneme başlar
  (varsayılan 14 gün; yönetim sayfasından). Yeni kayıt "açık", "onayla" (bekliyor olarak açılır) ya da "kapalı" olabilir.
- Her hesap yalnız kendi kliniğinin formlarını ve ayarlarını görür. Klinik kimliği aynı olan hesaplar aynı kayıtları paylaşır
  (ör. hekim + asistan). Bir hesabı başka kliniğe almak yalnız yönetim sayfasından yapılır.
- Süre dolunca hesap **yalnız okur**: kayıtları görür ve PDF alır, yeni form kaydedemez, düzenleyemez, giriş işaretleyemez.
  Sol altta "Deneme · N gün kaldı" / "süre doldu · yalnız okuma" etiketi görünür.
- Kişi başı tarayıcı sınırı (varsayılan 3; 0 = sınırsız). Tarayıcı verisini silen kişi yeni tarayıcı sayılır;
  eski tarayıcıyı yönetim sayfasından çıkarırsın. (Sınır tarayıcı tarafında denetlenir; kurallar yalnız sayıyı sınırlar.)
- PDF'lerin her sayfasının altına "Rxalign · Licensed to <e-posta>" yazılır.
- IDS Yardımcısı: sitede giriş yapılınca oturum eklentiye aktarılır (pencere açmadan); eklentinin kendi e-posta/şifre girişi
  de durur. Eklenti formları kendi kliniğinin süzgeciyle okur (`runQuery`, `clinicId`).
- Firebase'e giden kişisel bilgi: e-posta, ad, tarayıcı türü ve rastgele tarayıcı kimliği. Hasta verisi zaten klinik
  koleksiyonunda; yönetici hasta formlarını **göremez** (kurallar izin vermez).

## Veri modeli

| Yer | Alanlar |
|---|---|
| `rxalign_users/{uid}` | email, name, clinicId, role (owner/member), status (active/pending/revoked), plan (trial/free/paid/admin), expiresAt (yoksa süresiz), maxDevices, devices {kimlik: {name, at}}, createdAt, lastSeenAt, note |
| `rxalign_config/app` | signup (open/approval/closed), trialDays, defaultDevices — yönetim sayfasından |
| `rxalign_config/admins` | emails [..] — **yalnız Firebase konsolundan** yazılır (e-posta depoya girmesin diye) |
| `invisalign_forms/{id}` | + clinicId |
| `rxalign_settings/ui_<clinicId>`, `form_defaults_<clinicId>` | klinik başına ayarlar (eski `ui`, `form_defaults` göçte kopyalanır) |

Eski biçimli hesap kaydı (status/expiresAt yok) etkin ve süresiz sayılır; mevcut `fgo` hesabı değişmeden çalışır.

## Dosyalar

- `js/auth.js` — giriş ekranı, hesap kaydı/deneme, tarayıcı kaydı, süre etiketi, `RxAuth.formsQuery()` / `settingsRef()` / `blockWrite()` / `licenseLine()`.
- `admin.html` — yönetim sayfası (`/admin.html`; giriş ekranının altında "Yönetim" bağlantısı).
- `firestore.rules` — sürüm 2. Sınamalar: `tools/rules-test` (emülatör, 14 senaryo).
- `tools/klinik-gocu.html` — tek seferlik göç: yedek indirir, formlara `clinicId` yazar, ayarları klinik başına kopyalar.
- `ids-extension-deneme/src/background.js` — klinik süzgeçli liste (`clinicIdFor`, `runFormsQuery`).

## Yayın sırası (her adım ayrı onayla)

Sıra önemli: eski eklenti (0.35.3) formları süzgeçsiz listeler; sürüm 2 kuralları yayınlanınca bu liste reddedilir.

1. **Göç** (sürüm 1 kuralları yayındayken): `tools/klinik-gocu.html` klinik hesabıyla açılır → **Yedek indir** → **Göçü başlat**.
   Yerelde (`http://localhost:8080/tools/klinik-gocu.html`) ya da site yayınlandıktan sonra canlıda çalışır; tekrar çalıştırmak zararsız.
2. **Site yayını**: dal main'e alınır ve push edilir (GitHub Pages). Sürüm 1 kurallarında da çalışır.
   Yayın ile göç arasında açılan formlar klinik kimliksiz kalır → göç bir kez daha çalıştırılır.
3. **Eklenti yayını**: deneme kopyasındaki klinik süzgeci yayın kopyasına alınır, `node tools/release.js --push`.
   Tüm klinik bilgisayarları yeni sürüme geçmeli (güncelleyici kendiliğinden alır; ayarlar > "Bağlantıyı sına" klinik adını gösterir).
4. **Firebase konsolu**:
   - Firestore > Data: `rxalign_config/admins` belgesi, alan `emails` (array) = yönetici Gmail adresi.
   - Firestore > Rules: `firestore.rules` yapıştır > Publish.
5. **Firebase Authentication**:
   - Sign-in method > **Google** > Enable; public-facing name "Rxalign", destek e-postası.
   - Settings > Authorized domains > `rxalign.fgoapps.com` ekle.
   - Settings > User actions > **Enable create (sign-up)** aç (Google ile yeni hesap için şart). Böylece API ile e-posta/şifre
     hesabı da açılabilir, ama kaydı olmayan hesap hiçbir veriye erişemez (kurallar sınandı).
6. **Yönetim sayfası** (`/admin.html`, yönetici Gmail'iyle Google girişi): yeni kayıt ayarlarını kaydet (Açık, 14 gün, 3 tarayıcı);
   klinik hesabına plan "Yönetici", tarayıcı sınırı 0. Yöneticinin kendi Google hesabı ilk girişte kendi deneme kliniğini açar;
   FGO kayıtlarını görmesi isteniyorsa klinik kimliği `fgo` yapılır.
7. **Canlı deneme**: başka bir Gmail ile giriş → deneme kliniği boş açılır, FGO kayıtları görünmez; klinik hesabı her şeyi görür;
   eklenti listesi dolu gelir; yönetimden süreyi geçmişe çekince yalnız okuma.

## Sonraki aşama: kod koruması

Site bugün GitHub Pages'te ve depo (`firatgok/Rxalign`) herkese açık; kod koruması bunlar değişmeden anlamsız.
Plan: Netlify'a taşıma + derleme adımı (esbuild küçültme/karıştırma) + Netlify kenar fonksiyonu (giriş ekranı dışındaki
sayfa ve kodu yalnız geçerli Firebase oturum çerezi olan tarayıcıya verir) + depoyu özele alma (eklenti güncellemeleri için
ayrı açık yayın deposu; `docs/guvenlik-plani.md` bölüm 5).
