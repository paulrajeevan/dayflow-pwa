import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

// Minimal pure-Node PNG generator (RGBA) for crisp rounded-square DayFlow Hub icons.
function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i];
    for (let k = 0; k < 8; k++) {
      c = (c >>> 1) ^ (c & 1 ? 0xedb88320 : 0);
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makeChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  const combined = Buffer.concat([typeBuf, data]);
  crcBuf.writeUInt32BE(crc32(combined), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePng(width, height, rgba) {
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + width * 4);
    raw[rowStart] = 0; // filter none
    rgba.copy(raw, rowStart + 1, y * width * 4, (y + 1) * width * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([
    signature,
    makeChunk('IHDR', ihdr),
    makeChunk('IDAT', zlib.deflateSync(raw, { level: 9 })),
    makeChunk('IEND', Buffer.alloc(0)),
  ]);
}

function roundedRectDist(x, y, cx, cy, hw, hh, r) {
  const qx = Math.abs(x - cx) - hw + r;
  const qy = Math.abs(y - cy) - hh + r;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - r;
}

function blend(dst, r, g, b, a) {
  const idx = dst;
  const srcA = Math.max(0, Math.min(1, a));
  const dstA = rgbaRef[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  rgbaRef[idx] = Math.round((r * srcA + rgbaRef[idx] * dstA * (1 - srcA)) / outA);
  rgbaRef[idx + 1] = Math.round((g * srcA + rgbaRef[idx + 1] * dstA * (1 - srcA)) / outA);
  rgbaRef[idx + 2] = Math.round((b * srcA + rgbaRef[idx + 2] * dstA * (1 - srcA)) / outA);
  rgbaRef[idx + 3] = Math.round(outA * 255);
}

let rgbaRef;

function drawIcon(size, maskable = false) {
  const rgba = Buffer.alloc(size * size * 4);
  rgbaRef = rgba;
  const pad = maskable ? 0 : size * 0.04;
  const radius = maskable ? 0 : size * 0.22;
  const scale = maskable ? 0.72 : 1.0;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const dBg = maskable
        ? -1
        : roundedRectDist(x + 0.5, y + 0.5, size / 2, size / 2, size / 2 - pad, size / 2 - pad, radius);
      const bgAlpha = Math.max(0, Math.min(1, 0.5 - dBg));
      if (bgAlpha <= 0) continue;

      // Gradient indigo (#4f46e5) -> sky (#0ea5e9)
      const t = Math.max(0, Math.min(1, (x + y) / (size * 2)));
      const gr = 79 + (14 - 79) * t;
      const gg = 70 + (165 - 70) * t;
      const gb = 229 + (233 - 229) * t;
      blend(idx, gr, gg, gb, bgAlpha);

      // Normalized coordinate space [-1, 1] scaled for maskable safe area
      const nx = ((x + 0.5) / size - 0.5) * 2 / scale;
      const ny = ((y + 0.5) / size - 0.5) * 2 / scale;

      // Outer subtle ring
      const distC = Math.hypot(nx, ny);
      const ringDist = Math.abs(distC - 0.58) - 0.05;
      const ringA = Math.max(0, Math.min(1, 0.5 - ringDist * size * 0.25)) * 0.24;
      if (ringA > 0) blend(idx, 255, 255, 255, ringA);

      // Stylized "D" letterform
      // Vertical stem
      const stemD = roundedRectDist(nx, ny, -0.18, 0, 0.1, 0.36, 0.04);
      // Outer bowl (right half circle)
      const outerD = nx >= -0.22 ? Math.hypot(nx + 0.1, ny) - 0.36 : 1;
      // Inner cutout
      const innerD = Math.hypot(nx + 0.09, ny) - 0.19;
      const dBowl = Math.max(outerD, -innerD);
      const letterD = Math.min(stemD, dBowl);
      const letterA = Math.max(0, Math.min(1, 0.5 - letterD * size * 0.35));
      if (letterA > 0) blend(idx, 255, 255, 255, letterA);

      // Accent emerald pulse dot at top right
      const dotD = Math.hypot(nx - 0.38, ny + 0.38) - 0.095;
      const dotA = Math.max(0, Math.min(1, 0.5 - dotD * size * 0.35));
      if (dotA > 0) blend(idx, 52, 211, 153, dotA);
    }
  }
  return encodePng(size, size, rgba);
}

const outDir = path.resolve(import.meta.dirname, '..', 'client', 'public', 'icons');
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, 'icon-192.png'), drawIcon(192, false));
fs.writeFileSync(path.join(outDir, 'icon-512.png'), drawIcon(512, false));
fs.writeFileSync(path.join(outDir, 'maskable-512.png'), drawIcon(512, true));
fs.writeFileSync(path.join(outDir, 'apple-touch-icon.png'), drawIcon(180, true));
console.log('Generated PWA icons in', outDir);
