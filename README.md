# Orbit Browser

Ritim tasarım dilinden ilham alan, **Workspace başına izole konteyner oturumu**, **Ritim Tema Stüdyosu + kaydedilebilir tema şablonları**, **akıllı sekme uyutma (RAM tasarrufu)** ve **katmanlı/atomik snapshot yedekleme** odaklı özelleştirilebilir masaüstü tarayıcısı.

## Özellikler

- **İzole Workspace Container'ları & Site İzinleri:** Her workspace kendi Electron oturumunda (`persist:ws-<id>`) çalışabilir; kamera, mikrofon, konum ve bildirim izinleri varsayılan reddedilir ve site/workspace bazlı onaylanır.
- **Ritim Paletleri & Tema Stüdyosu:** 7 dengeli Ritim paleti (Açık/Koyu/Sistem), opsiyonel 2B noktalı ortam ışığı pedi, buzlu cam/gren ayarları, WCAG AA kontrast garantisi ve adla kaydedilebilen Tema Şablonları.
- **Kayıp Korumalı Depolama:** Atomik kayıt (`maxWait` + Windows `EPERM/EBUSY` yeniden denemeleri), bozuk dosya karantinası (`.corrupt-<zaman>`), saatlik otomatik yedekler, katmanlı saklama (24 son + 14 günlük + korumalı silme öncesi yedekleri) ve JSON dışa/içe aktarma.
- **Günlük Tarayıcı Araçları & RAM Optimizasyonu:** Sayfa içi arama (`Ctrl+F`), site bazlı yakınlaştırma, İndirmeler paneli, tam ekran HTML5 video, hata/çökme/uyku ekranları, yazım denetimli tam düzenleme sağ tık menüsü, sürükle-bırak sekme sıralama, geçmiş korumalı sekme uyutma ve Chromium URL filtreli site bazlı reklam engelleyici.

## Geliştirme & Test

```bash
npm run typecheck
npm test
npm run build
npm start
```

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
