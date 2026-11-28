// Main-process glue around electron-updater: check → ask → download → install.
// Ask-first: nothing downloads until the renderer explicitly calls download().
// Portable builds cannot self-update (electron-updater limitation) and report
// supported:false so the renderer can offer a Releases link instead.
// Uses GitHub Releases via the app-update.yml electron-builder emits from the
// "publish" config (owner rishad0x, repo TurboDM).
import { app } from "electron";

let autoUpdater = null;
let sendEvent = null;

const state = {
    latest: null,
    checking: false,
    downloading: false,
    downloaded: false,
    progress: null,
    error: null
};

export function isPortableBuild() {
    return !!process.env.PORTABLE_EXECUTABLE_DIR;
}

function emit(payload) {
    if (sendEvent) sendEvent(payload);
}

function bindAutoUpdaterEvents() {
    autoUpdater.on("checking-for-update", () => {
        state.checking = true;
        state.error = null;
        emit({ type: "checking" });
    });
    autoUpdater.on("update-available", (info) => {
        state.checking = false;
        state.latest = info?.version || null;
        emit({ type: "available", version: state.latest });
    });
    autoUpdater.on("update-not-available", () => {
        state.checking = false;
        emit({ type: "not-available" });
    });
    autoUpdater.on("download-progress", (p) => {
        state.downloading = true;
        state.progress = {
            percent: Math.round(p.percent || 0),
            transferred: p.transferred || 0,
            total: p.total || 0,
            bytesPerSecond: p.bytesPerSecond || 0
        };
        emit({ type: "progress", ...state.progress });
    });
    autoUpdater.on("update-downloaded", (info) => {
        state.downloading = false;
        state.downloaded = true;
        emit({ type: "downloaded", version: info?.version || state.latest });
    });
    autoUpdater.on("error", (err) => {
        state.checking = false;
        state.downloading = false;
        state.error = String(err?.message || err);
        emit({ type: "error", message: state.error });
    });
}

export async function initAppUpdater(onEvent) {
    sendEvent = typeof onEvent === "function" ? onEvent : null;
    if (isPortableBuild()) return { supported: false };
    if (autoUpdater) return { supported: true };

    try {
        const mod = await import("electron-updater");
        autoUpdater = mod.autoUpdater || mod.default?.autoUpdater;
        if (!autoUpdater) throw new Error("electron-updater export not found");
        autoUpdater.autoDownload = false;
        autoUpdater.autoInstallOnAppQuit = true;
        autoUpdater.allowPrerelease = false;
        bindAutoUpdaterEvents();
    } catch (err) {
        autoUpdater = null;
        state.error = String(err?.message || err);
    }
    return { supported: !!autoUpdater };
}

export function getAppUpdateStatus() {
    return {
        supported: !!autoUpdater,
        portable: isPortableBuild(),
        currentVersion: app.getVersion(),
        ...state
    };
}

export async function checkForAppUpdate() {
    if (!autoUpdater) throw new Error("Updater unavailable");
    const res = await autoUpdater.checkForUpdates();
    state.latest = res?.updateInfo?.version || state.latest;
    return getAppUpdateStatus();
}

export async function downloadAppUpdate() {
    if (!autoUpdater) throw new Error("Updater unavailable");
    if (!state.latest) await checkForAppUpdate();
    await autoUpdater.downloadUpdate();
    return getAppUpdateStatus();
}

export function installAppUpdate() {
    if (!autoUpdater || !state.downloaded) {
        throw new Error("No downloaded update to install");
    }
    // Assisted NSIS installer (oneClick: false) shows its wizard and, with
    // isForceRunAfter, relaunches TurboDM when it finishes.
    autoUpdater.quitAndInstall(false, true);
}
