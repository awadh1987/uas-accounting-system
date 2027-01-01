#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, "..");

const FOREST_DARK = "#14532D";
const FOREST_MID = "#166534";
const LIME = "#22C55E";
const LIME_LIGHT = "#4ADE80";
const MINT = "#ECFDF5";

/**
 * Pure vector SVG for the UAS Agri (qat.world) agricultural brand emblem.
 * Uses only SVG vector primitives (no external fonts required) so librsvg
 * renders crisply at every resolution from 16px favicon to 512px store art.
 *
 * Distinct from trading-ye (#064E3B emerald + #F59E0B gold "YE" badge):
 * - Botanical Forest Green (#14532D) canvas
 * - Lime/Mint sprout & twin-leaf motif (#22C55E / #ECFDF5)
 * - Crisp "QAT" pill badge in vector strokes
 */
function buildQatEmblemSvg(
  size,
  {
    shape = "rounded", // "rounded" | "round" | "square" | "foreground"
    showBadge = true,
    showRing = true,
    compact = false,
  } = {}
) {
  const isFg = shape === "foreground";
  const isRound = shape === "round";
  const isRounded = shape === "rounded";
  const isSquare = shape === "square";

  // Work in a 512x512 virtual viewBox for crisp geometry at every output size
  const S = 512;
  const cx = 256;
  const cy = 256;

  // Clip path for outer shape (foreground is transparent canvas for adaptive icon)
  let clipDef = "";
  let bgMarkup = "";
  let ringMarkup = "";

  if (!isFg) {
    if (isRound) {
      clipDef = `<clipPath id="clip"><circle cx="${cx}" cy="${cy}" r="256"/></clipPath>`;
      bgMarkup = `<circle cx="${cx}" cy="${cy}" r="256" fill="url(#bgGrad)"/>`;
      if (showRing) {
        ringMarkup = `<circle cx="${cx}" cy="${cy}" r="236" fill="none" stroke="${LIME}" stroke-width="${compact ? 26 : 16}" stroke-opacity="0.95"/>`;
      }
    } else if (isRounded) {
      clipDef = `<clipPath id="clip"><rect x="0" y="0" width="512" height="512" rx="108" ry="108"/></clipPath>`;
      bgMarkup = `<rect x="0" y="0" width="512" height="512" rx="108" ry="108" fill="url(#bgGrad)"/>`;
      if (showRing) {
        ringMarkup = `<rect x="20" y="20" width="472" height="472" rx="92" ry="92" fill="none" stroke="${LIME}" stroke-width="${compact ? 26 : 16}" stroke-opacity="0.95"/>`;
      }
    } else if (isSquare) {
      clipDef = `<clipPath id="clip"><rect x="0" y="0" width="512" height="512"/></clipPath>`;
      bgMarkup = `<rect x="0" y="0" width="512" height="512" fill="url(#bgGrad)"/>`;
      if (showRing) {
        ringMarkup = `<rect x="22" y="22" width="468" height="468" rx="72" ry="72" fill="none" stroke="${LIME}" stroke-width="14" stroke-opacity="0.88"/>`;
      }
    }
  } else {
    // Adaptive icon foreground: safe zone is center ~66% (radius ~168 around 256,256)
    bgMarkup = "";
    ringMarkup = `<circle cx="${cx}" cy="${cy}" r="168" fill="${FOREST_MID}" fill-opacity="0.45" stroke="${LIME}" stroke-width="10" stroke-opacity="0.9"/>`;
  }

  // Transform inner emblem into the right scale & vertical offset
  const innerScale = isFg ? 0.62 : compact ? 0.88 : 0.82;
  const innerShiftY = showBadge ? -18 : 6;

  // Botanical sprout + twin leaves + terrace arc
  const sproutMarkup = `
    <g transform="translate(${cx}, ${cy + innerShiftY}) scale(${innerScale}) translate(${-cx}, ${-cy})">
      <!-- Subtle soft halo behind sprout -->
      <circle cx="256" cy="214" r="142" fill="${LIME}" fill-opacity="0.12"/>

      <!-- Left botanical leaf (mint-white outer, lime inner vein) -->
      <path d="M 252 292
               C 162 288, 108 228, 112 142
               C 192 138, 250 184, 252 292 Z"
            fill="${MINT}"/>
      <path d="M 244 282
               C 212 246, 174 206, 138 168"
            fill="none" stroke="${FOREST_DARK}" stroke-width="10" stroke-linecap="round"/>

      <!-- Right botanical leaf (fresh lime green) -->
      <path d="M 260 292
               C 350 288, 404 228, 400 142
               C 320 138, 262 184, 260 292 Z"
            fill="${LIME}"/>
      <path d="M 268 282
               C 300 246, 338 206, 374 168"
            fill="none" stroke="${FOREST_DARK}" stroke-width="10" stroke-linecap="round"/>

      <!-- Top center young sprout leaf -->
      <path d="M 256 218
               C 218 168, 224 98, 256 62
               C 288 98, 294 168, 256 218 Z"
            fill="${LIME_LIGHT}"/>
      <path d="M 256 206 L 256 96"
            fill="none" stroke="${FOREST_DARK}" stroke-width="9" stroke-linecap="round"/>

      <!-- Central stem -->
      <path d="M 256 322 L 256 216"
            fill="none" stroke="${MINT}" stroke-width="14" stroke-linecap="round"/>

      <!-- Agricultural terrace / soil wave arcs -->
      <path d="M 142 330 Q 256 296 370 330"
            fill="none" stroke="${MINT}" stroke-width="14" stroke-linecap="round"/>
      <path d="M 178 358 Q 256 334 334 358"
            fill="none" stroke="${LIME}" stroke-width="10" stroke-linecap="round" stroke-opacity="0.9"/>
    </g>
  `;

  // Crisp "QAT" pill badge drawn purely with SVG vector strokes (no fonts needed)
  const badgeMarkup = showBadge
    ? (() => {
        const bw = isFg ? 186 : 236;
        const bh = isFg ? 64 : 80;
        const bx = cx - bw / 2;
        const by = isFg ? 326 : 362;
        const rx = bh / 2;
        const sw = isFg ? 10.5 : 13;

        // Letter bounds inside pill
        const padX = isFg ? 32 : 40;
        const padY = isFg ? 15 : 18;
        const lh = bh - padY * 2;
        const ty = by + padY;
        const byLetter = ty + lh;
        const gap = isFg ? 14 : 18;
        const lw = (bw - padX * 2 - gap * 2) / 3;

        // Q
        const qx = bx + padX;
        const qcx = qx + lw * 0.5;
        const qcy = ty + lh * 0.46;
        const qr = Math.min(lw, lh) * 0.44;
        const qTail = `M ${(qcx + qr * 0.4).toFixed(1)} ${(qcy + qr * 0.45).toFixed(1)} L ${(qx + lw).toFixed(1)} ${(byLetter + 2).toFixed(1)}`;

        // A
        const ax = qx + lw + gap;
        const amidX = ax + lw / 2;
        const aBarY = ty + lh * 0.66;

        // T
        const tx = ax + lw + gap;
        const tmidX = tx + lw / 2;

        return `
          <g>
            <rect x="${bx}" y="${by}" width="${bw}" height="${bh}" rx="${rx}" fill="${MINT}" stroke="${FOREST_DARK}" stroke-width="${isFg ? 6 : 8}"/>
            <g fill="none" stroke="${FOREST_DARK}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round">
              <circle cx="${qcx.toFixed(1)}" cy="${qcy.toFixed(1)}" r="${qr.toFixed(1)}"/>
              <path d="${qTail}"/>
              <path d="M ${ax.toFixed(1)} ${byLetter.toFixed(1)} L ${amidX.toFixed(1)} ${ty.toFixed(1)} L ${(ax + lw).toFixed(1)} ${byLetter.toFixed(1)} M ${(ax + lw * 0.22).toFixed(1)} ${aBarY.toFixed(1)} L ${(ax + lw * 0.78).toFixed(1)} ${aBarY.toFixed(1)}"/>
              <path d="M ${tx.toFixed(1)} ${ty.toFixed(1)} L ${(tx + lw).toFixed(1)} ${ty.toFixed(1)} M ${tmidX.toFixed(1)} ${ty.toFixed(1)} L ${tmidX.toFixed(1)} ${byLetter.toFixed(1)}"/>
            </g>
          </g>
        `;
      })()
    : "";

  const groupOpen = clipDef ? `<g clip-path="url(#clip)">` : `<g>`;
  const groupClose = `</g>`;

  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${S} ${S}">
  <defs>
    <radialGradient id="bgGrad" cx="50%" cy="38%" r="70%">
      <stop offset="0%" stop-color="#166534"/>
      <stop offset="62%" stop-color="#14532D"/>
      <stop offset="100%" stop-color="#0B3B1E"/>
    </radialGradient>
    ${clipDef}
  </defs>
  ${groupOpen}
    ${bgMarkup}
    ${isFg ? ringMarkup : ""}
    ${sproutMarkup}
    ${badgeMarkup}
    ${isFg ? "" : ringMarkup}
  ${groupClose}
</svg>
`);
}

async function renderPng(size, opts = {}) {
  const svg = buildQatEmblemSvg(size, opts);
  return sharp(svg).resize(size, size).png({ compressionLevel: 9 }).toBuffer();
}

/**
 * Packs multiple PNG frames into a standard Windows multi-resolution .ico file.
 * @param {Array<{ size: number, pngBuffer: Buffer }>} frames
 */
function buildIcoBuffer(frames) {
  const count = frames.length;
  const headerSize = 6 + count * 16;
  const header = Buffer.alloc(headerSize);

  header.writeUInt16LE(0, 0); // reserved
  header.writeUInt16LE(1, 2); // type = 1 (ICO)
  header.writeUInt16LE(count, 4);

  let offset = headerSize;
  for (let i = 0; i < count; i++) {
    const { size, pngBuffer } = frames[i];
    const entryOffset = 6 + i * 16;
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 0); // width (0 = 256)
    header.writeUInt8(size >= 256 ? 0 : size, entryOffset + 1); // height (0 = 256)
    header.writeUInt8(0, entryOffset + 2); // color count
    header.writeUInt8(0, entryOffset + 3); // reserved
    header.writeUInt16LE(1, entryOffset + 4); // planes
    header.writeUInt16LE(32, entryOffset + 6); // bpp
    header.writeUInt32LE(pngBuffer.length, entryOffset + 8); // bytes in res
    header.writeUInt32LE(offset, entryOffset + 12); // image offset
    offset += pngBuffer.length;
  }

  return Buffer.concat([header, ...frames.map((f) => f.pngBuffer)]);
}

function writeFileEnsure(filePath, content, mode = 0o644) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  fs.chmodSync(filePath, mode);
}

async function main() {
  const publicDir = path.join(PROJECT_ROOT, "public");
  const publicIconsDir = path.join(publicDir, "icons");

  // 1. Web & Favicon Assets (public/)
  const svgFull = buildQatEmblemSvg(512, { shape: "rounded", showBadge: true, showRing: true });
  const logo512 = await renderPng(512, { shape: "rounded", showBadge: true, showRing: true });
  const maskable512 = await renderPng(512, { shape: "square", showBadge: true, showRing: true });
  const icon192 = await renderPng(192, { shape: "rounded", showBadge: true, showRing: true });
  const apple180 = await renderPng(180, { shape: "square", showBadge: true, showRing: true });
  const fav32 = await renderPng(32, { shape: "rounded", showBadge: false, showRing: true, compact: true });
  const fav16 = await renderPng(16, { shape: "rounded", showBadge: false, showRing: true, compact: true });
  const fav48 = await renderPng(48, { shape: "rounded", showBadge: false, showRing: true, compact: true });

  const faviconIco = buildIcoBuffer([
    { size: 16, pngBuffer: fav16 },
    { size: 32, pngBuffer: fav32 },
    { size: 48, pngBuffer: fav48 },
  ]);

  writeFileEnsure(path.join(publicDir, "icon.svg"), svgFull);
  writeFileEnsure(path.join(publicIconsDir, "icon.svg"), svgFull);

  writeFileEnsure(path.join(publicDir, "uas-logo.png"), logo512);
  writeFileEnsure(path.join(publicIconsDir, "uas-logo.png"), logo512);
  writeFileEnsure(path.join(publicIconsDir, "icon.png"), logo512);
  writeFileEnsure(path.join(publicIconsDir, "icon-512.png"), logo512);
  writeFileEnsure(path.join(publicIconsDir, "icon-512x512.png"), logo512);
  writeFileEnsure(path.join(publicIconsDir, "icon-maskable-512.png"), maskable512);
  writeFileEnsure(path.join(publicIconsDir, "icon-192.png"), icon192);
  writeFileEnsure(path.join(publicIconsDir, "icon-192x192.png"), icon192);
  writeFileEnsure(path.join(publicDir, "apple-touch-icon.png"), apple180);
  writeFileEnsure(path.join(publicIconsDir, "apple-touch-icon.png"), apple180);
  writeFileEnsure(path.join(publicIconsDir, "apple-touch-icon-180x180.png"), apple180);
  writeFileEnsure(path.join(publicDir, "favicon-32x32.png"), fav32);
  writeFileEnsure(path.join(publicDir, "favicon-16x16.png"), fav16);
  writeFileEnsure(path.join(publicDir, "favicon.ico"), faviconIco);
  console.log(`[icons] Generated web & favicon assets (favicon.ico = ${faviconIco.length} bytes)`);

  // 2. Android Launcher Icons (android/app/src/main/res/)
  const androidResDir = path.join(PROJECT_ROOT, "android", "app", "src", "main", "res");
  const valuesDir = path.join(androidResDir, "values");
  const anyDpiDir = path.join(androidResDir, "mipmap-anydpi-v26");

  writeFileEnsure(
    path.join(valuesDir, "ic_launcher_background.xml"),
    `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <color name="ic_launcher_background">${FOREST_DARK}</color>\n</resources>\n`
  );

  writeFileEnsure(
    path.join(valuesDir, "strings.xml"),
    `<?xml version='1.0' encoding='utf-8'?>\n<resources>\n    <string name="app_name">UAS Agri</string>\n    <string name="title_activity_main">UAS Agri</string>\n    <string name="package_name">com.uas.accounting.qat</string>\n    <string name="custom_url_scheme">com.uas.accounting.qat</string>\n</resources>\n`
  );

  const adaptiveXml = `<?xml version="1.0" encoding="utf-8"?>\n<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">\n    <background android:drawable="@color/ic_launcher_background"/>\n    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>\n</adaptive-icon>\n`;
  writeFileEnsure(path.join(anyDpiDir, "ic_launcher.xml"), adaptiveXml);
  writeFileEnsure(path.join(anyDpiDir, "ic_launcher_round.xml"), adaptiveXml);

  const densities = {
    "mipmap-mdpi": { legacy: 48, fg: 108 },
    "mipmap-hdpi": { legacy: 72, fg: 162 },
    "mipmap-xhdpi": { legacy: 96, fg: 216 },
    "mipmap-xxhdpi": { legacy: 144, fg: 324 },
    "mipmap-xxxhdpi": { legacy: 192, fg: 432 },
  };

  for (const [folder, dim] of Object.entries(densities)) {
    const outDir = path.join(androidResDir, folder);
    const compact = dim.legacy <= 48;
    const sq = await renderPng(dim.legacy, { shape: "rounded", showBadge: !compact, showRing: true, compact });
    const rd = await renderPng(dim.legacy, { shape: "round", showBadge: !compact, showRing: true, compact });
    const fg = await renderPng(dim.fg, { shape: "foreground", showBadge: true, showRing: true });

    writeFileEnsure(path.join(outDir, "ic_launcher.png"), sq);
    writeFileEnsure(path.join(outDir, "ic_launcher_round.png"), rd);
    writeFileEnsure(path.join(outDir, "ic_launcher_foreground.png"), fg);
    console.log(`[icons] Generated Android ${folder} (${dim.legacy}px / fg ${dim.fg}px)`);
  }

  // 3. Windows Tauri Desktop & Installer Icons (src-tauri/icons/)
  const tauriIconsDir = path.join(PROJECT_ROOT, "src-tauri", "icons");
  const icon32 = await renderPng(32, { shape: "rounded", showBadge: false, showRing: true, compact: true });
  const icon128 = await renderPng(128, { shape: "rounded", showBadge: true, showRing: true });
  const icon256 = await renderPng(256, { shape: "rounded", showBadge: true, showRing: true });
  const icon512 = await renderPng(512, { shape: "rounded", showBadge: true, showRing: true });

  writeFileEnsure(path.join(tauriIconsDir, "32x32.png"), icon32);
  writeFileEnsure(path.join(tauriIconsDir, "128x128.png"), icon128);
  writeFileEnsure(path.join(tauriIconsDir, "128x128@2x.png"), icon256);
  writeFileEnsure(path.join(tauriIconsDir, "icon.png"), icon512);

  const icoFrames = [];
  for (const size of [16, 24, 32, 48, 64, 256]) {
    const compact = size <= 32;
    const pngBuffer = await renderPng(size, { shape: "rounded", showBadge: size >= 48, showRing: true, compact });
    icoFrames.push({ size, pngBuffer });
  }
  const icoBuffer = buildIcoBuffer(icoFrames);
  writeFileEnsure(path.join(tauriIconsDir, "icon.ico"), icoBuffer);
  writeFileEnsure(path.join(publicDir, "uas-app.ico"), icoBuffer);
  console.log(`[icons] Generated Tauri icons (32x32, 128x128, 128x128@2x, 512x512, icon.ico = ${icoBuffer.length} bytes)`);

  // 4. Sync web & favicon assets to .next/standalone/public/ if present
  const standalonePublic = path.join(PROJECT_ROOT, ".next", "standalone", "public");
  if (fs.existsSync(standalonePublic)) {
    const filesToSync = [
      "icon.svg",
      "uas-logo.png",
      "apple-touch-icon.png",
      "favicon-32x32.png",
      "favicon-16x16.png",
      "favicon.ico",
      "uas-app.ico",
      "icons/icon.svg",
      "icons/uas-logo.png",
      "icons/icon.png",
      "icons/icon-512.png",
      "icons/icon-512x512.png",
      "icons/icon-maskable-512.png",
      "icons/icon-192.png",
      "icons/icon-192x192.png",
      "icons/apple-touch-icon.png",
      "icons/apple-touch-icon-180x180.png",
    ];
    for (const rel of filesToSync) {
      const src = path.join(publicDir, rel);
      const dest = path.join(standalonePublic, rel);
      if (fs.existsSync(src)) {
        writeFileEnsure(dest, fs.readFileSync(src), 0o644);
      }
    }
    console.log(`[icons] Synced web & favicon assets to ${standalonePublic}`);
  }
}

main().catch((err) => {
  console.error("[icons] Failed:", err);
  process.exit(1);
});
