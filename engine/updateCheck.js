// Pure helpers for the app self-updater: version comparison, release-manifest
// parsing, URL building, and download verification. No Electron here so the
// whole module runs under bun test.
import fs from "fs";
import crypto from "crypto";

const REPO = "rishad0x/TurboDM";
const SEMVER_RE = /^v(\d+)\.(\d+)\.(\d+)$/;

export function compareVersions(a, b) {
    const pa = String(a ?? "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
    const pb = String(b ?? "").replace(/^v/i, "").split(".").map(n => parseInt(n, 10) || 0);
    const len = Math.max(pa.length, pb.length);
    for (let i = 0; i < len; i++) {
        const x = pa[i] || 0;
        const y = pb[i] || 0;
        if (x !== y) return x < y ? -1 : 1;
    }
    return 0;
}

export function parseTagFromLocation(location) {
    if (!location || typeof location !== "string") return null;
    const m = /\/tag\/([^/?#]+)/.exec(location);
    if (!m) return null;
    const tag = decodeURIComponent(m[1]);
    return SEMVER_RE.test(tag) ? tag : null;
}

export async function fetchLatestTag() {
    try {
        const res = await fetch(`https://github.com/${REPO}/releases/latest`, {
            headers: { "User-Agent": "TurboDM" },
            redirect: "manual",
            signal: AbortSignal.timeout(15000)
        });
        const tag = parseTagFromLocation(res.headers.get("location"));
        if (tag) return tag;
    } catch (_) {}
    return null;
}

// Parses electron-builder's latest.yml enough for verification purposes:
// the release version, the Setup asset name, its base64 sha512 and byte size.
export function parseLatestYml(text) {
    if (!text || typeof text !== "string") return null;
    const grab = (re) => {
        const m = re.exec(text);
        return m ? m[1].trim() : null;
    };
    const version = grab(/^version:\s*"?([^"\r\n]+?)"?\s*$/m);
    const fileName = grab(/^\s*-\s*url:\s*"?([^"\r\n]+?)"?\s*$/m);
    const sha512 = grab(/^sha512:\s*"?([^"\r\n]+?)"?\s*$/m);
    const size = parseInt(grab(/^\s*size:\s*(\d+)\s*$/m), 10);
    if (!version || !fileName || !sha512 || !Number.isFinite(size) || size <= 0) return null;
    return { version, fileName, sha512, size };
}

export function buildUpdateUrls(tag, fileName) {
    const clean = String(tag ?? "").replace(/^v/i, "");
    const name = fileName || `TurboDM-Setup-${clean}.exe`;
    return {
        setupUrl: `https://github.com/${REPO}/releases/download/v${clean}/${name}`,
        manifestUrl: `https://github.com/${REPO}/releases/download/v${clean}/latest.yml`
    };
}

export function verifyFileSha512(filePath, expectedSha512) {
    return new Promise((resolve) => {
        try {
            const hash = crypto.createHash("sha512");
            const stream = fs.createReadStream(filePath);
            stream.on("data", (c) => hash.update(c));
            stream.on("error", () => resolve(false));
            stream.on("end", () => {
                const buf = hash.digest();
                const expected = String(expectedSha512 ?? "").trim();
                resolve(buf.toString("base64") === expected || buf.toString("hex") === expected.toLowerCase());
            });
        } catch (_) {
            resolve(false);
        }
    });
}
