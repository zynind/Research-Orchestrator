#!/bin/sh
# Klik dua kali di Mac.
cd "$(dirname "$0")" || exit 1
if [ -x alat/node ]; then
  # macOS menandai setiap berkas unduhan. Setelah pengguna mengizinkan berkas ini, izinkan juga isi paketnya.
  xattr -dr com.apple.quarantine . 2>/dev/null
  exec alat/node mulai.mjs "$@"
fi
exec node mulai.mjs "$@"
