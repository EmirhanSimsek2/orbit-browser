# Orbit Browser

Ritim tasarım dilinden ilham alan, **Workspace başına izole konteyner oturumu**, **Ritim Tema Stüdyosu + kaydedilebilir tema şablonları**, **akıllı sekme uyutma (RAM tasarrufu)** ve **katmanlı/atomik snapshot yedekleme** odaklı özelleştirilebilir masaüstü tarayıcısı.

*A customizable workspace browser for Windows, built with Electron, React and TypeScript. The interface is in Turkish.*

> **Erken sürüm (v0.1.0):** Kişisel bir projedir. Bağımsız bir güvenlik denetiminden geçmedi, kurulum paketi ve otomatik güncellemesi yok. Önemli hesapların ve şifrelerin için kullanmadan önce [SECURITY.md](SECURITY.md) dosyasını oku.

![Orbit ana ekranı: kenar çubuğunda workspace, klasör ve sekmeler, sağda açık sayfa](docs/images/main.png)

| Bölünmüş görünüm | Komut paleti | Tema Stüdyosu |
| :---: | :---: | :---: |
| ![İki sayfa yan yana](docs/images/split-view.png) | ![Komut paleti](docs/images/command-palette.png) | ![Workspace tema ayarları](docs/images/theme-studio.png) |

## Özellikler

- **İzole Workspace Container'ları & Site İzinleri:** Her workspace kendi Electron oturumunda (`persist:ws-<id>`) çalışabilir; kamera, mikrofon, konum ve bildirim izinleri varsayılan reddedilir ve site/workspace bazlı onaylanır.
- **Ritim Paletleri & Tema Stüdyosu:** 7 dengeli Ritim paleti (Açık/Koyu/Sistem), opsiyonel 2B noktalı ortam ışığı pedi, buzlu cam/gren ayarları, WCAG AA kontrast garantisi ve adla kaydedilebilen Tema Şablonları.
- **Kayıp Korumalı Depolama:** Atomik kayıt (`maxWait` + Windows `EPERM/EBUSY` yeniden denemeleri), bozuk dosya karantinası (`.corrupt-<zaman>`), saatlik otomatik yedekler, katmanlı saklama (24 son + 14 günlük + korumalı silme öncesi yedekleri) ve JSON dışa/içe aktarma.
- **Günlük Tarayıcı Araçları & RAM Optimizasyonu:** Sayfa içi arama (`Ctrl+F`), site bazlı yakınlaştırma, İndirmeler paneli, tam ekran HTML5 video, hata/çökme/uyku ekranları, yazım denetimli tam düzenleme sağ tık menüsü, sürükle-bırak sekme sıralama, geçmiş korumalı sekme uyutma ve Chromium URL filtreli site bazlı reklam engelleyici.
- **Kayıtlı Şifreler:** Giriş bilgileri Windows hesabına bağlı olarak şifrelenir (`safeStorage` / DPAPI), yalnızca kaydedildikleri sitede ve sen tıklayınca doldurulur; kopyalamadan önce Windows doğrulaması istenir.

## Kurulum

Gerekenler: Windows (Windows 11'de geliştiriliyor), [Node.js](https://nodejs.org) 22.12 veya üzeri ve Git.

```bash
git clone https://github.com/EmirhanSimsek2/orbit-browser.git
cd orbit-browser
npm ci
npm start
```

`npm start` uygulamayı derler ve açar; ilk açılışta Electron da indirilir.

## Geliştirme & Test

```bash
npm run typecheck
npm test
npm run build
```

Mimari ve kurallar: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)

## Gizlilik

- Sekmeler, geçmiş, ayarlar ve şifreler bilgisayarında, `%APPDATA%\orbit-browser` altında tutulur.
- Adres çubuğuna yazılan aramalar, öneri almak için seçili arama motoruna (Google, DuckDuckGo veya Bing) gönderilir. Adresler ve yerel dosya yolları gönderilmez; gizli workspace'te öneri istenmez ve özellik ayarlardan kapatılabilir.
- Reklam engelleyici açıkken filtre listeleri internetten indirilir.

## Klavye Kısayolları

- `Ctrl+T` — Yeni sekme
- `Ctrl+W` — Aktif sekmeyi kapat
- `Ctrl+Shift+T` — Son kapatılan sekmeyi geri aç
- `Ctrl+L` — Yüzen Omnibar (adres, geçmiş, canlı öneriler)
- `Ctrl+K` — Komut Paleti (veya Omnibar'da `>`)
- `Ctrl+F` — Sayfada ara
- `Alt+S` veya `Ctrl+Shift+B` — Kenar çubuğunu daralt / genişlet
- `Alt+1`..`Alt+9` — Workspace'ler arası geçiş (UI odaktayken `Ctrl+1`..`Ctrl+9`)
- `Ctrl+Tab` / `Ctrl+Shift+Tab` — Sekmeler arası görsel sırayla geçiş
- `Ctrl+=` / `Ctrl+-` / `Ctrl+0` — Sayfa yakınlaştırma / sıfırlama
- `Alt+Sol` / `Alt+Sağ` — Geri / İleri
- `F12` — Geliştirici Araçları (DevTools)

## Lisans

[MIT](LICENSE)
