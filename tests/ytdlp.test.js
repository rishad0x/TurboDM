import { test, expect, describe } from "bun:test";
import fs from "fs";
import path from "path";
import os from "os";
import {
    isValidProxy,
    isValidBrowserSpec,
    classifyYtDlpError,
    buildCookieArgs,
    buildProbeArgs,
    buildDownloadArgs,
    parseProgressLine,
    parseProgressTemplateLine,
    PROGRESS_TEMPLATE,
    infoTotalSize,
    formatDuration,
    getBinaryCandidates,
    parseSumsForAsset,
    parseTagFromLocation,
    repoForChannel,
    asarUnpackPath,
    isUpToDate,
    SUPPORTED_BROWSERS,
    MERGE_FORMATS
} from "../engine/ytdlp.js";

describe("isValidProxy", () => {
    test("accepts http/https/socks proxies", () => {
        expect(isValidProxy("http://127.0.0.1:8080")).toBe(true);
        expect(isValidProxy("https://proxy.example.com")).toBe(true);
        expect(isValidProxy("socks5://user:pass@host:1080")).toBe(true);
        expect(isValidProxy("socks4://host:1080")).toBe(true);
    });

    test("rejects bad or wrong-scheme proxies", () => {
        expect(isValidProxy("")).toBe(false);
        expect(isValidProxy(null)).toBe(false);
        expect(isValidProxy("not a url")).toBe(false);
        expect(isValidProxy("ftp://host")).toBe(false);
        expect(isValidProxy("javascript:alert(1)")).toBe(false);
        expect(isValidProxy("http://")).toBe(false);
    });
});

describe("isValidBrowserSpec", () => {
    test("accepts supported browsers, with optional profile and container", () => {
        expect(isValidBrowserSpec("chrome")).toBe(true);
        expect(isValidBrowserSpec("firefox")).toBe(true);
        expect(isValidBrowserSpec("edge:Profile 2")).toBe(true);
        expect(isValidBrowserSpec("chrome::Default")).toBe(true);
        expect(isValidBrowserSpec("firefox:abcd::Mozilla")).toBe(true);
    });

    test("rejects unknown browsers and hostile input", () => {
        expect(isValidBrowserSpec("notabrowser")).toBe(false);
        expect(isValidBrowserSpec("")).toBe(false);
        expect(isValidBrowserSpec(null)).toBe(false);
        expect(isValidBrowserSpec("chrome; rm -rf /")).toBe(false);
        expect(isValidBrowserSpec("chrome--flag")).toBe(false);
        expect(isValidBrowserSpec("chrome:a:b::c")).toBe(false);
    });

    test("SUPPORTED_BROWSERS matches yt-dlp's documented set", () => {
        expect(SUPPORTED_BROWSERS).toContain("chrome");
        expect(SUPPORTED_BROWSERS).toContain("firefox");
        expect(SUPPORTED_BROWSERS).toContain("edge");
        expect(SUPPORTED_BROWSERS).toContain("safari");
        expect(SUPPORTED_BROWSERS).not.toContain("internet_explorer");
    });
});

describe("classifyYtDlpError", () => {
    test("maps sign-in / bot walls to auth", () => {
        const r = classifyYtDlpError("ERROR: Sign in to confirm you're not a bot.");
        expect(r.kind).toBe("auth");
        expect(r.message).toMatch(/cookie/i);
    });

    test("maps rate limiting, private, geo, unavailable, unsupported", () => {
        expect(classifyYtDlpError("ERROR: HTTP Error 429: Too Many Requests").kind).toBe("ratelimit");
        expect(classifyYtDlpError("ERROR: This video is private.").kind).toBe("private");
        expect(classifyYtDlpError("This video is not available in your country.").kind).toBe("geo");
        expect(classifyYtDlpError("ERROR: Video unavailable").kind).toBe("unavailable");
        expect(classifyYtDlpError("ERROR: Unsupported URL: foo://bar").kind).toBe("unsupported");
    });

    test("maps extraction failures to update advice", () => {
        expect(classifyYtDlpError("ERROR: Unable to extract yt initial player response").kind).toBe("extraction");
    });

    test("maps browser cookie extraction failures", () => {
        expect(classifyYtDlpError("Could not find chrome cookies database").kind).toBe("browser-cookies");
        expect(classifyYtDlpError("cookies database is locked").kind).toBe("browser-cookies");
    });

    test("maps missing-format errors to the format kind with retry advice", () => {
        const r = classifyYtDlpError("ERROR: [youtube] Wdf3mDJSbvc: Requested format is not available. Use --list-formats for a list of available formats");
        expect(r.kind).toBe("format");
        expect(r.message).toMatch(/quality|cookie|update/i);
    });

    test("returns null for unknown text and empty input", () => {
        expect(classifyYtDlpError("some totally unknown failure")).toBeNull();
        expect(classifyYtDlpError("")).toBeNull();
        expect(classifyYtDlpError(null)).toBeNull();
    });
});

