# Backend LetsGoApp (Golang Edition) 🚀

Backend resmi **LetsGoApp** (Monitoring Logistik & Pergudangan PT PLN Services Kalimantan 2) yang dibangun ulang menggunakan bahasa **Golang** (Framework **Gin** + **GORM**) untuk performa tinggi, efisiensi memori (RAM ~20 MB), dan latensi ultra-cepat.

---

## 🛠️ Tech Stack & Fitur
* **Language & Framework**: Golang 1.25 + Gin Gonic.
* **Database & ORM**: Supabase PostgreSQL + GORM Connection Pool.
* **Security & Auth**: JWT Authentication (HS256) + Bcrypt Password Hashing.
* **Spreadsheet Export**: Excelize v2.
* **TUG-9 PDF**: Transaksi pemakaian material memakai formulir resmi TUG-9, diisi otomatis dari transaksi dan tanda tangan yang tersimpan.
* **In-Memory Cache**: Built-in Go concurrent thread-safe cache dengan TTL.
* **Deployment Ready**: Multi-stage Dockerfile memakai LibreOffice Calc headless untuk konversi TUG-9 XLSX ke PDF.

### PDF TUG-9

Transaksi TUG-9 diisi pada template XLSX resmi, baris item kosong dihapus, lalu LibreOffice Calc mengonversinya ke PDF. Formulir mempertahankan font, gaya, logo, dan format angka dari XLSX; header dicetak ulang pada setiap halaman. Semua nama penanda tangan diratakan ke tengah. Baris jabatan menampilkan “Menyetujui, {role_title}”, “Pemeriksa, {role_title}”, dan “Penerima, {role_title}”; jabatan diambil dari `warehouse_officers.role_title` berdasarkan akun/tahap dan gudang. Penerima yang belum memiliki pemetaan di tabel tersebut memakai fallback “Petugas Lapangan”. Tanda tangan TUG-9 dilakukan melalui konfirmasi akun yang sedang login tanpa gambar tanda tangan; identitas aktor dan waktu dicatat oleh RPC audit workflow. Urutan tanda tangan adalah Kepala Gudang, Pemeriksa, Penerima, lalu Manager pada bagian “Menyetujui”. Tahap yang dapat ditandatangani dikirim pada `tug9_can_sign_stage`, dan frontend mengaktifkan tombol hanya untuk tahap tersebut.

TUG-9 memakai `POST /api/transactions/{id}/signatures/{stage}/confirm` untuk signer internal; tahap Penerima v2 memakai tautan web eksternal. Tanda tangan Manager menyelesaikan workflow; setelah itu publikasi membuat PDF final dengan QR unik per penanda tangan, terletak di atas nama dan rata tengah. Setiap QR membuka halaman yang menampilkan nama, tahap/jabatan, waktu konfirmasi, status penerbitan, dan fingerprint PDF. Nama signer internal berasal dari akun yang tercatat pada audit workflow; nama dan jabatan Penerima eksternal berasal dari snapshot yang disimpan saat OTP terverifikasi dan persetujuan dicatat. Nama “Menyetujui” diambil dari nama lengkap akun Manager dan jabatan/unitnya. Jenis dokumen lain tetap menggunakan QR verifikasi dokumen umum dan tanda tangan gambar.

### Otorisasi penandatangan TUG-8 versi 2

Tanda tangan penerima TUG-8/TUG-9 v2 dilakukan melalui halaman web eksternal, bukan akun internal. Petugas berwenang membuat tautan dari detail transaksi; aplikasi Android membagikannya melalui chooser sistem, tanpa integrasi WhatsApp otomatis. Penerima memverifikasi nomor undangan dengan OTP, memilih profil yang sudah ada atau memasukkan data baru, lalu mengonfirmasi secara digital tanpa gambar tanda tangan. Untuk TUG-8, opsi tempat kerja berasal dari baris `warehouse_locations` yang terhubung ke gudang tujuan; untuk TUG-9, opsi hanya unit tujuan transaksi. Profil baru dan relasi tempat kerja dibuat hanya saat konfirmasi berhasil. Nama, jabatan, tempat kerja, nomor telepon, teks persetujuan, dan waktu signer disimpan sebagai snapshot terpisah; `recipient_name` pada formulir transaksi tidak ditimpa.

