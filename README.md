# Qalam Studio

LMS kelas privat seni dan khat kaligrafi Arab. Aplikasi memakai Node.js, Express, EJS, dan PostgreSQL (pg).

## Menjalankan

Prasyarat: Node.js 22.13 atau lebih baru. Diuji pada Node 24.22.1.

```bash
npm install
npm start
```

Buka <http://localhost:3000>.

`npm run dev` menjalankan server dengan reload otomatis.

Saat pertama dijalankan, aplikasi membuat skema dan data demo di PostgreSQL (melalui `DATABASE_URL`) serta folder `uploads/`. Hentikan server dengan `Ctrl+C`.

## Akun demo

| Akun | Password | Keterangan |
| --- | --- | --- |
| `admin` | `admin123` | Pengajar |
| `salma` | `salma123` | Siswa aktif |
| `adiba` | `adiba123` | Siswa, sisa akses 3 hari |
| `rayhan` | `rayhan123` | Siswa, sisa akses 5 hari |
| `nadia` | `nadia123` | Siswa kedaluwarsa |

Ganti semua password demo sebelum dipakai sungguhan.

## Variabel lingkungan

| Variabel | Default | Keterangan |
| --- | --- | --- |
| `PORT` | `3000` | Port HTTP |
| `DATABASE_URL` | (wajib) | Connection string PostgreSQL, mis. `postgres://user:pass@host:5432/db?sslmode=require` |
| `MAX_DEVICES` | `2` | Batas sesi aktif per akun |
| `SESSION_DAYS` | `7` | Umur sesi login dalam hari |
| `COOKIE_SECURE` | `0` | Set `1` hanya jika situs memakai HTTPS |
| `HIDE_DEMO` | `0` | Set `1` untuk menyembunyikan akun demo di halaman login |

Set variabel di shell atau process manager sebelum `npm start`. Aplikasi tidak membaca file `.env`.

```bash
HIDE_DEMO=1 COOKIE_SECURE=1 npm start
```

Masa aktif siswa dihitung dari tanggal pendaftaran. Pengecekan massal berjalan tiap 00:00 WIB. Siswa melihat banner saat sisa akses 7 hari atau kurang.

## Keamanan

- Ganti password `admin123` dan semua akun demo. Jangan aktifkan akun demo di produksi.
- Pakai HTTPS. Set `COOKIE_SECURE=1` setelah HTTPS aktif.
- Set `HIDE_DEMO=1` agar daftar akun demo tidak tampil di halaman login.
- Jangan commit `.env` atau kunci. `.gitignore` sudah menutup `.env`, database, dan folder upload.
- File unggahan disimpan di disk lokal. Batasi akses folder `uploads/` dan cadangkan bersama `data/`.
- Pembaca PDF bersifat view-only di antarmuka, bukan DRM. Siswa yang berhak masih dapat meminta file aslinya.
- PostgreSQL mendukung banyak koneksi; atur `DATABASE_URL` sesuai deployment.
- Video demo adalah placeholder. Ganti dengan video kelas yang sebenarnya.
