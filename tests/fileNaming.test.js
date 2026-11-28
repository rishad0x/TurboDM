import { test, expect, describe, afterAll } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import { numberedFileName, uniqueFilePath, isPathTaken } from "../engine/fileNaming.js";

const dirs = [];
function tmpDir() {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "tdm-names-"));
    dirs.push(d);
    return d;
}

afterAll(() => {
    for (const d of dirs) {
        try { fs.rmSync(d, { recursive: true, force: true }); } catch (_) {}
    }
});

describe("numberedFileName", () => {
    test("appends the counter before the extension", () => {
        expect(numberedFileName("video.mp4", 1)).toBe("video (1).mp4");
        expect(numberedFileName("My Video (2024).mp4", 2)).toBe("My Video (2024) (2).mp4");
        expect(numberedFileName("日本語 ファイル.mkv", 3)).toBe("日本語 ファイル (3).mkv");
    });

    test("keeps names that have no extension", () => {
        expect(numberedFileName("download", 1)).toBe("download (1)");
        expect(numberedFileName("archive.tar.gz", 1)).toBe("archive.tar (1).gz");
    });
});

describe("uniqueFilePath", () => {
    test("returns the plain name when nothing is in the way", () => {
        const dir = tmpDir();
        expect(uniqueFilePath(dir, "video.mp4")).toBe(path.join(dir, "video.mp4"));
    });

    test("adds (1), then (2), when the file already exists", () => {
        const dir = tmpDir();
        fs.writeFileSync(path.join(dir, "video.mp4"), "a");
        expect(uniqueFilePath(dir, "video.mp4")).toBe(path.join(dir, "video (1).mp4"));

        fs.writeFileSync(path.join(dir, "video (1).mp4"), "b");
        expect(uniqueFilePath(dir, "video.mp4")).toBe(path.join(dir, "video (2).mp4"));
    });

    test("skips names reserved by queued tasks that have no file yet", () => {
        const dir = tmpDir();
        const reserved = [path.join(dir, "video.mp4")];
        expect(uniqueFilePath(dir, "video.mp4", reserved)).toBe(path.join(dir, "video (1).mp4"));

        reserved.push(path.join(dir, "video (1).mp4"));
        expect(uniqueFilePath(dir, "video.mp4", reserved)).toBe(path.join(dir, "video (2).mp4"));
    });

    test("isPathTaken sees files and reservations", () => {
        const dir = tmpDir();
        const file = path.join(dir, "x.bin");
        expect(isPathTaken(file)).toBe(false);
        fs.writeFileSync(file, "x");
        expect(isPathTaken(file)).toBe(true);
        expect(isPathTaken(path.join(dir, "y.bin"), [path.join(dir, "y.bin")])).toBe(true);
    });
});