Tautan acak 256-bit disimpan dalam bentuk hash (salinan terenkripsi dipakai hanya untuk mengembalikan link yang sama pada retry), dibawa pada URL fragment, berlaku 24 jam, dan sekali pakai. OTP berlaku 5 menit; maksimal 5 pengiriman per tautan dan 5 percobaan verifikasi, dengan jeda kirim ulang minimal 60 detik. Endpoint publik dibatasi 30 request/menit per IP per replika, selain pembatasan per tautan di PostgreSQL. Webhook OTP mengirim JSON `destination`, `code`, dan `message` melalui HTTPS dengan `Authorization: Bearer ...` wajib dan `Idempotency-Key`. Webhook yang belum dikonfigurasi menyebabkan proses gagal tertutup.

Sebelum mengaktifkan fitur, jalankan migration additive `migrations/013_external_recipient_signing.sql` setelah `012`, uji seluruh alur dan transaksi koreksi di staging, lalu set `PUBLIC_RECIPIENT_SIGNING_BASE_URL`, `RECIPIENT_SIGNING_SECRET` (acak, minimal 32 byte), `RECIPIENT_OTP_WEBHOOK_URL`, dan `RECIPIENT_SIGNING_CONSENT_TEXT` yang sudah disetujui pemilik sistem. Token, OTP, nomor telepon, dan isi request tidak dicatat oleh access log aplikasi; aplikasi Android hanya memakai log HTTP level BASIC agar body tautan/nomor tidak terekspos.

Profil penerima dan snapshot tanda tangan berisi data pribadi; profil dinonaktifkan alih-alih dihapus dan snapshot harus mengikuti retensi dokumen perusahaan. Masa retensi hukum/operasional perlu ditetapkan pemilik sistem sebelum produksi; migration tidak menghapus data lama. Jangan melakukan rollback aplikasi ketika ada tautan aktif atau transaksi yang sudah menerima tanda tangan eksternal; hentikan penerbitan tautan baru, selesaikan/rekonsiliasi transaksi yang berjalan, dan pertahankan migration serta data.

Untuk signer internal TUG-8 v2, hanya username `sofyan.hartopo` yang boleh menandatangani sebagai Kepala Gudang dan tetap wajib ber-role `pic_gudang` serta memiliki cakupan gudang asal; Pemeriksa harus ber-role `pemeriksa` dan bercakupan gudang asal; Manager harus berwenang atas gudang tujuan. Detail TUG-8 mengirim `tug8_can_sign_stage` dan `tug8_can_manage`; TUG-9 memakai `tug9_can_sign_stage`. Server memvalidasi ulang otorisasi dan status workflow.

PDF TUG-8 dibuat dari `pkg/pdf/Tamplate TUG/Template TUG-8.xlsx` (nama sheet internal template tetap `TUG-9`). Renderer mempertahankan layout, logo, caption, dan style signer dari template, menyesuaikan area cetak dengan jumlah item, lalu mengisi nilai transaksi serta nama/QR signer pada slot yang tersedia. Jabatan signer ditampilkan di atas QR dari `role_title`, kecuali Sofyan Hartopo yang mempertahankan jabatan bawaan template. Publikasi TUG-8 v2 memerlukan Kepala Gudang, Pemeriksa, Penerima eksternal, dan Manager; tahap Verifikasi tidak diwajibkan. Jalankan migration secara berurutan: `migrations/009_tug8_signature_workflow_v2.sql`, `migrations/010_tug8_recipient_pic_destination.sql`, `migrations/011_tug8_warehouse_head_sofyan_only.sql`, `migrations/012_tug8_v2_publication_signatures.sql`, lalu `migrations/013_external_recipient_signing.sql`. Uji seluruh fungsi dan penomoran di staging terlebih dahulu.

Image Docker produksi memasang `libreoffice-calc` dan `fonts-liberation`. Untuk server non-Docker, instal LibreOffice Calc dan pastikan `soffice` tersedia pada `PATH`, atau atur `LIBREOFFICE_PATH` ke executable-nya. Konversi memakai profil sementara terpisah dan batas waktu 60 detik.

### Workflow TUG-3/TUG-4

Untuk Pengadaan KHS/KR dan SPK, form TUG 3/4 mengambil daftar awal material dari `public.contract_items` setelah nomor kontrak dipilih atau diketik lengkap. Jalankan `migrations/031_contract_items.sql`, lalu impor snapshot Database KR/SPK dengan CSV yang disediakan pemilik data. Contoh dari direktori `backend-go`:

```powershell
go run ./cmd/import-contract-items -kr "C:\path\Database KR.csv" -spk "C:\path\Database SPK.csv"
go run ./cmd/import-contract-items -kr "C:\path\Database KR.csv" -spk "C:\path\Database SPK.csv" -apply
```

