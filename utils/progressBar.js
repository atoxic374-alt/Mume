'use strict';

const { createCanvas, GlobalFonts, loadImage } = require('@napi-rs/canvas');
const path = require('path');

// ── Font registration: try bundled fonts so text always renders ───────────────
(function registerFallbackFonts() {
    const candidates = [
        {
            file: '/usr/share/fonts/truetype/noto/NotoSans-Regular.ttf',
            family: 'PB-NotoSansRegular',
        },
        {
            file: '/usr/share/fonts/truetype/noto/NotoSans-SemiBold.ttf',
            family: 'PB-NotoSansSemiBold',
        },
        {
            file: path.join(__dirname, '../node_modules/duratiform/docs/fonts/Montserrat/Montserrat-Bold.ttf'),
            family: 'PB-Montserrat',
        },
        {
            file: path.join(__dirname, '../node_modules/duratiform/docs/fonts/Montserrat/Montserrat-Regular.ttf'),
            family: 'PB-Montserrat',
        },
        {
            file: path.join(__dirname, '../node_modules/duratiform/docs/fonts/Source-Sans-Pro/sourcesanspro-regular-webfont.ttf'),
            family: 'PB-SourceSans',
        },
    ];
    for (const { file, family } of candidates) {
        try { GlobalFonts.registerFromPath(file, family); } catch (_) {}
    }
})();

// ── Pick the best font available at runtime ───────────────────────────────────
function resolveFont(size = 19, bold = true) {
    const weight    = bold ? 'bold ' : '';
    const available = new Set((GlobalFonts.families || []).map(f => f.family));
    const priority  = ['PB-NotoSansRegular', 'PB-NotoSansSemiBold', 'PB-Montserrat', 'PB-SourceSans', 'DejaVu Sans', 'DejaVu Serif'];
    for (const family of priority) {
        if (available.has(family)) return `${weight}${size}px "${family}"`;
    }
    // last resort — system name; may still work on some hosts
    return `${weight}${size}px sans-serif`;
}

// ── Validate that a text string actually renders with non-zero width ──────────
function fontRendersText(ctx, text, font) {
    try {
        ctx.font = font;
        const w = ctx.measureText(text).width;
        return Number.isFinite(w) && w > 2;
    } catch (_) {
        return false;
    }
}

// ── Pick the first font (from a list) that measurably renders the sample ─────
function pickWorkingFont(ctx, sample, size = 19, bold = true) {
    const weight    = bold ? 'bold ' : '';
    const available = new Set((GlobalFonts.families || []).map(f => f.family));
    const priority  = ['PB-NotoSansRegular', 'PB-NotoSansSemiBold', 'PB-Montserrat', 'PB-SourceSans', 'DejaVu Sans', 'DejaVu Serif', 'DejaVu Sans Mono'];
    for (const family of priority) {
        if (!available.has(family)) continue;
        const font = `${weight}${size}px "${family}"`;
        if (fontRendersText(ctx, sample, font)) return font;
    }
    // final fallback — try plain sans-serif regardless
    return `${weight}${size}px sans-serif`;
}

const PROGRESS_CACHE_MAX_ENTRIES = 2048;
const PROGRESS_CACHE_MAX_BYTES = 24 * 1024 * 1024;
const PROGRESS_CACHE_TTL_MS = 4 * 60 * 60 * 1000; // 4h — covers pre-warmed entries for long tracks
const progressCache = new Map();
let progressCacheBytes = 0;
const ARTWORK_CACHE_MAX_ENTRIES = 64;
const artworkCache = new Map();
const artworkPending = new Map();

async function loadCachedArtwork(url) {
    if (!url) return null;
    const key = String(url);
    const cached = artworkCache.get(key);
    if (cached) return cached;
    if (artworkPending.has(key)) return artworkPending.get(key);
    const task = loadImage(key)
        .then(image => {
            artworkCache.set(key, image);
            while (artworkCache.size > ARTWORK_CACHE_MAX_ENTRIES) {
                artworkCache.delete(artworkCache.keys().next().value);
            }
            return image;
        })
        .catch(() => null)
        .finally(() => artworkPending.delete(key));
    artworkPending.set(key, task);
    return task;
}

