// Main-process updater: check → download the new Setup as a real DM task
// (moving progress bar in the download list) → verify sha512 → popup with the
// file location → run the installer, which replaces the old version.
// No electron-updater: the check resolves the releases/latest redirect, the
// download goes through TaskManager, and latest.yml provides the checksum.
import { app } from "electron";
import { spawn } from "child_process";
import fs from "fs";
import path from "path";
import os from "os";
import {
    compareVersions,
    parseLatestYml,
    buildUpdateUrls,
    verifyFileSha512,
    fetchLatestTag
} from "./engine/updateCheck.js";

const UPDATER_DIR = process.env.TURBODM_UPDATER_DIR ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "turbodm-updater");
const STATE_FILE = path.join(UPDATER_DIR, "update-state.json");

let sendEvent = null;
let dm = null;
let latest = null;
let manifest = null;
let watchedTaskId = null;
let downloadedInfo = null;
let lastError = null;

export function isPortableBuild() {
    return !!process.env.PORTABLE_EXECUTABLE_DIR;
}

function emit(payload) {
    if (sendEvent) sendEvent(payload);
}

function readState() {
    try {
        return JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
    } catch (_) {
        return null;
    }
}

function writeState(s) {
    try {
        fs.mkdirSync(UPDATER_DIR, { recursive: true });
        fs.writeFileSync(STATE_FILE, JSON.stringify(s, null, 2));
    } catch (_) {}
}

function clearState(deleteFile) {
    try {
        const s = readState();
        if (s && deleteFile && s.filePath && fs.existsSync(s.filePath)) fs.unlinkSync(s.filePath);
    } catch (_) {}
    try { fs.unlinkSync(STATE_FILE); } catch (_) {}
    downloadedInfo = null;
}

// Removes electron-updater leftovers from earlier versions (root installer.exe,
// pending/ subtree, current.blockmap) so the folder only holds our own files.
function cleanupLegacyCache() {
    try { fs.rmSync(path.join(UPDATER_DIR, "pending"), { recursive: true, force: true }); } catch (_) {}
    for (const name of ["installer.exe", "current.blockmap"]) {
        try { fs.unlinkSync(path.join(UPDATER_DIR, name)); } catch (_) {}
    }
}

export async function initAppUpdater({ sendEvent: onEvent = null, createTask = null, getAllTasks = null, resumeTask = null, onTaskCompleted = null } = {}) {
    sendEvent = onEvent;
    dm = { createTask, getAllTasks, resumeTask };
    cleanupLegacyCache();
    // A persisted state for a version <= the running one is stale.
    const s = readState();
    if (s && compareVersions(s.version, app.getVersion()) <= 0) clearState(true);
    onTaskCompleted?.((json) => handleTaskCompleted(json));
    return { supported: true };
}

export function getAppUpdateStatus() {
    return {
        supported: true,
        portable: isPortableBuild(),
        currentVersion: app.getVersion(),
        latest,
        downloading: !!watchedTaskId,
        downloaded: !!downloadedInfo,
        filePath: downloadedInfo?.filePath || null,
        error: lastError
    };
}

export async function checkForAppUpdate() {
    const current = app.getVersion();
    const tag = await fetchLatestTag();
    if (!tag) throw new Error("Could not reach github.com to check for updates.");
    const clean = tag.replace(/^v/i, "");
    lastError = null;

    if (compareVersions(clean, current) <= 0) {
        latest = null;
        watchedTaskId = null;
        const s = readState();
        if (s && compareVersions(s.version, current) <= 0) clearState(true);
        return getAppUpdateStatus();
    }

    latest = clean;
    const { manifestUrl } = buildUpdateUrls(tag, null);
    try {
        const res = await fetch(manifestUrl, { headers: { "User-Agent": "TurboDM" }, signal: AbortSignal.timeout(15000) });
        manifest = res.ok ? parseLatestYml(await res.text()) : null;
    } catch (_) {
        manifest = null;
    }
    const fileName = manifest?.fileName || `TurboDM-Setup-${clean}.exe`;
    const { setupUrl } = buildUpdateUrls(tag, fileName);

    const s = readState();
    if (s && compareVersions(s.version, latest) === 0 && s.filePath && fs.existsSync(s.filePath)) {
        const verified = manifest?.sha512 ? await verifyFileSha512(s.filePath, manifest.sha512) : true;
        if (verified) {
            downloadedInfo = s;
            emit({ type: "downloaded", version: latest, filePath: s.filePath });
            return getAppUpdateStatus();
        }
        clearState(true);
    } else if (s) {
        // File missing or checksum stale — download again (spec).
        clearState(true);
    }

    const tasks = dm?.getAllTasks?.() || [];
    const existing = tasks.find(t => t.url === setupUrl) || null;
    if (existing) {
        watchedTaskId = existing.id;
        if (existing.status === "completed") {
            await finishVerification(existing.filePath, existing.totalSize);
        } else if (["paused", "failed", "queued"].includes(existing.status)) {
            await dm?.resumeTask?.(existing.id).catch?.(() => {});
        }
        return getAppUpdateStatus();
    }

    let task = null;
    try {
        task = await dm?.createTask?.({
            url: setupUrl,
            fileName,
            saveDir: UPDATER_DIR,
            flatSave: true,
            autoStart: true
        });
    } catch (err) {
        lastError = String(err?.message || err);
        emit({ type: "error", message: lastError });
        return getAppUpdateStatus();
    }
    watchedTaskId = task?.id || null;
    emit({ type: "available", version: latest });
    return getAppUpdateStatus();
}