Jalankan perintah pertama lebih dahulu: default-nya dry-run dan tidak menulis ke database. Dry-run melaporkan kontrak yang sudah ada, kontrak baru yang akan dibuat, vendor/area yang belum cocok ke katalog, serta kode material yang belum cocok. `-apply` hanya menambahkan kontrak yang belum ada (tanpa mengubah kontrak yang sudah ada), menghubungkan vendor jika namanya cocok dengan katalog dan gudang jika `Area/UL` cocok secara unik dengan nama gudang, lalu mengganti snapshot impor sebelumnya hanya untuk sumber yang disertakan. Penambahan kontrak dan snapshot material dilakukan dalam satu transaksi. Vendor yang belum ada di katalog tidak dibuat otomatis; area yang tidak cocok atau ambigu tidak dihubungkan. Gunakan `-parse-only` untuk memvalidasi CSV tanpa koneksi database. Baris lanjutan CSV mewarisi nomor kontrak dari baris sebelumnya; footer ringkasan diabaikan; daftar material berulang yang identik dilewati meski metadata tanggal/status header berbeda, sedangkan daftar berulang yang berbeda menghentikan impor untuk ditinjau. Baris yang kode materialnya belum cocok dengan katalog tetap disimpan sebagai snapshot, tetapi pengguna harus menggantinya dengan material katalog sebelum mengirim transaksi. Jangan commit CSV yang berisi data kontrak ke repository.

Jika Penerima TUG-3 yang ber-role PIC Gudang juga tercantum dalam roster TUG-4, tanda tangan TUG-3 tersebut digunakan kembali sebagai tanda tangan anggota tanpa meminta TTD ulang.

Saat TUG 3/4, TUG 8, TUG 9, atau TUG 10 dibuat, backend otomatis mencatat tahap tanda tangan internal yang memang cocok dengan akun pembuat dan penugasan gudangnya; tahap yang sudah tercatat dilewati walaupun bukan urutan pertama. Penerima OTP eksternal TUG 8/9 tidak ditandatangani otomatis. Catatan menggunakan identitas akun dan audit waktu server, bukan gambar tanda tangan tulisan tangan. TUG 9 baru memakai workflow v2. Jalankan `migrations/030_creator_auto_signatures.sql` setelah `029_tug5_request_notifications.sql` dan sebelum deploy backend yang memakainya.

TUG-3 dan TUG-4 diterbitkan sebagai dua PDF terpisah dengan nomor transaksi yang sama. TUG-3 diterbitkan setelah tahap Kepala Gudang, Pemeriksa, Penerima PIC Gudang, dan Manager selesai serta foto barang dan surat jalan tersedia. Penerima TUG-3 menandatangani langsung dengan akun ber-role `pic_gudang` yang memiliki cakupan gudang tujuan; tautan eksternal/OTP tidak digunakan. Untuk TUG-4, lima anggota roster harus tercatat: tanda tangan Kepala Gudang `sofyan.hartopo` dipakai kembali sebagai Anggota 2; jika Pemeriksa atau Manager TUG-3 juga tercantum sebagai anggota lain, identitas, jabatan, dan waktu tanda tangan TUG-3 dipakai kembali sehingga tidak perlu tanda tangan ulang. Anggota yang belum terwakili menandatangani berurutan. Manager menerbitkan PDF setelah kelima anggota terpenuhi, tanpa tanda tangan ulang TUG-4. Nama/jabatan anggota mengikuti roster kategori proyek. Jabatan Kepala Gudang dan Norman dibaca dari `warehouse_officers.role_title`; Norman hanya dapat menandatangani sebagai anggota yang tercantum dan harus memiliki penugasan gudang lokal yang aktif, bukan akses global. Setiap PDF memiliki QR verifikasi dokumen dan QR unik untuk penanda tangan yang tercetak pada PDF tersebut. Tanggal kontrak hanya ditampilkan dari master kontrak. Stok masuk satu kali setelah foto barang dan surat jalan tersedia, tanpa menunggu tanda tangan selesai. Jalankan migration `015` sampai `022` secara berurutan; migration 017 juga memerlukan `migrations/004_document_verifications.sql` dan `migrations/006_document_signature_verifications.sql` lebih dahulu. `scripts/testing_phone_defaults.sql` adalah script manual khusus database testing dan tidak dijalankan oleh migration runner.

Notifikasi WhatsApp dikirim melalui Whacenter setelah kedua PDF final tersedia. Pesan hanya menyebut nomor dokumen dan mengarahkan penerima ke aplikasi; tautan PDF tidak dikirim lewat provider. Atur `WHACENTER_DEVICE_ID` dan `WHACENTER_RECIPIENT` pada environment deployment; gunakan nomor penerima yang ditetapkan pemilik proses dan jangan commit device ID ke repository. Status pengiriman dicatat pada `wa_notification_status`, sedangkan `wa_last_sent_at` hanya diisi setelah provider menerima pengiriman sukses. Kegagalan pengiriman ditampilkan pada detail transaksi dan tidak membatalkan penerbitan PDF.