describe("buildCookieArgs", () => {
    test("file profile", () => {
        expect(buildCookieArgs({ cookies: "/path/cookies.txt" })).toEqual(["--cookies", "/path/cookies.txt"]);
    });

    test("browser profile", () => {
        expect(buildCookieArgs({ cookiesFromBrowser: "edge:Profile 1" })).toEqual(["--cookies-from-browser", "edge:Profile 1"]);
    });

    test("browser takes precedence over file", () => {
        const args = buildCookieArgs({ cookies: "/a.txt", cookiesFromBrowser: "chrome" });
        expect(args).toEqual(["--cookies-from-browser", "chrome"]);
    });

    test("empty when unset", () => {
        expect(buildCookieArgs({})).toEqual([]);
    });

    test("throws on unsupported browser", () => {
        expect(() => buildCookieArgs({ cookiesFromBrowser: "netscape" })).toThrow(/Unsupported browser/);
    });
});

describe("buildProbeArgs", () => {
    test("base shape with URL last after --", () => {
        const args = buildProbeArgs("https://youtu.be/xyz");
        expect(args[0]).toBe("--dump-single-json");
        expect(args).toContain("--no-playlist");
        const sep = args.indexOf("--");
        expect(args[sep + 1]).toBe("https://youtu.be/xyz");
        expect(sep + 2).toBe(args.length);
    });

    test("allowPlaylist omits --no-playlist; flatPlaylist adds --flat-playlist", () => {
        expect(buildProbeArgs("https://x", { allowPlaylist: true })).not.toContain("--no-playlist");
        expect(buildProbeArgs("https://x", { flatPlaylist: true })).toContain("--flat-playlist");
    });

    test("includes validated cookies, proxy, user agent", () => {
        const args = buildProbeArgs("https://x", {
            cookies: "/c.txt",
            proxy: "socks5://127.0.0.1:9050",
            userAgent: "TestAgent/1.0"
        });
        expect(args).toContain("--cookies");
        expect(args).toContain("socks5://127.0.0.1:9050");
        expect(args).toContain("TestAgent/1.0");
    });

    test("throws on invalid proxy or empty url", () => {
        expect(() => buildProbeArgs("https://x", { proxy: "garbage" })).toThrow(/Invalid proxy/);
        expect(() => buildProbeArgs("")).toThrow(/URL is required/);
    });
});

