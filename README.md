# Research Orchestrator

Riset otomatis dari rencana penelitian sampai makalah PDF, dibangun di atas [T3 Code](https://github.com/pingdotgg/t3code). Masukannya satu folder yang berisi rencana penelitian. Beberapa agen (Claude, GPT, Gemini) merancang, menulis kode, menjalankan eksperimen, menganalisis, dan menulis makalah, lalu saling meninjau hasilnya.

Agen memakai CLI resmi masing-masing (Claude Code, Codex, Antigravity) dengan langganan Anda, tanpa biaya API.

## Alur

1. **Rencana**: agen menilai rencana dan memeriksa data. Jika ada yang kurang, riset berhenti dan bertanya.
2. **Rancangan**: hipotesis, metrik, dan aturan keputusan ditetapkan sebelum ada hasil. *Anda menyetujui.*
3. **Eksperimen**: pilot, lalu eksperimen utama. *Anda menyetujui setelah pilot.* Agen dapat mengusulkan eksperimen tambahan.
4. **Analisis**: setiap angka dicocokkan dengan berkas hasil oleh program, bukan oleh agen.
5. **Makalah**: LaTeX dan PDF. Rujukan diperiksa ke Crossref dan arXiv. *Anda menyetujui.*

Setiap tahap kerja ditinjau oleh model dari penyedia lain jika tersedia.

## Isi repo

| Lokasi | Isi |
| --- | --- |
| `workflows/research.ts` | Koordinator: urutan tahap, tugas agen, dan titik persetujuan |
| `workflows/research/` | Memori, eksperimen, pemeriksaan angka dan rujukan, serta tesnya |
| `t3code/` | T3 Code (commit `8e08b98a`) dengan halaman Research dan auto route |
| `Mulai.command`, `Mulai.bat` | Klik dua kali untuk membuka aplikasi di Mac atau Windows |
| `bungkus.ts` | Membuat zip siap pakai untuk dibagikan |
| `*.ps1` | Skrip PowerShell untuk pengembangan di Windows |

Folder `.repos` milik T3 Code tidak disertakan karena hanya berisi salinan kode rujukan.

## Membagikan ke orang lain

```
node bungkus.ts
```

Perintah ini membuat `bungkusan/Research-Orchestrator-mac-arm64.zip` dan `Research-Orchestrator-win-x64.zip`, berisi aplikasi, Node, uv, dan Tectonic. Untuk Mac Intel: `node bungkus.ts mac-x64`. Paket Mac hanya bisa dibuat di Mac. Susun ulang aplikasinya lebih dahulu jika kode di `t3code` berubah.

Penerima mengekstrak zip lalu mengklik dua kali `Mulai.command` (Mac) atau `Mulai.bat` (Windows). Penerima tetap perlu memasang satu CLI agen dan masuk dengan akunnya sendiri. Petunjuknya ada di `BACA-DULU.txt`.

Bagikan zip dari `bungkusan/`, bukan folder repo ini: `.t3-dev` di repo berisi kredensial Anda. Data paket tersimpan di `~/.research-orchestrator`, di luar folder paket.

## Memasang dari kode

Diperlukan Mac atau Windows, Git, Node.js 24 atau lebih baru, [pnpm](https://pnpm.io), [uv](https://docs.astral.sh/uv/), dan [Tectonic](https://tectonic-typesetting.github.io). Pasang dan masuk ke sedikitnya satu CLI agen: Claude Code, Codex, atau Antigravity.

```powershell
git config --global core.longpaths true
git clone https://github.com/muhammad-zainal-muttaqin/Research-Orchestrator.git
cd Research-Orchestrator\t3code
pnpm install
cd ..
.\jalankan.ps1
```

Di Mac, setelah `git clone`:

```sh
cd Research-Orchestrator/t3code
pnpm install
pnpm exec vp run --filter '@t3tools/web' --filter t3 build
cd ..
./Mulai.command
```

Penyusunan pertama memakan waktu sekitar satu menit.

Jika Claude Code Anda diarahkan ke layanan lain, `claude-anthropic.json` mengembalikannya ke Anthropic. Berkas itu dipakai lewat Settings > Providers > Claude, pada argumen peluncuran `--settings`.

## Menjalankan

1. `.\jalankan.ps1` membuka T3 Code versi riset. Datanya tersimpan di `.t3-dev`, terpisah dari T3 Code harian. Setelah kode di `t3code` berubah, jalankan `.\jalankan.ps1 -Bangun`. Perubahan di `workflows` langsung terbaca.
2. Settings > Threads > Auto route: atur urutan model. Model utama dipakai sampai kuotanya habis, lalu model berikutnya melanjutkan thread yang sama.
3. Web terbuka sendiri setelah aplikasi siap; `.\buka.ps1` membukanya lagi. Halaman pertamanya **Research**; T3 Code biasa ada di **Code** di kiri bawah. Isi folder riset, lalu klik **Start research**. Cara lain lewat terminal: `.\riset.ps1 'D:\folder-riset'`. Folder minimal berisi rencana penelitian (`.docx`, `.pdf`, `.md`, `.txt`, atau `.tex`).

Persetujuan diminta pada tiga titik: rancangan, setelah pilot, dan draf makalah. Tambahkan `-TanpaPersetujuan` untuk melewatinya.

## Halaman riset

- **Chat**: percakapan setiap agen, seperti chat T3 Code. Tampilan mengikuti agen yang sedang bekerja. Tulis pesan kapan saja; agen mencatat permintaan yang menyangkut tahap berikutnya di `.research/instructions.md`.
- **Progress**: langkah demi langkah, termasuk kartu persetujuan.
- **Experiments**, **Paper**, **Memory**: daftar eksperimen, PDF makalah, dan memori bersama.
- Klik kanan sebuah riset, atau tombol titik tiga di samping judulnya: pin, snooze, settle, ganti nama, judul otomatis, buka folder, salin path, riset ulang, batalkan, dan hapus dari daftar. Menghapus dari daftar tidak menghapus folder riset.

Gunakan satu folder untuk satu penelitian. Memori, hasil, dan makalah tersimpan per folder. Riset ulang di folder yang sama memindahkan memori, hasil, dan makalah lama ke `.research/archive`.

Membatalkan riset juga menghentikan eksperimennya yang masih berjalan.

## Hasil di folder riset

| Lokasi | Isi |
| --- | --- |
| `.research/STATE.md` | Memori bersama: yang selesai, keputusan, langkah berikutnya |
| `.research/instructions.md` | Permintaan pengguna kepada para agen |
| `.research/plan.md` | Rancangan eksperimen |
| `.research/runs/<id>/` | Log dan `metrics.json` setiap eksperimen |
| `.research/analysis/` | Analisis dan daftar angka yang diperiksa terhadap berkas hasil |
| `paper/main.pdf` | Makalah |

Internet Download Manager mengambil alih PDF sehingga tab Paper kosong. Kecualikan `127.0.0.1` di IDM: Options > File types > daftar situs yang tidak diunduh otomatis. Menutup IDM saja tidak cukup karena `IDMIntegrator64.exe` tetap berjalan.

## Lokasi eksperimen

- Lokal: bawaan.
- RunPod: buat Pod, lalu `-Compute '{"kind":"ssh","command":["ssh","-p","PORT","root@IP"],"dir":"/workspace/riset"}'`. Matikan Pod sendiri setelah selesai.
- Colab: pilih **Google Colab** di formulir, lalu klik **Add server** satu kali; server Colab MCP dipasang untuk semua agen. Lewat terminal: `-Compute '{"kind":"colab"}'`. Saat eksperimen dimulai, agen membuka notebook di browser komputer ini dan Anda perlu masuk ke akun Google.

## Undermind

```
claude mcp add --transport http undermind https://mcp.undermind.ai/mcp
claude mcp login undermind
codex mcp add undermind --url https://mcp.undermind.ai/mcp --oauth-client-id codex
codex mcp login undermind
```

Tanpa Undermind, agen memakai pencarian web.

## Pengujian

```powershell
node --test workflows/research/lib.test.ts workflows/research/flow.test.ts
```

`flow.test.ts` menjalankan seluruh alur dengan agen tiruan, tanpa memakai kuota.

Yang belum diuji dengan layanan aslinya: eksperimen di Colab dan RunPod, pencarian Undermind, serta perpindahan model saat kuota benar-benar habis. Paket Windows buatan `bungkus.ts` juga belum dicoba di Windows. Aplikasi seluler T3 Code belum memiliki halaman riset.

## Lisensi

T3 Code berlisensi MIT; lihat `t3code/LICENSE`.