### Verifikasi dokumen

Migrasi `migrations/004_document_verifications.sql` menyiapkan penyimpanan versi dokumen, hash token, SHA-256 PDF, snapshot penandatangan, dan status publikasi. Jalankan juga `migrations/005_tug9_manager_approval_last.sql` untuk memindahkan persetujuan Manager ke tahap terakhir dan `migrations/006_document_signature_verifications.sql` untuk menyimpan hash token verifikasi unik tiap penanda tangan. Sebelum memakai aksi `PUBLISH`, jalankan migrasi tersebut dan atur `PUBLIC_VERIFICATION_BASE_URL` ke URL kanonis halaman verifikasi. Untuk pengujian melalui HP di jaringan lokal, gunakan IP LAN komputer backend (sama host/port yang dipakai aplikasi, misalnya `http://192.168.22.247:5000`), bukan `localhost`; gunakan HTTPS yang dapat dijangkau di produksi. Endpoint publik JSON tersedia di `/api/public/document-verifications/{token}` dan halaman responsif di `/verify/{token}`. PDF TUG-9 baru menggunakan QR unik masing-masing penanda tangan; PDF jenis lain tetap menggunakan QR dokumen umum. PDF yang sudah berstatus `COMPLETED` tidak dibuat ulang otomatis, sehingga perubahan QR/layout berlaku untuk PDF yang diterbitkan setelah perubahan. Token pada URL adalah rahasia bearer; access log API meredaksi token dan log reverse proxy/hosting juga harus dikonfigurasi untuk meredaksinya.

### Akses Norman lintas gudang/unit

Jalankan `migrations/007_norman_global_pic_inspector.sql` setelah migrasi `005` dan `006`. Migrasi ini menargetkan akun Norman `c94a019f-e774-481b-845d-564e908cb3bf`, mencatat role PIC Gudang dan Pemeriksa lintas gudang pada `global_warehouse_officer_roles` (tanpa melanggar batasan satu akun per baris di `warehouse_officers`), serta memberi akses data lintas gudang. API memuat kedua role dari penugasan aktif ke JWT; Norman harus login ulang setelah migrasi agar token memuat role dan cakupan terbaru.

---

## 📂 Struktur Proyek
```text
backend-go/
├── cmd/api/main.go          # Entry point server HTTP & routing
├── internal/
│   ├── config/              # Environment config loader (.env)
│   ├── database/            # PostgreSQL Connection Pool (GORM)
│   ├── middleware/          # JWT Auth & Role-based Access Control (RBAC)
│   ├── model/               # Skema Struct Entitas (Master, Transaksi, Opname)
│   └── handler/             # Controllers (Auth, Master, Item, Inventory, Transaction, Opname)
├── pkg/
│   ├── cache/               # Memory Cache TTL
│   └── utils/               # JWT token & Password hasher
├── Dockerfile               # Multi-stage production container
├── go.mod
└── .env.example
```

---

## Deploy dengan Docker

Image produksi menjalankan API sebagai pengguna non-root dan sudah menyertakan LibreOffice Calc. Untuk menjalankan lokal atau pada VM Docker:

1. Salin `.env.example` menjadi `.env`, lalu isi `DATABASE_URL`, `JWT_SECRET` acak minimal 32 karakter, dan `CORS_ORIGINS` dengan origin aplikasi yang benar. Jangan commit `.env` atau menaruh secret di Docker image.
2. Jalankan `docker compose up --build -d`.
3. Periksa startup dengan `docker compose logs -f api`; API tersedia pada port yang disetel melalui `PORT` (default `5000`).


Compose membuat named volume `uploads` agar tanda tangan, foto inspeksi, dan PDF tetap ada setelah container dibuat ulang. Hentikan layanan dengan `docker compose down`; jangan gunakan `docker compose down -v` kecuali memang ingin menghapus volume dan seluruh berkas tersebut.

Untuk layanan hosting berbasis Docker, deploy dari repository ini dan konfigurasi environment variable yang sama. Pasang disk/volume persisten yang dapat ditulis oleh UID `10001` pada path `/app/uploads`; atur `LIBREOFFICE_PATH=/usr/bin/soffice`. Jangan gunakan filesystem sementara untuk produksi. Karena berkas saat ini disimpan lokal, jalankan satu replika backend pada satu volume persisten. Untuk autoscaling atau beberapa replika, pindahkan penyimpanan unggahan ke object storage sebelum menambah replika.

