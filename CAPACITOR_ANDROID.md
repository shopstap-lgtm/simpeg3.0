# Build APK Android dengan Capacitor — SIMPEG Korwil 2.0

Konfigurasi Capacitor sudah disiapkan di `capacitor.config.json` (mode **Live Server URL**, sehingga update web di server Armbian langsung tampil di aplikasi Android tanpa perlu build ulang APK).

## Langkah Build APK Android

1. Buka `capacitor.config.json` dan ganti `server.url` (`https://simpeg.example.com`) dengan URL domain/IP Armbian Anda.
2. Install dependency Capacitor (di PC lokal yang memiliki Node.js & Android Studio / Android SDK):
   ```bash
   npm install @capacitor/core @capacitor/cli @capacitor/android
   ```
3. Tambahkan platform Android (sekali saja):
   ```bash
   npx cap add android
   ```
4. Sinkronkan konfigurasi:
   ```bash
   npx cap sync android
   ```
5. Build APK:
   - **Via Android Studio:** jalankan `npx cap open android` lalu pilih **Build > Build Bundle(s) / APK(s) > Build APK(s)**.
   - **Via CLI (Gradle):**
     ```bash
     cd android
     ./gradlew assembleDebug
     ```
     File APK hasil build berada di `android/app/build/outputs/apk/debug/app-debug.apk`.
