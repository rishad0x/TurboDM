// Derives friendly quality tiers from a yt-dlp probe's format list, e.g.
// "Highest quality — video 1080p + best audio", descending heights, audio-only.
// Pure module — no Electron, no process — so it is unit-testable.

function fmtHeight(f) {
    return f.height ? `${f.height}p` : "video";
}

function fmtBytes(n) {
    if (!n || n <= 0) return null;
    if (n >= 1024 * 1024 * 1024) return `~${(n / (1024 * 1024 * 1024)).toFixed(1)} GB`;
    if (n >= 1024 * 1024) return `~${Math.round(n / (1024 * 1024))} MB`;
    return `~${Math.max(1, Math.round(n / 1024))} KB`;
}

function sizeNote(videoFormat, audioFormat) {
    const v = videoFormat?.filesize || 0;
    if (v <= 0) return ""; // sites often omit video sizes — an audio-only estimate would mislead
    const a = audioFormat?.filesize || 0;
    const note = fmtBytes(v + a);
    return note ? ` (${note})` : "";
}

function uniqueHeightsDesc(formats, limit) {
    const seen = new Set();
    const heights = [];
    for (const f of formats) {
        if (!f.height || seen.has(f.height)) continue;
        seen.add(f.height);
        heights.push(f.height);
    }
    return heights.sort((a, b) => b - a).slice(0, limit);
}

export function deriveQualityOptions(formats, hasFfmpeg = true) {
    const list = (formats || []).filter(f => f && f.formatId);
    const video = list.filter(f => f.hasVideo)
        .sort((a, b) => (b.height || 0) - (a.height || 0) || (b.tbr || 0) - (a.tbr || 0));
    const audio = list.filter(f => f.hasAudio && !f.hasVideo)
        .sort((a, b) => (b.tbr || 0) - (a.tbr || 0));
    const combined = video.filter(f => f.hasAudio);

    const options = [];

    if (hasFfmpeg && video.length) {
        // Merging available: any video track + the best audio track.
        const top = video[0];
        const topLabel = top.height ? `video ${top.height}p` : "video";
        options.push({
            value: "q:max",
            label: `Highest quality — ${topLabel} + best audio${sizeNote(top, audio[0])}`,
            taskOptions: { quality: "max" }
        });
        for (const h of uniqueHeightsDesc(video, 8)) {
            const rep = video.find(f => f.height === h);
            options.push({
                value: `q:${h}`,
                label: `${h}p — video up to ${h}p + best audio${sizeNote(rep, audio[0])}`,
                taskOptions: { quality: h }
            });
        }
    } else if (!hasFfmpeg && combined.length) {
        // No ffmpeg: only pre-combined (progressive) files are downloadable.
        const top = combined[0];
        options.push({
            value: "q:max",
            label: `Highest quality — ${fmtHeight(top)} single file${top.filesize ? ` (${fmtBytes(top.filesize)})` : ""}`,
            taskOptions: { quality: "best" }
        });
        for (const h of uniqueHeightsDesc(combined, 8)) {
            const rep = combined.find(f => f.height === h);
            options.push({
                value: `q:${h}`,
                label: `${h}p — single file${rep.filesize ? ` (${fmtBytes(rep.filesize)})` : ""}`,
                taskOptions: { quality: h }
            });
        }
    }
    // Without ffmpeg, video-only tracks can't be merged into a playable file — skipped.

    if (audio.length || list.some(f => f.hasAudio)) {
        const best = audio[0];
        const detail = best ? `(${best.ext || "?"} · ${Math.round(best.tbr || 0)}k)` : "";
        options.push({
            value: "q:audio",
            label: `Audio only — best audio${detail ? ` ${detail}` : ""}`,
            taskOptions: { audioOnly: true }
        });
    }

    return options;
}