function preloadNowPlayingArtwork(url) {
    return loadCachedArtwork(url);
}

// ── مطابق لـ shortDuration في music.js لتجنب الاعتماد المتقاطع ──────────────
function _shortDuration(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return 'Live';
    const total = Math.floor(value / 1000);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = String(total % 60).padStart(2, '0');
    return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}

function normalizeColorNumber(input) {
    if (typeof input === 'number' && Number.isFinite(input)) {
        return input & 0xFFFFFF;
    }

    const raw = String(input || '').trim();
    if (!raw) return 0x7d8b7f;

    const hex = raw.startsWith('#') ? raw.slice(1) : raw.replace(/^0x/i, '');
    const parsed = parseInt(hex, 16);
    return Number.isFinite(parsed) ? parsed & 0xFFFFFF : 0x7d8b7f;
}

function drawPlatformLogo(ctx, platform, x, y, size = 24) {
    const key = String(platform || '').toLowerCase();
    ctx.save();
    if (key.includes('spotify') || key === 'spsearch') {
        ctx.fillStyle = '#1ed760';
        ctx.beginPath(); ctx.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2); ctx.fill();
        ctx.strokeStyle = '#07150b'; ctx.lineWidth = 2;
        for (const offset of [7, 12, 17]) { ctx.beginPath(); ctx.arc(x + size / 2, y + offset, size * 0.28, Math.PI * 1.12, Math.PI * 1.88); ctx.stroke(); }
    } else if (key.includes('soundcloud') || key === 'scsearch') {
        ctx.fillStyle = '#ff6b2b';
        ctx.beginPath(); ctx.arc(x + 9, y + 15, 7, 0, Math.PI * 2); ctx.arc(x + 16, y + 10, 9, 0, Math.PI * 2); ctx.arc(x + 22, y + 15, 7, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(x + 7, y + 15, 19, 7);
    } else if (key.includes('apple') || key === 'amsearch') {
        ctx.fillStyle = '#f2f2f2';
        ctx.beginPath(); ctx.arc(x + 12, y + 14, 8, 0, Math.PI * 2); ctx.fill();
        ctx.fillRect(x + 18, y + 5, 3, 11); ctx.beginPath(); ctx.ellipse(x + 22, y + 5, 4, 2.5, -0.45, 0, Math.PI * 2); ctx.fill();
    } else {
        ctx.fillStyle = '#ff2020';
        fillRoundedRect(ctx, x, y + 3, size, size * 0.72, 6);
        ctx.fillStyle = '#fff';
        ctx.beginPath(); ctx.moveTo(x + 10, y + 8); ctx.lineTo(x + 10, y + 19); ctx.lineTo(x + 19, y + 13.5); ctx.closePath(); ctx.fill();
    }
    ctx.restore();
}

function drawStateIcon(ctx, type, x, y, color) {
    ctx.save();
    ctx.fillStyle = 'rgba(8,9,13,0.64)';
    ctx.strokeStyle = rgba(color, 0.88);
    ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(x + 13, y + 13, 12, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    ctx.fillStyle = rgba(color, 0.98);
    ctx.font = resolveFont(16, true);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(type === 'loop' ? '↻' : '▶', x + 13, y + 13);
    ctx.restore();
}

async function loadOptionalIcon(url) {
    if (!url) return null;
    try { return await loadImage(url); } catch (_) { return null; }
}

function drawPngIcon(ctx, image, x, y, size = 24) {
    if (!image) return;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.38)';
    ctx.shadowBlur = 8;
    ctx.drawImage(image, x, y, size, size);
    ctx.restore();
}

function fitText(ctx, value, maxWidth) {
    const text = String(value || '');
    if (ctx.measureText(text).width <= maxWidth) return text;
    const ellipsis = '…';
    let end = text.length;
    while (end > 1 && ctx.measureText(`${text.slice(0, end)}${ellipsis}`).width > maxWidth) end--;
    return `${text.slice(0, end)}${ellipsis}`;
}