## Deploy ke Vercel

Vercel memakai Container Runtime (Beta) untuk menjalankan Dockerfile. Buat project Vercel dengan **Root Directory** `backend-go`; `vercel.json` memilih preset Container. Set environment variable `PORT=5000` karena API dan Dockerfile saat ini menggunakan port tersebut, lalu atur environment variable aplikasi yang diwajibkan seperti `DATABASE_URL` dan `JWT_SECRET` lewat Project Settings Vercel, bukan di repository.

Foto, tanda tangan, dan PDF disimpan di bucket **private** Supabase Storage yang terpisah: `transaction-inspection` untuk foto, `transaction-signatures` untuk tanda tangan, dan `transaction-documents` untuk PDF. Backend memetakan referensi file ke bucket yang sesuai; buat ketiga bucket tersebut di Supabase Dashboard → Storage. Batas bucket harus sesuai dengan API: inspection maksimal 10 MB (JPEG/PNG/WEBP), signatures maksimal 5 MB (JPEG/PNG), dan documents maksimal 20 MB (PDF). Set `SUPABASE_URL` dan `SUPABASE_SERVICE_ROLE_KEY` di environment Vercel; service-role key hanya digunakan server dan tidak boleh dimasukkan ke aplikasi Android atau repository. Backend membaca berkas private dan menyajikannya melalui URL API `/uploads/...`, sehingga bucket tidak perlu dibuat public atau diberi policy untuk akses anonim. Endpoint `/uploads/...` tetap tidak meminta login seperti perilaku sebelumnya; anggap URL file dapat diakses siapa pun yang memilikinya. File di filesystem lokal hanya bersifat sementara pada Vercel.

Penyimpanan aplikasi tidak lagi memerlukan kredensial OAuth Google Drive. File lama yang masih hanya berada di Google Drive tidak otomatis dipindahkan ke Supabase Storage; migrasikan file tersebut sebelum menghapus sumber/akses Drive jika masih diperlukan. `vercel.json` menjalankan worker notifikasi terpisah sebagai Vercel Daemon di region Singapore (`sin1`); API tidak menjalankan polling worker saat berada di Vercel. Gunakan deployment preview untuk memeriksa API dan berkas setelah migrasi. File `.env*` dan `uploads/` dikecualikan dari upload Vercel.

Notifikasi push TUG 5 untuk permintaan baru dikirim satu kali kepada akun aktif ber-role PIC Gudang/Kepala Gudang, Pemeriksa, dan Manager yang primary warehouse atau penugasan gudangnya cocok dengan gudang unit tujuan. Kepala Gudang mengikuti pemetaan akun PIC Gudang yang berlaku untuk gudangnya; semua permintaan dari unit di gudang tersebut akan masuk ke akun yang sama. Jalankan `migrations/029_tug5_request_notifications.sql` setelah `028`; migration menandai transaksi lama sebagai riwayat agar tidak dikirim notifikasi massal. Worker mendeteksi permintaan baru dari database secara berkala, sehingga penulisan dari sumber selain API juga terpantau. Fitur ini memakai konfigurasi Firebase yang sudah ada dan tidak membutuhkan environment variable baru.

Respons JSON `GET /api/...` memakai ETag dan `Cache-Control: private, no-cache, must-revalidate`. Klien Android menyimpan respons secara lokal dan mengirim validator pada permintaan berikutnya; jika isi respons tidak berubah, server membalas `304 Not Modified` tanpa mengirim ulang data. Respons tetap dibatasi oleh parameter halaman/filter yang diminta. Endpoint ekspor tidak memakai middleware ini.

### Akses baca langsung Android ke Supabase

Monitoring Logistik (persediaan/transaksi) dan Master Data (unit/barang) dapat dibaca Android melalui PostgREST dengan RLS gudang; penulisan, ekspor, dan layar lain tetap melalui Go. Jalankan `migrations/032_mobile_read_scope.sql` dan `migrations/033_remove_duplicate_indexes.sql` pada database. Token Supabase berumur lima menit diterbitkan melalui `GET /api/auth/supabase-token` setelah backend memvalidasi sesi Go dan status akun aktif. Atur `SUPABASE_JWT_SECRET` hanya di environment backend dan samakan dengan secret penandatanganan JWT yang diterima proyek Supabase. Jangan pernah mengirim secret ini atau `SUPABASE_SERVICE_ROLE_KEY` ke Android. Jika secret belum tersedia, Android memakai endpoint baca Go yang telah dibatasi scope gudang.
