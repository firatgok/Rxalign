# Rxalign: Google girişi, klinikler, deneme süresi, ekip ve yönetim

Alignreport'taki (fgoapps.com) hesap/deneme sisteminin Rxalign uyarlaması. Fark: Rxalign'ın verisi Firestore'da olduğundan
lisans ayrı bir sunucuda değil, Firebase içinde tutulur ve **veritabanı kuralları veriyi doğrudan kliniğe ve lisansına bağlar**
(erişim kapatılınca bir sonraki okumada kesilir). Cloudflare/D1 ya da hizmet hesabı anahtarı yok. Tek veritabanı; her klinik
yalnız kendi kayıtlarını görür, kliniklerin ayrı veritabanı kurmasına gerek yoktur.

## Nasıl çalışır

- Site açılınca giriş ekranı: **Google ile giriş yap** (önerilen) ya da **klinik hesabıyla e-posta/şifre** (mevcut hesaplar).
- Google ile ilk girişte seçim:
  - **Yeni klinik oluştur**: klinik adı yazılır, kişi kliniğin sahibi olur, deneme başlar (varsayılan 14 gün).
  - **Mevcut kliniğe katıl**: kliniğin ana e-postası (sahibin Rxalign hesabı) yazılır, istek bekler. Sahip **Ayarlar > Klinik ve
    ekibim**'den onaylayınca kişi kliniğin kayıtlarını görür. E-posta yazmak tek başına erişim vermez.
- **Lisans kliniğe aittir**: deneme, ücretli, süre ve kapatma bütün ekibi birlikte etkiler. Süre dolunca klinik **yalnız okur**
  (kayıtları görür, PDF alır; yeni form, düzenleme, silme, giriş işareti yok). Sol altta "Deneme · N gün kaldı" etiketi.
- **Cihaz sınırı kliniğe aittir** (varsayılan 5; 0 = sınırsız). Kliniğin herhangi bir hesabı yeni bir tarayıcıdan girince o tarayıcı
  kliniğin listesine eklenir; sınır dolunca yeni tarayıcı açılmaz. Sahip Ekibim'den, yönetici yönetim sayfasından çıkarır.
  Aynı bilgisayarda Chrome ve Edge iki cihaz sayılır; tarayıcı verisini silmek yeni cihaz sayılır.
- Sahip Ekibim'de: bekleyen istekler (onayla/reddet), ekip (üyeyi çıkar), cihazlar (çıkar), klinik adı.
- PDF'lerin her sayfasının altına "Rxalign · Licensed to <e-posta>".
- IDS Yardımcısı: sitede giriş yapılınca oturum eklentiye aktarılır; eklenti hesabın kliniğini kendisi bulur, yalnız o kliniğin
  formlarını okur (`runQuery`, `clinicId`).
- Firebase'e giden kişisel bilgi: e-posta, ad, tarayıcı türü, rastgele tarayıcı kimliği. Yönetici hasta formlarını **göremez**.

## Veri modeli

| Yer | Alanlar |
|---|---|
| `rxalign_clinics/{clinicId}` | name, ownerUid, ownerEmail, plan (trial/free/paid/admin), status (active/revoked), expiresAt (yoksa süresiz), maxDevices, devices {kimlik: {name, uid, email, at}}, createdAt, note |
| `rxalign_users/{uid}` | email, name, clinicId ('' = bağlı değil), role (owner/member), status (active/pending/revoked), joinEmail (katılma isteği), createdAt, lastSeenAt, note |
| `rxalign_config/app` | signup (open/approval/closed), trialDays, defaultDevices — yönetim sayfasından |
| `rxalign_config/admins` | emails [..] — **yalnız Firebase konsolundan** yazılır (e-posta depoya girmesin diye) |
| `invisalign_forms/{id}` | + clinicId |
| `rxalign_settings/ui_<clinicId>`, `form_defaults_<clinicId>` | klinik başına ayarlar |

Yeni kliniğin klinik kimliği sahibinin hesap kimliğidir. Eski klinik `fgo`: klinik kaydı yoksa etkin, süresiz ve cihaz sınırsız
sayılır; yönetim sayfasında "Klinik kaydı aç" ile kaydı açılınca ad, plan ve cihaz listesi yönetilir. Eski biçimli hesap kaydı
(status yok) etkin sayılır.

## Dosyalar

- `js/auth.js` — giriş ekranı, yeni klinik / katılma seçimi, klinik lisansı, cihaz kaydı, süre etiketi,
  `RxAuth.formsQuery()` / `settingsRef()` / `blockWrite()` / `isOwner()` / `licenseLine()`.
  Yerelde `?rxdemo=choice` seçim ekranını sahte hesapla gösterir.
