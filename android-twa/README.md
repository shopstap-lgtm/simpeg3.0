# Android APK (TWA / Bubblewrap) — SIMPEG Korwil 2.0

Aplikasi web SIMPEG sudah dilengkapi:
- `public/manifest.json` (Web App Manifest)
- `public/sw.js` (Service Worker ringan untuk PWA & TWA)
- `/.well-known/assetlinks.json` (Digital Asset Links untuk mode layar penuh tanpa address bar Chrome)

## Cara Build APK Android (TWA)

1. Pastikan **Node.js 18+**, **JDK 17**, dan **Android SDK** tersedia (atau biarkan Bubblewrap mengunduh Android SDK otomatis saat init).
2. Ganti domain `simpeg.example.com` di `twa-manifest.json` dengan domain HTTPS Armbian Anda.
3. Jalankan perintah berikut di folder `android-twa/`:
   ```bash
   npx @bubblewrap/cli update
   npx @bubblewrap/cli build
   ```
4. Bubblewrap akan menghasilkan `app-release-signed.apk` (dan `app-release-bundle.aab`).
5. Untuk menghilangkan address bar Chrome di dalam TWA, ambil SHA-256 fingerprint dari keystore Anda:
   ```bash
   npx @bubblewrap/cli fingerprint
   ```
   Lalu set environment variable di server Armbian (`.env`):
   ```env
   ANDROID_PACKAGE_NAME=id.bekasikab.simpeg.twa
   ANDROID_SHA256_FINGERPRINT=AA:BB:CC:...
   ```
   Kemudian restart PM2 `simpeg`.
