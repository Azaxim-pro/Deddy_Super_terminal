# Pro Market Terminal — Deddy Super Terminal

Terminal pasar profesional (crypto, saham, komoditas) dengan chart presisi,
indikator lengkap, trading simulasi, dan akun lokal. Berbasis React + Vite +
Express, dan **bisa diinstall sebagai Web App (PWA) fullscreen** ke perangkat.

## Fitur PWA (Install ke Perangkat)

- Pop-up instalasi otomatis muncul beberapa detik setelah terminal terbuka,
  saat browser menandai aplikasi bisa diinstall (Chrome/Edge/Android/ChromeOS),
  dan bisa dibuka kapan saja lewat **tombol mengambang "Install App"** di
  kanan-bawah layar (dengan titik hijau berkedip).
- Panduan instalasi manual untuk **iOS Safari** (Share > Tambah ke Layar Utama)
  dan browser lain.
- Setelah diinstall, aplikasi terbuka **fullscreen penuh** (kiri, kanan, atas,
  bawah) tanpa bilah alamat browser — sesuai manifest
  `display: fullscreen` + `display_override: ['fullscreen', 'standalone']`.
- Tombol **Layar penuh** di pop-up install untuk masuk fullscreen saat masih
  di browser.
- Service worker (Workbox) meng-cache aset agar buka berikutnya lebih cepat;
  "Nanti saja" pada pop-up memasang cooldown 24 jam.
- Ikon tersedia dalam versi biasa (192/512) dan **maskable** untuk Android,
  plus `apple-touch-icon` untuk iOS — digenerate otomatis saat build.

## Struktur Proyek

```
.
├── index.html              # Shell HTML + splash premount
├── src/
│   ├── main.tsx            # Entry React + registerSW (service worker) + PWAInstallGate
│   ├── App.tsx             # Shell terminal
│   ├── components/
│   │   ├── PWAInstallModal.tsx   # Pop-up instalasi web app
│   │   ├── PWAInstallGate.tsx    # Tombol install mengambang + auto pop-up
│   │   └── ...
│   ├── hooks/
│   │   └── usePWAInstall.ts      # beforeinstallprompt + fullscreen + iOS
│   └── ...
├── server.ts               # Express: static dist + proxy Binance/financial
├── server/                 # Modul proxy
├── public/
│   └── icon.svg            # Sumber desain ikon
├── scripts/
│   └── generate-pwa-icons.mjs  # Generator ikon PWA (tanpa dependency,
│                              # otomatis jalan saat `npm/bun run build`)
├── vite.config.ts          # Vite + vite-plugin-pwa (manifest, workbox)
└── package.json
```

Ikon PWA (`pwa-192x192.png`, `pwa-512x512.png`, `pwa-maskable-512x512.png`,
`apple-touch-icon.png`) **tidak disimpan di git** — semuanya digenerate
otomatis oleh `prebuild` setiap kali build, jadi repo tetap ringan dan bebas
file biner.

## Menjalankan Lokal

```bash
bun install          # atau: npm install
bun run dev          # dev server (http://localhost:3000)
```

## Build & Deploy Produksi

Aplikasi ini **butuh server** (proxy data Binance/finansial, WebSocket), jadi
tidak bisa hanya di-deploy sebagai file statis.

```bash
bun install          # atau: npm install
bun run build        # menghasilkan dist/ + manifest.webmanifest + sw.js
```

Serve hasil build dengan server Express:

```bash
NODE_ENV=production PORT=3000 bun run start
# atau dengan npm:
NODE_ENV=production PORT=3000 npm run start
```

Variabel lingkungan (lihat `.env.example`):

- `PORT` — port server (default 3000)
- `GEMINI_API_KEY` — opsional, untuk fitur AI
- `NODE_ENV=production` — wajib agar Express menyajikan `dist/`

### Deploy Docker

```bash
docker build -t pro-market-terminal .
docker run -p 3000:3000 -e NODE_ENV=production pro-market-terminal
```

### Deploy ke VPS

```bash
git clone https://github.com/Azaxim-pro/Deddy_Super_terminal.git
cd Deddy_Super_terminal
bun install && bun run build
NODE_ENV=production PORT=3000 pm2 start "bun run start" --name market-terminal
```

### Catatan

- PWA hanya dianggap *installable* saat di-serve via **HTTPS** (atau localhost)
  dengan manifest valid + service worker terdaftar — semua sudah disiapkan.
- Setelah deploy, buka URL di Chrome Android/Edge: pop-up "Install Pro Market
  Terminal" akan muncul otomatis beberapa detik setelah aplikasi terbuka.
- Untuk iOS: buka di Safari, pop-up menampilkan panduan 3 langkah.
