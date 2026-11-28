#!/usr/bin/env bun
// Fetches the current stable yt-dlp.exe into bin/ before packaging so the
// installer ships a working engine. Runtime downloads proved unreliable
// (stalls, blocked GitHub, rate-limited checks) — a bundled, SHA-verified
// binary removes the first-run failure entirely; the in-app updater
// (engine/ytdlp.js) keeps it current afterwards.
import fs from "fs";
import path from "path";
import crypto from "crypto";
import { Readable } from "stream";
import { pipeline } from "stream/promises";
import { spawnSync } from "child_process";

const REPO = "yt-dlp/yt-dlp";
const BIN_DIR = path.join(import.meta.dir, "..", "bin");
const EXE_PATH = path.join(BIN_DIR, "yt-dlp.exe");
const VERSION_FILE = path.join(BIN_DIR, "yt-dlp-version.txt");
const STALE_TMP_MS = 60 * 60 * 1000;

async function fetchLatestTag() {
    const res = await fetch(`https://github.com/${REPO}/releases/latest`, {
        headers: { "User-Agent": "TurboDM" },
        redirect: "manual",
        signal: AbortSignal.timeout(15000)
    });
    const m = /\/tag\/([^/?#]+)/.exec(res.headers.get("location") || "");
    return m ? decodeURIComponent(m[1]) : null;
}

async function downloadFileTo(url, destPath) {
    // No total cap — this connection is slow to GitHub's CDN — but abort when
    // data stops flowing for 30s (the engine's own stall behavior).
    const controller = new AbortController();
    let idleTimer = null;
    const armIdle = () => {
        clearTimeout(idleTimer);
        idleTimer = setTimeout(() => controller.abort(new Error("download stalled (no data for 30s)")), 30000);
    };
    armIdle();
    try {
        const res = await fetch(url, {
            headers: { "User-Agent": "TurboDM", "Accept": "application/octet-stream" },
            redirect: "follow",
            signal: controller.signal
        });
        if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
        const source = Readable.fromWeb(res.body);
        source.on("data", armIdle);
        await pipeline(source, fs.createWriteStream(destPath));
    } finally {
        clearTimeout(idleTimer);
    }
}

function sha256File(filePath) {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function exeRuns() {
    const res = spawnSync(EXE_PATH, ["--version"], { timeout: 25000, windowsHide: true });
    return res.status === 0 && /^\d{4}\.\d{2}\.\d{2}/.test(String(res.stdout || "").trim());
}

function cleanStaleTemps() {
    try {
        for (const f of fs.readdirSync(BIN_DIR)) {
            if (!f.includes(".tmp_")) continue;
            const p = path.join(BIN_DIR, f);
            try {
                if (Date.now() - fs.statSync(p).mtimeMs > STALE_TMP_MS) fs.unlinkSync(p);
            } catch (_) {}
        }
    } catch (_) {}
}

async function main() {
    fs.mkdirSync(BIN_DIR, { recursive: true });
    cleanStaleTemps();

    const tag = await fetchLatestTag();
    if (!tag) {
        if (fs.existsSync(EXE_PATH) && exeRuns()) {
            console.warn(`fetch-ytdlp: could not reach github.com, keeping existing ${path.basename(EXE_PATH)}`);
            return;
        }
        console.error("fetch-ytdlp: could not resolve the latest yt-dlp release (github.com unreachable). Refusing to package without a verified engine.");
        process.exit(1);
    }

    if (fs.existsSync(VERSION_FILE) && fs.readFileSync(VERSION_FILE, "utf8").trim() === tag &&
        fs.existsSync(EXE_PATH) && exeRuns()) {
        console.log(`fetch-ytdlp: yt-dlp.exe already at ${tag}, skipping download`);
        return;
    }

    const baseUrl = `https://github.com/${REPO}/releases/download/${tag}`;
    const sumsPath = path.join(BIN_DIR, `SHA2-256SUMS.tmp_${Date.now()}`);
    const tmpExePath = path.join(BIN_DIR, `yt-dlp.exe.tmp_${Date.now()}`);

    try {
        await downloadFileTo(`${baseUrl}/SHA2-256SUMS`, sumsPath);
        const line = fs.readFileSync(sumsPath, "utf8")
            .split(/\r?\n/)
            .find(l => /^([a-fA-F0-9]{64})\s+\*?yt-dlp\.exe$/i.exec(l.trim()));
        const m = line ? /^([a-fA-F0-9]{64})/.exec(line.trim()) : null;
        if (!m) throw new Error("yt-dlp.exe not listed in SHA2-256SUMS");
        const expected = m[1].toLowerCase();

        console.log(`fetch-ytdlp: downloading yt-dlp.exe ${tag} …`);
        await downloadFileTo(`${baseUrl}/yt-dlp.exe`, tmpExePath);
        const actual = sha256File(tmpExePath);
        if (actual !== expected) {
            throw new Error(`SHA-256 mismatch: expected ${expected}, got ${actual}`);
        }

        fs.renameSync(tmpExePath, EXE_PATH);
        fs.writeFileSync(VERSION_FILE, `${tag}\n`);
        if (!exeRuns()) throw new Error("downloaded yt-dlp.exe failed --version verification");

        const { stdout } = spawnSync(EXE_PATH, ["--version"], { windowsHide: true });
        console.log(`fetch-ytdlp: bundled yt-dlp ${String(stdout).trim()} (${tag}) — SHA-256 verified`);
    } finally {
        try { fs.unlinkSync(sumsPath); } catch (_) {}
        try { fs.unlinkSync(tmpExePath); } catch (_) {}
    }
}

main().catch(err => {
    console.error(`fetch-ytdlp: ${err.message}`);
    process.exit(1);
});