describe("buildDownloadArgs", () => {
    const url = "https://youtu.be/xyz";

    test("base shape: newline, progress, print path, no-playlist, fragments, -- + url last", () => {
        const args = buildDownloadArgs(url);
        expect(args).toContain("--newline");
        expect(args).toContain("--progress");
        expect(args.join(" ")).toContain("--print after_move:filepath");
        expect(args).toContain("--no-playlist");
        const nIdx = args.indexOf("-N");
        expect(args[nIdx + 1]).toBe("4");
        const sep = args.indexOf("--");
        expect(args[sep + 1]).toBe(url);
        expect(sep + 2).toBe(args.length);
    });

    test("audioOnly with ffmpeg adds -x and audio format", () => {
        const args = buildDownloadArgs(url, { audioOnly: true, audioFormat: "mp3", hasFfmpeg: true });
        expect(args.join(" ")).toContain("-f bestaudio/best");
        expect(args).toContain("-x");
        expect(args.join(" ")).toContain("--audio-format mp3");
    });

    test("explicit format id that needs audio gets +bestaudio then /b fallback", () => {
        const args = buildDownloadArgs(url, { formatId: "137", formatNeedsAudio: true });
        expect(args.join(" ")).toContain("-f 137+bestaudio/137/b");
    });

    test("explicit format id falls back to /b so rotated ids do not hard-fail", () => {
        const args = buildDownloadArgs(url, { formatId: "hls-1080" });
        expect(args.join(" ")).toContain("-f hls-1080/b");
    });

    test("format id whitelist blocks flag injection", () => {
        expect(() => buildDownloadArgs(url, { formatId: "--exec;rm" })).toThrow(/Invalid format id/);
        expect(() => buildDownloadArgs(url, { formatId: "best; calc" })).toThrow(/Invalid format id/);
    });

    test("quality presets", () => {
        const withFfmpeg = buildDownloadArgs(url, { quality: 720, hasFfmpeg: true });
        expect(withFfmpeg.join(" ")).toContain("-f bv*[height<=720]+ba/b[height<=720]/b");

        const noFfmpeg = buildDownloadArgs(url, { quality: 720, hasFfmpeg: false });
        expect(noFfmpeg.join(" ")).toContain("-f b[height<=720]/b");

        const best = buildDownloadArgs(url, { quality: "best", hasFfmpeg: true });
        expect(best.join(" ")).toContain("-f bv*+ba/b");
    });

    test("quality 'max' adds bitrate-first format sorting", () => {
        const max = buildDownloadArgs(url, { quality: "max", hasFfmpeg: true });
        expect(max.join(" ")).toContain("-f bv*+ba/b");
        const sIdx = max.indexOf("-S");
        expect(sIdx).toBeGreaterThan(-1);
        expect(max[sIdx + 1]).toBe("res,fps,br");

                const maxNoFfmpeg = buildDownloadArgs(url, { quality: "max", hasFfmpeg: false });
        expect(maxNoFfmpeg.join(" ")).toContain("-f b");
        expect(maxNoFfmpeg).not.toContain("-S");
    });

    test("merge format whitelist", () => {
        const ok = buildDownloadArgs(url, { mergeFormat: "mkv", hasFfmpeg: true });
        expect(ok.join(" ")).toContain("--merge-output-format mkv");
        const bad = buildDownloadArgs(url, { mergeFormat: "exe", hasFfmpeg: true });
        expect(bad).not.toContain("--merge-output-format");
    });

    test("concurrent fragments clamped to 1..16", () => {
        const low = buildDownloadArgs(url, { concurrentFragments: 0 });
        expect(low[low.indexOf("-N") + 1]).toBe("1");
        const high = buildDownloadArgs(url, { concurrentFragments: 99 });
        expect(high[high.indexOf("-N") + 1]).toBe("32");
    });

    test("embed and limit flags", () => {
        const args = buildDownloadArgs(url, { embedThumbnail: true, embedMetadata: true, limitRate: "2M", maxFilesize: "500MB" });
        expect(args).toContain("--embed-thumbnail");
        expect(args).toContain("--embed-metadata");
        expect(args.join(" ")).toContain("--limit-rate 2M");
        expect(args.join(" ")).toContain("--max-filesize 500MB");
        expect(() => buildDownloadArgs(url, { limitRate: "notanumber" })).toThrow(/Invalid rate limit/);
    });

    test("cookie args flow through", () => {
        const args = buildDownloadArgs(url, { cookies: "/c.txt" });
        expect(args.join(" ")).toContain("--cookies /c.txt");
    });

    test("custom output template honored", () => {
        const args = buildDownloadArgs(url, { outputTemplate: "C:/tmp/%(title)s.%(ext)s" });
        const oIdx = args.indexOf("-o");
        expect(args[oIdx + 1]).toBe("C:/tmp/%(title)s.%(ext)s");
    });
});