function handleTaskCompleted(json) {
    if (watchedTaskId && json?.id === watchedTaskId) {
        watchedTaskId = null;
        finishVerification(json?.filePath || null, json?.totalSize || 0);
        return;
    }
    // A deferred auto-install fires as soon as the download list goes idle.
    if (autoInstallWhenIdle && downloadedInfo && !hasActiveDownloads()) {
        autoInstallWhenIdle = false;
        setTimeout(() => {
            if (installNow()) app.quit();
        }, 1500);
    }
}

async function finishVerification(fp, totalSize) {
    if (!fp || !fs.existsSync(fp) || (manifest?.size && fs.statSync(fp).size !== manifest.size && fs.statSync(fp).size !== totalSize)) {
        lastError = "The downloaded update is missing or incomplete — it will be retried on the next check.";
        emit({ type: "error", message: lastError });
        return getAppUpdateStatus();
    }
    if (manifest?.sha512) {
        const ok = await verifyFileSha512(fp, manifest.sha512);
        if (!ok) {
            try { fs.unlinkSync(fp); } catch (_) {}
            lastError = "The downloaded update failed its checksum — it was deleted and will be retried.";
            emit({ type: "error", message: lastError });
            return getAppUpdateStatus();
        }
    }
    downloadedInfo = {
        version: latest,
        fileName: manifest?.fileName || path.basename(fp),
        filePath: fp,
        sha512: manifest?.sha512 || null,
        size: manifest?.size || totalSize || fs.statSync(fp).size,
        downloadedAt: Date.now()
    };
    writeState(downloadedInfo);
    if (hasActiveDownloads()) {
        // Never kill in-progress downloads — wait for them to finish, then install.
        autoInstallWhenIdle = true;
        emit({ type: "downloaded", version: latest, filePath: fp, auto: false });
    } else {
        emit({ type: "downloaded", version: latest, filePath: fp, auto: true });
        setTimeout(() => {
            if (installNow()) app.quit();
        }, 2500);
    }
    return getAppUpdateStatus();
}

function hasActiveDownloads() {
    try {
        const tasks = dm?.getAllTasks?.() || [];
        return tasks.some(t => ["downloading", "connecting", "queued"].includes(String(t.status || "").toLowerCase()));
    } catch (_) {
        return false;
    }
}

function installNow() {
    const info = downloadedInfo || readState();
    if (!info?.filePath || !fs.existsSync(info.filePath)) return false;
    try {
        const proc = spawn(info.filePath, [], { detached: true, stdio: "ignore" });
        proc.unref();
        return true;
    } catch (_) {
        return false;
    }
}

export function installAppUpdate() {
    if (!installNow()) throw new Error("No downloaded update to install");
    setTimeout(() => app.quit(), 300);
}

let installOnQuit = false;
let autoInstallWhenIdle = false;

export function armInstallOnQuit() {
    installOnQuit = true;
}

// Called from the app's before-quit: spawns the installer detached so it
// survives the process exiting, and reports whether one was launched.
export function runInstallerOnQuitIfArmed() {
    installOnQuit = false;
    const info = downloadedInfo || readState();
    if (!info?.filePath || !fs.existsSync(info.filePath)) return false;
    try {
        const proc = spawn(info.filePath, [], { detached: true, stdio: "ignore" });
        proc.unref();
        return true;
    } catch (_) {
        return false;
    }
}