async function buildNowPlayingCardAttachment({ artworkUrl, title = 'Unknown track', author = 'Unknown artist', requester = '', status = 'NOW PLAYING', platform = 'youtube', autoPlay = '', loopEnabled = false, position = 0, duration = 0, color, width = 1000, height = 320 } = {}) {
    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');
    ctx.save();
    roundedRectPath(ctx, 0, 0, width, height, 24);
    ctx.clip();
    const accent = colorParts(color);
    const dark = mixColor(accent, { r: 16, g: 15, b: 24 }, 0.72);
    let artwork = null;
    try { if (artworkUrl) artwork = await loadCachedArtwork(artworkUrl); } catch (_) {}
    if (artwork) {
        const scale = Math.max(width / artwork.width, height / artwork.height);
        const dw = artwork.width * scale * 1.12;
        const dh = artwork.height * scale * 1.12;
        ctx.save();
        ctx.filter = 'blur(18px)';
        ctx.globalAlpha = 0.78;
        ctx.drawImage(artwork, (width - dw) / 2, (height - dh) / 2, dw, dh);
        ctx.restore();
    } else {
        ctx.fillStyle = `rgb(${dark.r},${dark.g},${dark.b})`;
        ctx.fillRect(0, 0, width, height);
    }
    const shade = ctx.createLinearGradient(0, 0, width, 0);
    shade.addColorStop(0, 'rgba(7,9,13,0.62)');
    shade.addColorStop(0.48, 'rgba(7,9,13,0.52)');
    shade.addColorStop(1, 'rgba(7,9,13,0.72)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, width, height);
    const colorWash = ctx.createRadialGradient(width * 0.46, height * 0.72, 20, width * 0.46, height * 0.72, width * 0.62);
    colorWash.addColorStop(0, rgba(accent, 0.22));
    colorWash.addColorStop(1, rgba(accent, 0));
    ctx.fillStyle = colorWash;
    ctx.fillRect(0, 0, width, height);
    const pad = 28;
    const coverSize = Math.min(240, height - pad * 2);
    try {
        if (artworkUrl) {
            const image = artwork;
            if (!image) throw new Error('Artwork unavailable');
            ctx.save();
            ctx.shadowColor = 'rgba(0,0,0,0.62)';
            ctx.shadowBlur = 22;
            ctx.shadowOffsetX = 8;
            ctx.shadowOffsetY = 12;
            ctx.fillStyle = 'rgba(8,9,13,0.92)';
            fillRoundedRect(ctx, pad, pad, coverSize, coverSize, 22);
            ctx.restore();
            ctx.save();
            roundedRectPath(ctx, pad, pad, coverSize, coverSize, 22);
            ctx.clip();
            const scale = Math.max(coverSize / image.width, coverSize / image.height);
            const dw = image.width * scale;
            const dh = image.height * scale;
            ctx.drawImage(image, pad + (coverSize - dw) / 2, pad + (coverSize - dh) / 2, dw, dh);
            ctx.restore();
            ctx.save();
            roundedRectPath(ctx, pad + 1, pad + 1, coverSize - 2, coverSize - 2, 21);
            ctx.strokeStyle = 'rgba(255,255,255,0.42)';
            ctx.lineWidth = 2;
            ctx.stroke();
            ctx.beginPath();
            ctx.moveTo(pad + 22, pad + coverSize - 3);
            ctx.lineTo(pad + coverSize - 22, pad + coverSize - 3);
            ctx.strokeStyle = 'rgba(0,0,0,0.42)';
            ctx.lineWidth = 3;
            ctx.stroke();
            ctx.restore();
        }
    } catch (_) {}
    const platformText = String(platform || '').toLowerCase().includes('spotify') || String(platform || '').toLowerCase() === 'spsearch'
        ? 'Spotify'
        : String(platform || '').toLowerCase().includes('soundcloud') || String(platform || '').toLowerCase() === 'scsearch'
            ? 'SoundCloud'
            : String(platform || '').toLowerCase().includes('apple') || String(platform || '').toLowerCase() === 'amsearch'
                ? 'Apple Music'
                : String(platform || '').toLowerCase().includes('deezer') || String(platform || '').toLowerCase() === 'dzsearch'
                    ? 'Deezer'
                    : 'YouTube';
    const topLabels = [
        { text: platformText, color: 'rgba(235,237,242,0.62)' },
        autoPlay ? { text: 'AUTO PLAY', color: rgba(accent, 0.98) } : null,
        loopEnabled ? { text: 'LOOP', color: rgba(accent, 0.98) } : null,
    ].filter(Boolean);
    ctx.font = resolveFont(12, false);
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    let topX = width - 30;
    for (let i = topLabels.length - 1; i >= 0; i--) {
        const item = topLabels[i];
        ctx.fillStyle = item.color;
        ctx.fillText(item.text, topX, 27);
        topX -= ctx.measureText(item.text).width;
        if (i > 0) {
            ctx.fillStyle = 'rgba(235,237,242,0.3)';
            ctx.fillText('  ·  ', topX, 27);
            topX -= ctx.measureText('  ·  ').width;
        }
    }
    ctx.textAlign = 'left';
    ctx.textBaseline = 'alphabetic';
    const x = pad + coverSize + 36;
    ctx.fillStyle = rgba(accent, 0.95);
    ctx.beginPath(); ctx.arc(x + 5, 52, 5, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(225,225,232,0.72)';
    ctx.font = resolveFont(14, false);
    ctx.fillText(String(status).toUpperCase(), x + 20, 56);
    ctx.fillStyle = '#f5f5f7';
    ctx.font = resolveFont(32, true);
    ctx.fillText(fitText(ctx, title, width - x - 34), x, 104);
    ctx.fillStyle = 'rgba(241,241,245,0.86)';
    ctx.font = resolveFont(20, true);
    ctx.fillText(fitText(ctx, author, width - x - 34), x, 135);
    if (requester) {
        const label = `Requested by  ${String(requester).slice(0, 28)}`;
        ctx.font = resolveFont(14, false);
        const metrics = ctx.measureText(label);
        ctx.fillStyle = 'rgba(220,220,230,0.18)';
        fillRoundedRect(ctx, x, 151, metrics.width + 24, 29, 14);
        ctx.fillStyle = 'rgba(245,245,250,0.82)';
        ctx.font = resolveFont(14, false);
        ctx.fillText(label, x + 12, 170);
    }
    const waveX = x;
    const waveW = width - x - 36;
    const waveY = 238;
    const ratio = duration > 0 ? clamp(position / duration, 0, 1) : 0;
    const count = Math.max(48, Math.floor(waveW / 8));
    const gap = 2.5;
    const barW = Math.max(2, (waveW - gap * (count - 1)) / count);
    for (let i = 0; i < count; i++) {
        const rhythm = 0.3 + 0.7 * (0.5 + 0.5 * Math.sin(i * 0.63 + 0.7));
        const envelope = 0.72 + 0.28 * Math.pow(Math.sin(i * 0.17 + 1.2), 2);
        const barH = Math.max(5, Math.round(9 + 27 * rhythm * envelope));
        const bx = waveX + i * (barW + gap);
        ctx.fillStyle = i / Math.max(1, count - 1) <= ratio ? rgba(accent, 0.98) : 'rgba(150,150,160,0.55)';
        fillRoundedRect(ctx, bx, waveY - barH / 2, barW, barH, Math.min(barW / 2, 3));
    }
    ctx.fillStyle = '#fff';
    ctx.beginPath(); ctx.arc(waveX + waveW * ratio, waveY, 8, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = 'rgba(220,222,230,0.8)';
    ctx.font = resolveFont(13, false);
    ctx.fillText(_shortDuration(position), waveX, 276);
    ctx.textAlign = 'right';
    ctx.fillText(_shortDuration(duration), waveX + waveW, 276);
    ctx.textAlign = 'left';
    ctx.restore();
    roundedRectPath(ctx, 1, 1, width - 2, height - 2, 23);
    ctx.strokeStyle = 'rgba(235,238,245,0.28)';
    ctx.lineWidth = 2;
    ctx.stroke();
    return { attachment: canvas.toBuffer('image/png'), name: 'now-playing-card.png' };
}

function colorParts(input) {
    const value = normalizeColorNumber(input);
    return {
        value,
        hex: value.toString(16).padStart(6, '0'),
        r: (value >> 16) & 255,
        g: (value >> 8) & 255,
        b: value & 255,
    };
}

function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
}

function rgba({ r, g, b }, alpha) {
    return `rgba(${r},${g},${b},${alpha})`;
}

function mixChannel(a, b, ratio) {
    return Math.round(a + (b - a) * ratio);
}

function mixColor(color, target, ratio) {
    return {
        r: mixChannel(color.r, target.r, ratio),
        g: mixChannel(color.g, target.g, ratio),
        b: mixChannel(color.b, target.b, ratio),
    };
}

function roundedRectPath(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, width / 2, height / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
}

function fillRoundedRect(ctx, x, y, width, height, radius) {
    if (width <= 0 || height <= 0) return;
    roundedRectPath(ctx, x, y, width, height, radius);
    ctx.fill();
}

// Draw compact time labels with a restrained accent edge. The text remains
// white for readability; the bot/progress color is only used as a soft 1px
// contour and shadow so it never overwhelms the digits at small sizes.
function drawCompactTimeLabel(ctx, text, x, y, align, accent) {
    if (!text) return;

    ctx.save();
    ctx.textAlign = align;
    ctx.textBaseline = 'middle';
    // Keep the digits clean and separated; use a restrained glow so the accent
    // is visible on black without turning the small labels into heavy outlines.
    ctx.shadowColor = rgba(accent, 0.44);
    ctx.shadowBlur = 1;
    ctx.shadowOffsetX = 0;
    ctx.shadowOffsetY = 0;
    ctx.fillStyle = 'rgb(225,227,232)';
    ctx.fillText(text, x, y);
    ctx.restore();
}

function compactLabelKey(currentLabel, durationLabel) {
    return `${currentLabel || 'x'}-${durationLabel || 'x'}`
        .replace(/[^a-z0-9]+/gi, '')
        .slice(0, 24) || 'labels';
}

function progressCacheGet(key) {
    const entry = progressCache.get(key);
    if (!entry) return null;

    if (entry.expiresAt <= Date.now()) {
        progressCache.delete(key);
        progressCacheBytes -= entry.bytes;
        return null;
    }

    progressCache.delete(key);
    progressCache.set(key, entry);
    return {
        attachment: entry.attachment,
        name: entry.name,
        ratio: entry.ratio,
        cacheHit: true,
    };
}

function trimProgressCache() {
    while (
        progressCache.size > PROGRESS_CACHE_MAX_ENTRIES
        || progressCacheBytes > PROGRESS_CACHE_MAX_BYTES
    ) {
        const oldestKey = progressCache.keys().next().value;
        if (!oldestKey) break;
        const oldest = progressCache.get(oldestKey);
        progressCache.delete(oldestKey);
        progressCacheBytes -= oldest?.bytes || 0;
    }
}

function progressCacheSet(key, result) {
    if (!result?.attachment?.length) return result;
    const bytes = result.attachment.length;
    if (bytes > PROGRESS_CACHE_MAX_BYTES) return result;

    const old = progressCache.get(key);
    if (old) {
        progressCache.delete(key);
        progressCacheBytes -= old.bytes;
    }

    progressCache.set(key, {
        attachment: result.attachment,
        name: result.name,
        ratio: result.ratio,
        bytes,
        expiresAt: Date.now() + PROGRESS_CACHE_TTL_MS,
    });
    progressCacheBytes += bytes;
    trimProgressCache();
    return result;
}

function buildProgressBarAttachment({ position = 0, duration = 0, color, currentLabel = '', durationLabel = '', width = 860, height = 58, variant = 'default' } = {}) {
    const base = colorParts(color);
    const light = mixColor(base, { r: 255, g: 255, b: 255 }, 0.10);
    const dark = mixColor(base, { r: 0, g: 0, b: 0 }, 0.30);
    const durationMs = Number(duration || 0);
    const positionMs = Number(position || 0);
    const ratio = durationMs > 0 ? clamp(positionMs / durationMs, 0, 1) : 0;
    const bucket = durationMs > 0 ? Math.round(ratio * 1000) : 0;
    const labelKey = compactLabelKey(currentLabel, durationLabel);
    const cacheKey = [
        variant,
        base.hex,
        width,
        height,
        bucket,
        currentLabel || '',
        durationLabel || '',
    ].join('|');
    const cached = progressCacheGet(cacheKey);
    if (cached) return cached;

    const canvas = createCanvas(width, height);
    const ctx = canvas.getContext('2d');

    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    ctx.clearRect(0, 0, width, height);

    if (variant === 'discordCompact') {
        const W       = width;
        const H       = Math.max(56, height);
        const GUTTER  = 12;
        const RAIL_H  = 5;
        const KNOB_R  = 5;

        const cDisc = createCanvas(W, H);
        const cx    = cDisc.getContext('2d');
        cx.clearRect(0, 0, W, H);

        // ── Resolve font: pick first family that measurably renders digits ───────
        const sampleText = currentLabel || durationLabel || '0:00';
        // Match the approved preview: medium-weight, clean digits rather than
        // the heavier bold treatment used by the older progress-bar version.
        const FONT = pickWorkingFont(cx, sampleText, 14, false);

        // ── Measure labels first so the rail sits between them ──────────────────
        cx.font         = FONT;
        cx.textBaseline = 'middle';
        const curW  = currentLabel  ? Math.ceil(cx.measureText(currentLabel).width)  + 6 : 0;
        const totW  = durationLabel ? Math.ceil(cx.measureText(durationLabel).width) + 6 : 0;

        const railX  = curW  > 0 ? curW  + GUTTER * 2 : GUTTER;
        const railEnd = W - (totW > 0 ? totW + GUTTER * 2 : GUTTER);
        const railW  = Math.max(20, railEnd - railX);
        const railY  = Math.round((H - RAIL_H) / 2);
        const fillW  = Math.max(0, Math.min(railW, railW * ratio));
        const knobX  = Math.max(railX + KNOB_R, Math.min(railX + fillW, railEnd - KNOB_R));
        const knobY  = railY + RAIL_H / 2;

        // ── 1. Voice-note waveform ───────────────────────────────────────────────
        // The bars deliberately use a deterministic rhythm, so the same track
        // position edits cleanly without the waveform jumping between renders.
        const barCount = Math.max(36, Math.floor(railW / 8));
        const barGap = Math.max(2, railW / barCount * 0.32);
        const barWidth = Math.max(2, railW / barCount - barGap);
        const centerY = H / 2;
        for (let i = 0; i < barCount; i++) {
            const t = barCount <= 1 ? 0 : i / (barCount - 1);
            const rhythm = 0.28 + 0.72 * (0.5 + 0.5 * Math.sin(i * 0.63 + 0.7));
            const envelope = 0.72 + 0.28 * Math.pow(Math.sin(i * 0.17 + 1.2), 2);
            const barHeight = Math.max(4, Math.round((8 + 28 * rhythm * envelope) * (H / 52)));
            const x = railX + i * (barWidth + barGap);
            const y = centerY - barHeight / 2;
            const played = t <= ratio;
            cx.fillStyle = played ? rgba(base, 0.98) : 'rgba(130,133,143,0.58)';
            fillRoundedRect(cx, x, y, barWidth, barHeight, Math.min(barWidth / 2, 3));
        }

        // ── 3. Knob ──────────────────────────────────────────────────────────────
        // White center with a clearer, color-aware edge and restrained glow.
        // Both the edge and glow follow the same accent as the filled rail.
        cx.save();
        cx.shadowColor = rgba(base, 0.42);
        cx.shadowBlur = 4;
        cx.fillStyle = 'rgb(248,249,255)';
        cx.beginPath();
        cx.arc(knobX, knobY, KNOB_R, 0, Math.PI * 2);
        cx.fill();
        cx.restore();

        cx.strokeStyle = rgba(base, 0.82);
        cx.lineWidth = 1.5;
        cx.beginPath();
        cx.arc(knobX, knobY, KNOB_R - 0.5, 0, Math.PI * 2);
        cx.stroke();

        // ── 4. Time labels drawn LAST so they are always on top ─────────────────
        cx.font         = FONT;
        cx.textBaseline = 'middle';

        // current time — right-aligned, sitting left of the rail
        if (currentLabel) {
            const tx = railX - GUTTER;
            drawCompactTimeLabel(cx, currentLabel, tx, H / 2, 'right', base);
        }

        // total duration — left-aligned, sitting right of the rail
        if (durationLabel) {
            const tx = railEnd + GUTTER;
            drawCompactTimeLabel(cx, durationLabel, tx, H / 2, 'left', base);
        }

        return progressCacheSet(cacheKey, {
            attachment: cDisc.toBuffer('image/png'),
            name: `progress-compact-v5-${base.hex}-${W}x${H}-${bucket}-${labelKey}.png`,
            ratio,
        });
    }

    const railX = currentLabel ? 96 : 24;
    const railW = width - railX - (durationLabel ? 96 : 24);
    const railH = 18;
    const railY = Math.round((height - railH) / 2);
    const radius = 4;
    const knobRadius = railH / 2;
    const fillW = railW * ratio;
    const knobX = railX + fillW;
    const knobY = railY + railH / 2;

    if (currentLabel || durationLabel) {
        ctx.font = '600 25px sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillStyle = 'rgba(242,243,248,0.92)';
        ctx.textAlign = 'left';
        if (currentLabel) ctx.fillText(currentLabel, 0, height / 2);
        ctx.textAlign = 'right';
        if (durationLabel) ctx.fillText(durationLabel, width, height / 2);
    }

    const bg = ctx.createLinearGradient(railX, railY, railX + railW, railY);
    bg.addColorStop(0, 'rgba(96,99,109,0.34)');
    bg.addColorStop(1, 'rgba(96,99,109,0.26)');
    ctx.fillStyle = bg;
    fillRoundedRect(ctx, railX, railY, railW, railH, radius);

    if (fillW > 0.5) {
        const fill = ctx.createLinearGradient(railX, railY, railX + railW, railY);
        fill.addColorStop(0, rgba(base, 1));
        fill.addColorStop(0.72, rgba(light, 1));
        fill.addColorStop(1, rgba(dark, 1));

        ctx.save();
        ctx.shadowColor = rgba(base, 0.28);
        ctx.shadowBlur = 4;
        ctx.fillStyle = fill;
        fillRoundedRect(ctx, railX, railY, fillW, railH, radius);
        ctx.restore();
    }

    ctx.save();
    ctx.shadowColor = rgba(base, 0.34);
    ctx.shadowBlur = 5;
    ctx.fillStyle = 'rgba(248,249,255,0.96)';
    ctx.beginPath();
    ctx.arc(knobX, knobY, knobRadius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    ctx.strokeStyle = rgba(base, 0.72);
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(knobX, knobY, knobRadius - 1, 0, Math.PI * 2);
    ctx.stroke();

    return progressCacheSet(cacheKey, {
        attachment: canvas.toBuffer('image/png'),
        name: `progress-${base.hex}-${bucket}.png`,
        ratio,
    });
}

/**
 * Pre-warms the progress bar cache for all 1001 bucket positions of a track.
 * Renders in small batches via setImmediate so the event loop stays free.
 * Returns a cancel function — call it if the track changes before warming finishes.
 *
 * @param {{ color, duration, width?, height?, variant?, durationLabel? }} opts
 * @returns {() => void} cancel
 */
function prewarmProgressBarCache({ color, duration, width = 800, height = 52, variant = 'discordCompact', durationLabel } = {}) {
    if (!duration || duration <= 0) return () => {};

    const dl = durationLabel ?? _shortDuration(duration);
    const BATCH_SIZE = 5; // tiny batches — each canvas render ~1-3ms
    let bucket = 0;
    let cancelled = false;
    let timer = null;

    function renderBatch() {
        if (cancelled) return;
        const end = Math.min(bucket + BATCH_SIZE, 1001);
        for (; bucket < end; bucket++) {
            const position = Math.round((bucket / 1000) * duration);
            buildProgressBarAttachment({
                position,
                duration,
                color,
                currentLabel: _shortDuration(position),
                durationLabel: dl,
                width,
                height,
                variant,
            });
        }
        if (bucket <= 1000 && !cancelled) {
            timer = setImmediate(renderBatch);
            timer?.unref?.();
        }
    }

    timer = setImmediate(renderBatch);
    timer?.unref?.();

    return function cancel() {
        cancelled = true;
        if (timer) { clearImmediate(timer); timer = null; }
    };
}

module.exports = {
    buildProgressBarAttachment,
    buildNowPlayingCardAttachment,
    normalizeColorNumber,
    preloadNowPlayingArtwork,
    prewarmProgressBarCache,
};