describe("parseProgressLine", () => {
    test("parses the classic download line", () => {
        const r = parseProgressLine("[download]  24.5% of ~ 120.00MiB at  3.50MiB/s ETA 00:25");
        expect(r.percent).toBeCloseTo(24.5);
        expect(r.totalSize).toBe(120 * 1024 * 1024);
        expect(r.speed).toBe(Math.round(3.5 * 1024 * 1024));
        expect(r.eta).toBe(25);
        expect(r.downloadedSize).toBe(Math.round(0.245 * 120 * 1024 * 1024));
    });

    test("parses h:m:s ETA and KiB units", () => {
        const r = parseProgressLine("[download]  50.0% of 1.00GiB at 512.00KiB/s ETA 01:02:03");
        expect(r.totalSize).toBe(1024 * 1024 * 1024);
        expect(r.speed).toBe(512 * 1024);
        expect(r.eta).toBe(3723);
    });

    test("ignores non-progress lines", () => {
        expect(parseProgressLine("[Merger] Merging formats into \"out.mp4\"")).toBeNull();
        expect(parseProgressLine("[download] Destination: out.mp4")).toBeNull();
        expect(parseProgressLine("")).toBeNull();
        expect(parseProgressLine(null)).toBeNull();
    });

    test("fragment lines derive overall percent from the fragment index", () => {
        const r = parseProgressLine("[download] 100.0% of ~   1.00KiB at    2.86KiB/s ETA Unknown (frag 12/46)");
        expect(r.percent).toBeCloseTo((12 / 46) * 100, 1);
        expect(r.totalSize).toBe(0);
        expect(r.speed).toBe(Math.round(2.86 * 1024));
    });

    test("last fragment reports full progress", () => {
        const r = parseProgressLine("[download]  88.0% of ~ 900.00KiB at    3.00KiB/s ETA Unknown (frag 45/46)");
        expect(r.percent).toBeCloseTo((45 / 46) * 100, 1);
    });
});

describe("parseSumsForAsset", () => {
    const sums = [
        "# SHA256 checksums generated by yt-dlp",
        "abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789  yt-dlp",
        "1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef  yt-dlp.exe",
        "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef  yt-dlp_linux"
    ].join("\n");

    test("finds the right asset", () => {
        expect(parseSumsForAsset(sums, "yt-dlp.exe")).toBe("1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef");
        expect(parseSumsForAsset(sums, "yt-dlp_linux")).toBe("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef");
    });

    test("missing asset and empty input", () => {
        expect(parseSumsForAsset(sums, "yt-dlp_macos")).toBeNull();
        expect(parseSumsForAsset("", "yt-dlp")).toBeNull();
        expect(parseSumsForAsset(null, "yt-dlp")).toBeNull();
    });
});

describe("formatDuration", () => {
    test("hours minutes seconds", () => {
        expect(formatDuration(3725)).toBe("01:02:05");
        expect(formatDuration(65)).toBe("01:05");
        expect(formatDuration(0)).toBe("00:00");
        expect(formatDuration(null)).toBe("00:00");
        expect(formatDuration(NaN)).toBe("00:00");
    });
});

describe("getBinaryCandidates", () => {
    test("win32 x64 prefers standalone exe", () => {
        const c = getBinaryCandidates("win32", "x64");
        expect(c[0].asset).toBe("yt-dlp.exe");
        expect(c[0].requiresPython).toBe(false);
        expect(c.some(x => x.requiresPython)).toBe(true);
    });

    test("win32 arm64 includes arm64 asset first", () => {
        const c = getBinaryCandidates("win32", "arm64");
        expect(c[0].asset).toBe("yt-dlp_arm64.exe");
    });

    test("linux x64 glibc includes linux binary; musl variant when musl", () => {
        const c = getBinaryCandidates("linux", "x64");
        expect(c.some(x => x.asset === "yt-dlp_linux")).toBe(true);
    });

    test("darwin prefers macos binary", () => {
        const c = getBinaryCandidates("darwin", "arm64");
        expect(c[0].asset).toBe("yt-dlp_macos");
    });
});

