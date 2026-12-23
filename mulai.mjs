// Menjalankan Research Orchestrator di Mac dan Windows, lalu membukanya di browser.
// Dipanggil oleh Mulai.command dan Mulai.bat. --tanpa-peramban: jangan membuka browser.
import { spawn, spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = import.meta.dirname;
const windows = process.platform === "win32";
// Paket zip membawa aplikasi yang sudah disusun; di repo hasil susunannya ada di t3code.
const packaged = existsSync(join(root, "aplikasi"));
const server = join(root, packaged ? "aplikasi" : "t3code/apps/server", "dist/bin.mjs");
// Data paket berisi kredensial, jadi disimpan di luar folder yang mungkin dibagikan lagi.
const data =
  process.env.RISET_DATA ?? (packaged ? join(homedir(), ".research-orchestrator") : join(root, ".t3-dev"));
const port = process.env.RISET_PORT ?? "5733";
const url = `http://127.0.0.1:${port}`;

if (!existsSync(server)) {
  console.error("Aplikasi belum disusun. Ikuti bagian Memasang di README.md.");
  process.exit(1);
}

const pathKey = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
// Pemasang CLI agen menaruh programnya di sini, yang belum tentu ada di PATH.
const extra = [join(homedir(), ".local/bin"), ...(windows ? [] : ["/opt/homebrew/bin", "/usr/local/bin"])];
const env = {
  ...process.env,
  T3CODE_WORKFLOWS: join(root, "workflows"),
  [pathKey]: [join(root, "alat"), process.env[pathKey], ...extra].filter(Boolean).join(delimiter),
};

const answers = async () => {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(2_000) })).ok;
  } catch {
    return false;
  }
};

function openBrowser() {
  const made = spawnSync(
    process.execPath,
    [server, "auth", "pairing", "create", "--base-dir", data, "--base-url", url, "--ttl", "15m"],
    { env, encoding: "utf8", windowsHide: true },
  );
  const link = `${made.stdout}${made.stderr}`.match(/http:\/\/127\.0\.0\.1:\d+\/pair\S*/)?.[0];
  if (!link) throw new Error(`Tautan masuk gagal dibuat.\n${made.stdout}${made.stderr}`);
  if (process.argv.includes("--tanpa-peramban")) console.log(`Tautan masuk: ${link}`);
  else if (windows) spawn("rundll32", ["url.dll,FileProtocolHandler", link], { stdio: "ignore" });
  else spawn("open", [link], { stdio: "ignore" });
}

if (await answers()) {
  console.log("Aplikasi sudah berjalan. Membuka browser...");
  openBrowser();
} else {
  const found = ["claude", "codex", "agy"].filter(
    (name) => spawnSync(windows ? "where" : "which", [name], { env, stdio: "ignore" }).status === 0,
  );
  if (found.length === 0)
    console.log(
      "\nPERHATIAN: Claude Code, Codex, atau Antigravity belum ditemukan. Aplikasi tetap terbuka,\n" +
        "tetapi riset memerlukan sedikitnya satu yang terpasang dan sudah masuk akun.\n",
    );
  console.log("Menjalankan aplikasi. Biarkan jendela ini terbuka; tutup untuk berhenti.\n");
  const child = spawn(
    process.execPath,
    [server, "serve", homedir(), "--host", "127.0.0.1", "--port", port, "--base-dir", data],
    { env, stdio: "inherit" },
  );
  child.on("exit", (code) => process.exit(code ?? 0));
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => child.kill("SIGTERM"));
  for (let waited = 0; waited < 90 && !(await answers()); waited++) await sleep(1_000);
  try {
    openBrowser();
  } catch (error) {
    console.error(error.message);
  }
}