- `js/team.js` + `settings.html` — Klinik ve ekibim bölümü.
- `admin.html` — yönetim sayfası (`/admin.html`): yeni klinik ayarları, klinikler (plan, süre, durum, cihaz sınırı, cihazlar),
  hesaplar (hangi kliniğin kayıtlarını gördüğü listeden seçilir, rol, durum).
- `firestore.rules` — sürüm 2. Sınamalar: `tools/rules-test` (emülatör, 16 senaryo; çalıştırma notu dosyanın başında).
- `tools/klinik-gocu.html` — tek seferlik göç (10 Ara 2026'da yapıldı: 156 form `fgo`).
- `ids-extension-deneme/src/background.js` — klinik süzgeçli liste (`clinicIdFor`, `runFormsQuery`).

## Yayın sırası (her adım ayrı onayla)

Sıra önemli: eski eklenti (0.35.3) formları süzgeçsiz listeler; sürüm 2 kuralları yayınlanınca bu liste reddedilir.

1. ~~Göç~~ — yapıldı (10 Ara 2026). Site yayını ile göç arasında açılan formlar klinik kimliksiz kalır → yayından sonra göç
   sayfası bir kez daha çalıştırılır (zararsız).
2. **Site yayını**: dal main'e alınır ve push edilir (GitHub Pages). Sürüm 1 kurallarında da çalışır.
3. **Eklenti yayını**: deneme kopyasındaki klinik süzgeci yayın kopyasına alınır, `node tools/release.js --push`.
   Tüm klinik bilgisayarları yeni sürüme geçmeli (ayarlar > "Bağlantıyı sına" klinik adını gösterir).
4. **Firebase konsolu**:
   - Firestore > Data: `rxalign_config/admins` belgesi, alan `emails` (array) = yönetici Gmail adresi.
   - Firestore > Rules: `firestore.rules` yapıştır > Publish.
5. **Firebase Authentication**:
   - Sign-in method > **Google** > Enable; public-facing name "Rxalign", destek e-postası.
   - Settings > Authorized domains > `rxalign.fgoapps.com` ekle.
   - Settings > User actions > **Enable create (sign-up)** aç (Google ile yeni hesap için şart). API ile e-posta/şifre hesabı da
     açılabilir hale gelir, ama kaydı olmayan hesap hiçbir veriye erişemez ve kendi kaydını yalnız Google ile açabilir (sınandı).
6. **Yönetim sayfası** (`/admin.html`, yönetici Gmail'iyle): yeni klinik ayarlarını kaydet (Açık, 14 gün, 5 cihaz);
   `fgo` için "Klinik kaydı aç" (sınırsız, cihaz 0). Yöneticinin Google hesabı FGO kayıtlarını görecekse: siteye Google'la gir →
   "Mevcut kliniğe katıl" → `doktor@firatgok.com.tr` → o hesapla Ayarlar > Ekibim'den onayla.
7. **Canlı deneme**: başka bir Gmail ile yeni klinik → boş açılır, FGO kayıtları görünmez; katılma isteği → onay → kayıtlar görünür;
   eklenti listesi dolu gelir; yönetimden süreyi geçmişe çekince yalnız okuma.

## Sonraki aşama: kod koruması

Site bugün GitHub Pages'te ve depo (`firatgok/Rxalign`) herkese açık; kod koruması bunlar değişmeden anlamsız.
Plan: Netlify'a taşıma + derleme adımı (esbuild küçültme/karıştırma) + Netlify kenar fonksiyonu (giriş ekranı dışındaki
sayfa ve kodu yalnız geçerli Firebase oturum çerezi olan tarayıcıya verir) + depoyu özele alma (eklenti güncellemeleri için
ayrı açık yayın deposu; `docs/guvenlik-plani.md` bölüm 5).

## Satış öncesi açıklar

- Ödeme sağlayıcısı yok: plan/süre şimdilik yönetim sayfasından elle.
- Firebase ücretsiz kotası (günde 50 bin okuma / 20 bin yazma) birkaç kliniğe yeter; büyüyünce Blaze planı.
- KVKK: başka kliniklerin hasta verisi bu projede durur (veri işleyen sözleşmesi, aydınlatma metni, verinin bölgesi).
- Eklentinin fotoğraf yerleştirmesi Anthropic API kullanır: anahtar/maliyet modeli kararı.