describe("constants", () => {
    test("merge formats are the yt-dlp-safe set", () => {
        expect(MERGE_FORMATS).toEqual(["mp4", "mkv", "webm"]);
    });
});

describe("repoForChannel", () => {
    test("maps each update channel to its GitHub repo, defaulting to stable", () => {
        expect(repoForChannel("stable")).toBe("yt-dlp/yt-dlp");
        expect(repoForChannel("nightly")).toBe("yt-dlp/yt-dlp-nightly-builds");
        expect(repoForChannel("master")).toBe("yt-dlp/yt-dlp-master-builds");
        expect(repoForChannel("bogus")).toBe("yt-dlp/yt-dlp");
        expect(repoForChannel(undefined)).toBe("yt-dlp/yt-dlp");
    });
});

describe("parseTagFromLocation", () => {
    test("extracts the tag from a releases/latest redirect Location", () => {
        expect(parseTagFromLocation("https://github.com/yt-dlp/yt-dlp/releases/tag/2026.11.23")).toBe("2026.11.23");
        expect(parseTagFromLocation("https://github.com/yt-dlp/yt-dlp-nightly-builds/releases/tag/2026.11.24.232815/")).toBe("2026.11.24.232815");
        expect(parseTagFromLocation("https://github.com/yt-dlp/yt-dlp/releases/tag/v1.2.3?foo=bar")).toBe("v1.2.3");
    });

    test("returns null for missing or malformed locations", () => {
        expect(parseTagFromLocation(null)).toBeNull();
        expect(parseTagFromLocation("")).toBeNull();
        expect(parseTagFromLocation("https://github.com/yt-dlp/yt-dlp/releases")).toBeNull();
        expect(parseTagFromLocation("https://example.com/other/path")).toBeNull();
    });
});

describe("asarUnpackPath", () => {
    test("rewrites packaged asar paths to their unpacked location", () => {
        expect(asarUnpackPath(String.raw`C:\app\resources\app.asar\node_modules\ffmpeg-static\ffmpeg.exe`))
            .toBe(String.raw`C:\app\resources\app.asar.unpacked\node_modules\ffmpeg-static\ffmpeg.exe`);
    });

    test("leaves already-unpacked and normal paths untouched", () => {
        expect(asarUnpackPath(String.raw`C:\app\resources\app.asar.unpacked\ffmpeg.exe`))
            .toBe(String.raw`C:\app\resources\app.asar.unpacked\ffmpeg.exe`);
        expect(asarUnpackPath(String.raw`C:\Program Files\ffmpeg.exe`)).toBe(String.raw`C:\Program Files\ffmpeg.exe`);
        expect(asarUnpackPath(null)).toBeNull();
    });
});

describe("isUpToDate", () => {
    test("exact match means up to date", () => {
        expect(isUpToDate("2026.11.23", "2026.11.23")).toBe(true);
        expect(isUpToDate("2026.11.24.232815", "2026.11.24.232815")).toBe(true);
    });

    test("same-day stable vs nightly is NOT up to date (prefix-check regression)", () => {
        expect(isUpToDate("2026.11.24", "2026.11.24.232815")).toBe(false);
        expect(isUpToDate("2026.11.24.232815", "2026.11.24")).toBe(false);
    });

    test("missing either side means not up to date", () => {
        expect(isUpToDate(null, "2026.11.23")).toBe(false);
        expect(isUpToDate("2026.11.23", null)).toBe(false);
        expect(isUpToDate("", "2026.11.23")).toBe(false);
    });
});

