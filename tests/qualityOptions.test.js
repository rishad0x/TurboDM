import { test, expect, describe } from "bun:test";
import { deriveQualityOptions } from "../engine/qualityOptions.js";

// YouTube-like probe: separate video tracks, two audio tracks, one combined.
const YOUTUBE_LIKE = [
    { formatId: "137", ext: "mp4", height: 1080, width: 1920, hasVideo: true, hasAudio: false, tbr: 4000, filesize: 400_000_000 },
    { formatId: "248", ext: "webm", height: 720, hasVideo: true, hasAudio: false, tbr: 2500 },
    { formatId: "135", ext: "mp4", height: 480, hasVideo: true, hasAudio: false, tbr: 1000 },
    { formatId: "140", ext: "m4a", hasVideo: false, hasAudio: true, tbr: 128, filesize: 4_000_000 },
    { formatId: "251", ext: "webm", hasVideo: false, hasAudio: true, tbr: 160, filesize: 5_000_000 },
    { formatId: "18", ext: "mp4", height: 360, hasVideo: true, hasAudio: true, tbr: 600, filesize: 30_000_000 }
];

describe("deriveQualityOptions — with ffmpeg (merging available)", () => {
    const options = deriveQualityOptions(YOUTUBE_LIKE, true);

    test("highest tier first, mapped to the engine's max preset", () => {
        expect(options[0].value).toBe("q:max");
        expect(options[0].taskOptions).toEqual({ quality: "max" });
        expect(options[0].label).toContain("Highest quality");
        expect(options[0].label).toContain("1080p");
        expect(options[0].label).toContain("best audio");
    });

    test("size estimate combines the top video and best audio when known", () => {
        expect(options[0].label).toContain("(~386 MB)");
    });

    test("one tier per unique height, descending, each capped at that height", () => {
        const tiers = options.filter(o => o.value.startsWith("q:") && o.value !== "q:max" && o.value !== "q:audio");
        expect(tiers.map(o => o.value)).toEqual(["q:1080", "q:720", "q:480", "q:360"]);
        expect(tiers.map(o => o.taskOptions)).toEqual([
            { quality: 1080 },
            { quality: 720 },
            { quality: 480 },
            { quality: 360 }
        ]);
        for (const t of tiers) {
            expect(t.label).toContain("best audio");
        }
    });

    test("audio-only tier last, mapped to audioOnly with the best audio described", () => {
        const audio = options[options.length - 1];
        expect(audio.value).toBe("q:audio");
        expect(audio.taskOptions).toEqual({ audioOnly: true });
        expect(audio.label).toContain("Audio only");
        expect(audio.label).toContain("webm");
        expect(audio.label).toContain("160k");
    });

    test("video tiers precede the audio tier", () => {
        const values = options.map(o => o.value);
        expect(values.indexOf("q:max")).toBeLessThan(values.indexOf("q:audio"));
    });
});

describe("deriveQualityOptions — without ffmpeg (single files only)", () => {
    const options = deriveQualityOptions(YOUTUBE_LIKE, false);

    test("highest tier falls back to best single (combined) file", () => {
        expect(options[0].value).toBe("q:max");
        expect(options[0].taskOptions).toEqual({ quality: "best" });
        expect(options[0].label).toContain("360p");
        expect(options[0].label).toContain("single file");
        expect(options[0].label).toContain("(~29 MB)");
    });

    test("tiers are limited to combined formats (video-only tracks are unusable)", () => {
        const tiers = options.filter(o => /^q:\d+$/.test(o.value));
        expect(tiers.map(o => o.value)).toEqual(["q:360"]);
        expect(tiers[0].taskOptions).toEqual({ quality: 360 });
    });

    test("audio tier still offered (no re-encode happens without ffmpeg)", () => {
        const audio = options.find(o => o.value === "q:audio");
        expect(audio).toBeDefined();
        expect(audio.taskOptions).toEqual({ audioOnly: true });
    });
});

describe("deriveQualityOptions — edge cases", () => {
    test("audio-only site yields only the audio tier", () => {
        const options = deriveQualityOptions([
            { formatId: "140", ext: "m4a", hasVideo: false, hasAudio: true, tbr: 128, filesize: 4_000_000 }
        ], true);
        expect(options.map(o => o.value)).toEqual(["q:audio"]);
        expect(options[0].label).toContain("m4a");
        expect(options[0].label).toContain("128k");
    });

    test("empty or missing format list yields no options (UI falls back)", () => {
        expect(deriveQualityOptions([], true)).toEqual([]);
        expect(deriveQualityOptions(null, true)).toEqual([]);
        expect(deriveQualityOptions(undefined, false)).toEqual([]);
    });

    test("no sizes known — labels omit the size note", () => {
        const options = deriveQualityOptions([
            { formatId: "137", ext: "mp4", height: 1080, hasVideo: true, hasAudio: false, tbr: 4000 },
            { formatId: "140", ext: "m4a", hasVideo: false, hasAudio: true, tbr: 128 }
        ], true);
        expect(options.every(o => !o.label.includes("(~"))).toBe(true);
    });

    test("video track without height degrades to a generic label", () => {
        const options = deriveQualityOptions([
            { formatId: "hls-1", ext: "mp4", hasVideo: true, hasAudio: false, tbr: 3000 },
            { formatId: "140", ext: "m4a", hasVideo: false, hasAudio: true, tbr: 128 }
        ], true);
        expect(options[0].label).toContain("— video + best audio");
        expect(options.filter(o => /^q:\d+$/.test(o.value))).toEqual([]);
    });
});
