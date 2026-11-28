import { test, expect, describe } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import {
    compareVersions,
    parseTagFromLocation,
    parseLatestYml,
    buildUpdateUrls,
    verifyFileSha512
} from "../engine/updateCheck.js";

const REAL_LATEST_YML = `version: 1.1.4
files:
  - url: TurboDM-Setup-1.1.4.exe
    sha512: 3smKL7vp4QnXRHhTW5uxFT6QscVvOx86cBjGQzDwgUyUdhhKQFzmqKDjJFsn5sk0W8H623hdCh5+lYQuE735vA==
    size: 159721594
path: TurboDM-Setup-1.1.4.exe
sha512: 3smKL7vp4QnXRHhTW5uxFT6QscVvOx86cBjGQzDwgUyUdhhKQFzmqKDjJFsn5sk0W8H623hdCh5+lYQuE735vA==
releaseDate: '2026-11-28T19:51:33.755Z'`;

describe("compareVersions", () => {
    test("numeric segment comparison, not string comparison", () => {
        expect(compareVersions("1.1.10", "1.1.9")).toBe(1);
        expect(compareVersions("1.1.9", "1.1.10")).toBe(-1);
        expect(compareVersions("1.1.4", "1.1.4")).toBe(0);
        expect(compareVersions("1.2.0", "1.1.9")).toBe(1);
        expect(compareVersions("1.1.4", "2.0.0")).toBe(-1);
    });

    test("tolerates v-prefix and missing segments", () => {
        expect(compareVersions("v1.1.4", "1.1.4")).toBe(0);
        expect(compareVersions("1.1", "1.1.0")).toBe(0);
        expect(compareVersions("1.1", "1.1.1")).toBe(-1);
    });

    test("handles null/empty as zero", () => {
        expect(compareVersions(null, "0.0.0")).toBe(0);
        expect(compareVersions("", "1.0.0")).toBe(-1);
    });
});

describe("parseTagFromLocation", () => {
    test("extracts semver tags from release redirects", () => {
        expect(parseTagFromLocation("https://github.com/rishad0x/TurboDM/releases/tag/v1.1.4")).toBe("v1.1.4");
        expect(parseTagFromLocation("https://github.com/rishad0x/TurboDM/releases/tag/v1.1.4/")).toBe("v1.1.4");
    });

    test("rejects non-semver tags and junk", () => {
        expect(parseTagFromLocation("https://github.com/rishad0x/TurboDM/releases/tag/2026.11.23")).toBeNull();
        expect(parseTagFromLocation("https://github.com/rishad0x/TurboDM/releases")).toBeNull();
        expect(parseTagFromLocation(null)).toBeNull();
    });
});

describe("parseLatestYml", () => {
    test("parses the real electron-builder manifest", () => {
        const r = parseLatestYml(REAL_LATEST_YML);
        expect(r.version).toBe("1.1.4");
        expect(r.fileName).toBe("TurboDM-Setup-1.1.4.exe");
        expect(r.sha512).toBe("3smKL7vp4QnXRHhTW5uxFT6QscVvOx86cBjGQzDwgUyUdhhKQFzmqKDjJFsn5sk0W8H623hdCh5+lYQuE735vA==");
        expect(r.size).toBe(159721594);
    });

    test("returns null for malformed or empty manifests", () => {
        expect(parseLatestYml("")).toBeNull();
        expect(parseLatestYml("version: 1.1.4")).toBeNull();
        expect(parseLatestYml("random: text")).toBeNull();
        expect(parseLatestYml(null)).toBeNull();
    });
});

describe("buildUpdateUrls", () => {
    test("builds release asset and manifest URLs", () => {
        const { setupUrl, manifestUrl } = buildUpdateUrls("v1.1.4", "TurboDM-Setup-1.1.4.exe");
        expect(setupUrl).toBe("https://github.com/rishad0x/TurboDM/releases/download/v1.1.4/TurboDM-Setup-1.1.4.exe");
        expect(manifestUrl).toBe("https://github.com/rishad0x/TurboDM/releases/download/v1.1.4/latest.yml");
    });

    test("derives the default asset name from the tag", () => {
        const { setupUrl } = buildUpdateUrls("1.1.5", null);
        expect(setupUrl).toContain("/TurboDM-Setup-1.1.5.exe");
    });
});

describe("verifyFileSha512", () => {
    test("accepts a file whose base64 sha512 matches", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "updcheck-"));
        const file = path.join(dir, "payload.bin");
        fs.writeFileSync(file, Buffer.from("turbo test payload"));
        const expected = crypto.createHash("sha512").update(Buffer.from("turbo test payload")).digest("base64");
        expect(await verifyFileSha512(file, expected)).toBe(true);
        fs.rmSync(dir, { recursive: true, force: true });
    });

    test("accepts hex form too and rejects wrong hashes", async () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "updcheck-"));
        const file = path.join(dir, "payload.bin");
        fs.writeFileSync(file, "abc");
        const hex = crypto.createHash("sha512").update("abc").digest("hex");
        expect(await verifyFileSha512(file, hex)).toBe(true);
        expect(await verifyFileSha512(file, crypto.createHash("sha512").update("xyz").digest("base64"))).toBe(false);
        expect(await verifyFileSha512(path.join(dir, "missing.bin"), hex)).toBe(false);
        fs.rmSync(dir, { recursive: true, force: true });
    });
});