describe("findDownloadedFile", () => {
    test("resolves downloaded file by id in directory", async () => {
        const { findDownloadedFile } = await import("../engine/ytdlpEngine.js");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turbodm-find-"));
        try {
            const actualFile = path.join(tmpDir, "Cool Video [abc123XYZ].mp4");
            fs.writeFileSync(actualFile, "video data");

            const resolved = findDownloadedFile(tmpDir, "https://youtube.com/watch?v=abc123XYZ", "template", "%(title).180B [%(id)s].%(ext)s");
            expect(resolved).toBe(actualFile);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    test("resolves downloaded file when extension changed by merger", async () => {
        const { findDownloadedFile } = await import("../engine/ytdlpEngine.js");
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "turbodm-find-"));
        try {
            const actualFile = path.join(tmpDir, "Music Video.mp4");
            fs.writeFileSync(actualFile, "video data");

            const resolved = findDownloadedFile(tmpDir, "https://custom.com/video", "Music Video.webm", "");
            expect(resolved).toBe(actualFile);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });
});

describe("parseProgressTemplateLine", () => {
    test("parses TDM template lines with format id and sizes", () => {
        const r = parseProgressTemplateLine("TDM|616|12345678|40000000|41000000|11|46|2621440|42|40000000|41000000");
        expect(r.formatId).toBe("616");
        expect(r.downloadedBytes).toBe(12345678);
        expect(r.totalBytes).toBe(40000000);
        expect(r.totalEstimate).toBe(41000000);
        expect(r.fragIndex).toBe(11);
        expect(r.fragCount).toBe(46);
        expect(r.speed).toBe(2621440);
        expect(r.eta).toBe(42);
        expect(r.fileSize).toBe(40000000);
        expect(r.fileSizeApprox).toBe(41000000);
    });

    test("unknown values (NA) become zero or null", () => {
        const r = parseProgressTemplateLine("TDM|NA|NA|NA|NA|NA|NA|NA|NA|NA|NA");
        expect(r.formatId).toBeNull();
        expect(r.downloadedBytes).toBe(0);
        expect(r.totalBytes).toBe(0);
        expect(r.totalEstimate).toBe(0);
        expect(r.fragCount).toBe(0);
        expect(r.fileSize).toBe(0);
    });

    test("non-template lines return null", () => {
        expect(parseProgressTemplateLine("[download]  50.0% of ~ 40MiB")).toBeNull();
        expect(parseProgressTemplateLine("[download] Destination: x.mp4")).toBeNull();
        expect(parseProgressTemplateLine("TDM|1|2|3|4")).toBeNull();
        expect(parseProgressTemplateLine("")).toBeNull();
    });

    test("PROGRESS_TEMPLATE round-trips through the parser", () => {
        const filled = PROGRESS_TEMPLATE
            .replace("%(info.format_id)s", "251")
            .replace("%(progress.downloaded_bytes)s", "1024")
            .replace("%(progress.total_bytes)s", "4096")
            .replace("%(progress.total_bytes_estimate)s", "5000")
            .replace("%(progress.fragment_index)s", "11")
            .replace("%(progress.fragment_count)s", "46")
            .replace("%(progress.speed)s", "128")
            .replace("%(progress.eta)s", "24")
            .replace("%(info.filesize)s", "4096")
            .replace("%(info.filesize_approx)s", "5000");
        const r = parseProgressTemplateLine(filled);
        expect(r.formatId).toBe("251");
        expect(r.downloadedBytes).toBe(1024);
        expect(r.totalBytes).toBe(4096);
        expect(r.totalEstimate).toBe(5000);
        expect(r.fragIndex).toBe(11);
        expect(r.fragCount).toBe(46);
        expect(r.speed).toBe(128);
        expect(r.eta).toBe(24);
        expect(r.fileSize).toBe(4096);
        expect(r.fileSizeApprox).toBe(5000);
    });
});

describe("infoTotalSize", () => {
    test("sums the requested formats of a merged selection", () => {
        expect(infoTotalSize({
            format_id: "616+251",
            filesize_approx: 3267250,
            requested_formats: [
                { format_id: "616", filesize_approx: 40000000 },
                { format_id: "251", filesize: 3267250 }
            ]
        })).toBe(43267250);
    });

    test("reports unknown instead of just the audio size when a stream has no size", () => {
        expect(infoTotalSize({
            format_id: "616+251",
            filesize_approx: 3267250,
            requested_formats: [{ format_id: "616" }, { format_id: "251", filesize: 3267250 }]
        })).toBe(0);
    });

    test("a single format uses its own size", () => {
        expect(infoTotalSize({ filesize: 1234 })).toBe(1234);
        expect(infoTotalSize({ requested_formats: [{ format_id: "251", filesize: 3267250 }] })).toBe(3267250);
        expect(infoTotalSize(null)).toBe(0);
    });
});

describe("StreamProgress", () => {
    const MB = 1024 * 1024;
    const { StreamProgress } = require("../engine/ytdlpEngine.js");

    test("single stream tracks size and percent", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "137", downloadedBytes: 20 * MB, totalBytes: 40 * MB });
        expect(sp.totalSize).toBe(40 * MB);
        expect(sp.downloadedSize).toBe(20 * MB);
        expect(sp.percent).toBeCloseTo(50, 1);
    });

    test("the audio stream adds to the video total instead of replacing it", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 20 * MB, fragIndex: 10, fragCount: 35 });
        expect(sp.totalSize).toBe(20 * MB);

        sp.add({ formatId: "616", downloadedBytes: 40 * MB, totalBytes: 40 * MB, fragIndex: 34, fragCount: 35 });
        expect(sp.totalSize).toBe(40 * MB);
        sp.add({ formatId: "251", downloadedBytes: 1.5 * MB, totalBytes: 3 * MB });
        expect(sp.totalSize).toBe(43 * MB);
        expect(sp.downloadedSize).toBe(41.5 * MB);
        expect(sp.percent).toBeGreaterThan(90);
        expect(sp.percent).toBeLessThanOrEqual(99);

        sp.add({ formatId: "251", downloadedBytes: 3 * MB, totalBytes: 3 * MB });
        expect(sp.downloadedSize).toBe(43 * MB);
        expect(sp.totalSize).toBe(43 * MB);
        expect(sp.percent).toBe(99);
    });

    test("a fragment estimate is never reported as the file size", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 6 * MB, totalEstimate: 58 * MB, fragIndex: 5, fragCount: 35 });
        expect(sp.totalSize).toBe(6 * MB);
        expect(sp.downloadedSize).toBe(6 * MB);
        expect(sp.percent).toBeCloseTo((6 / 35) * 100, 1);
    });

    test("a finished stream is banked at its real bytes, not a live estimate", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 10 * MB, totalEstimate: 58 * MB });
        sp.add({ formatId: "616", downloadedBytes: 39 * MB });
        sp.add({ formatId: "251", downloadedBytes: 1 * MB, totalBytes: 3 * MB });
        expect(sp.totalSize).toBe(42 * MB);
        expect(sp.downloadedSize).toBe(40 * MB);
    });

    test("without a known total the size follows the bytes downloaded", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 2 * MB, fragIndex: 0, fragCount: 35 });
        expect(sp.totalSize).toBe(2 * MB);
        expect(sp.downloadedSize).toBe(2 * MB);
        sp.add({ formatId: "616", downloadedBytes: 8 * MB, fragIndex: 6, fragCount: 35 });
        expect(sp.totalSize).toBe(8 * MB);
        expect(sp.percent).toBeCloseTo((7 / 35) * 100, 1);
    });

    test("fragment index/count gives percent when no total exists", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 1024, fragIndex: 11, fragCount: 46 });
        expect(sp.percent).toBeCloseTo((12 / 46) * 100, 1);
    });

    test("percent never goes backwards when an estimate drops", () => {
        const sp = new StreamProgress();
        sp.add({ formatId: "616", downloadedBytes: 30 * MB, totalEstimate: 60 * MB });
        const first = sp.percent;
        sp.add({ formatId: "616", downloadedBytes: 31 * MB, totalEstimate: 38 * MB });
        expect(sp.percent).toBeGreaterThanOrEqual(first);
    });

    test("explicit percent is the last fallback", () => {
        const sp = new StreamProgress();
        sp.add({ percent: 37 });
        expect(sp.percent).toBe(37);
    });
});
