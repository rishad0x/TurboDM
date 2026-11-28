import fs from "fs";
import { join, basename, extname, resolve } from "path";

const MAX_SUFFIX = 9999;

// "video.mp4" -> "video (1).mp4"; names without an extension keep theirs.
export function numberedFileName(name, n) {
    const safe = basename(String(name ?? "").trim() || "download");
    const ext = extname(safe);
    const stem = ext && ext !== safe ? safe.slice(0, -ext.length) : safe;
    return `${stem} (${n})${ext && ext !== safe ? ext : ""}`;
}

function samePath(a, b) {
    const pa = resolve(a);
    const pb = resolve(b);
    return process.platform === "win32" ? pa.toLowerCase() === pb.toLowerCase() : pa === pb;
}

// A path is taken when a file is already on disk there, or when another task in
// this session has already reserved it (queued downloads have no file yet).
export function isPathTaken(filePath, reserved = []) {
    if (fs.existsSync(filePath)) return true;
    return reserved.some(p => p && samePath(p, filePath));
}

// First free name in dir: "<name>", then "<name> (1)", "<name> (2)", ...
export function uniqueFilePath(dir, name, reserved = []) {
    const wanted = basename(String(name ?? "").trim() || "download");
    const first = join(dir, wanted);
    if (!isPathTaken(first, reserved)) return first;

    for (let n = 1; n <= MAX_SUFFIX; n++) {
        const candidate = join(dir, numberedFileName(wanted, n));
        if (!isPathTaken(candidate, reserved)) return candidate;
    }

    // Effectively unreachable; never hand back a taken path.
    return join(dir, `${Date.now()}-${wanted}`);
}
