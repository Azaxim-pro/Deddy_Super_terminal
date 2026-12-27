#!/usr/bin/env node
/**
 * Generate PWA icons (PNG) from the Pro Market Terminal design, with zero
 * dependencies. Runs automatically before `vite build` via the `prebuild`
 * script, so deploys never need committed binary files.
 *
 * Output (written into public/):
 *   - pwa-192x192.png          (any)
 *   - pwa-512x512.png          (any)
 *   - pwa-maskable-512x512.png (maskable, full-bleed, 80% safe zone)
 *   - apple-touch-icon.png     (180x180, full-bleed)
 *
 * Pure Node.js: PNG encoding via node:zlib + CRC32, rasterizing via
 * supersampled signed-distance shapes matching public/icon.svg.
 */
import zlib from 'node:zlib';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SS = 4; // supersampling factor per axis (4x4 = 16 samples / pixel)

// ---------- palette (matches icon.svg) ----------
const DARK = [11, 11, 13]; // #0B0B0D
const PANEL = [18, 18, 21]; // #121215
const AMBER = [234, 179, 84]; // #EAB354
const LIGHT = [245, 201, 112]; // #F5C970
const DEEP = [217, 155, 56]; // #D99B38
const GLOW_ALPHA = 0.22;

// ---------- glyph geometry in 512x512 space ----------
const TILE = { x0: 0, y0: 0, x1: 512, y1: 512, radius: 112 };
const PANEL_RECT = { x0: 64, y0: 64, x1: 448, y1: 448, radius: 88 };
const PANEL_STROKE = 20; // total stroke width
const LINE = [
  [144, 328],
  [216, 240],
  [272, 296],
  [368, 176],
];
const LINE_WIDTH = 34;
const DOT = { x: 368, y: 176, r: 28 };
const GLOW = { x: (72 / 100) * 512, y: (34 / 100) * 512, r: (52 / 100) * 512 };

// ---------- PNG encoding ----------
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePNG(width, height, rgba) {
  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // color type RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter type: none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    signature,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- geometry helpers ----------
function sdRoundRect(px, py, rect) {
  const cx = (rect.x0 + rect.x1) / 2;
  const cy = (rect.y0 + rect.y1) / 2;
  const hx = (rect.x1 - rect.x0) / 2 - rect.radius;
  const hy = (rect.y1 - rect.y0) / 2 - rect.radius;
  const qx = Math.abs(px - cx) - hx;
  const qy = Math.abs(py - cy) - hy;
  const ox = Math.max(qx, 0);
  const oy = Math.max(qy, 0);
  return Math.hypot(ox, oy) + Math.min(Math.max(qx, qy), 0) - rect.radius;
}

function distToSegment(px, py, ax, ay, bx, by) {
  const abx = bx - ax;
  const aby = by - ay;
  const apx = px - ax;
  const apy = py - ay;
  const len2 = abx * abx + aby * aby;
  let t = len2 === 0 ? 0 : (apx * abx + apy * aby) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (ax + abx * t), py - (ay + aby * t));
}

function lerpColor(a, b, t) {
  return [
    Math.round(a[0] + (b[0] - a[0]) * t),
    Math.round(a[1] + (b[1] - a[1]) * t),
    Math.round(a[2] + (b[2] - a[2]) * t),
  ];
}

const LINE_START = LINE[0];
const LINE_END = LINE[LINE.length - 1];
const LINE_LEN2 =
  (LINE_END[0] - LINE_START[0]) ** 2 + (LINE_END[1] - LINE_START[1]) ** 2;

function lineGradientColor(px, py) {
  const dx = LINE_END[0] - LINE_START[0];
  const dy = LINE_END[1] - LINE_START[1];
  let t = ((px - LINE_START[0]) * dx + (py - LINE_START[1]) * dy) / LINE_LEN2;
  t = Math.max(0, Math.min(1, t));
  return lerpColor(LIGHT, DEEP, t);
}

function composite(dst, src, alpha) {
  if (alpha <= 0) return dst;
  dst[0] = dst[0] * (1 - alpha) + src[0] * alpha;
  dst[1] = dst[1] * (1 - alpha) + src[1] * alpha;
  dst[2] = dst[2] * (1 - alpha) + src[2] * alpha;
  dst[3] = dst[3] + alpha * (1 - dst[3]);
  return dst;
}

// Evaluate the full scene at one point in 512-space.
// variant: 'app' (rounded tile, transparent corners) | 'maskable' | 'apple'
function sampleScene(x, y, variant) {
  const out = [0, 0, 0, 0]; // RGBA accumulators, alpha 0..1

  // 1. Background tile
  let inside;
  if (variant === 'app') {
    inside = sdRoundRect(x, y, TILE) <= 0;
  } else {
    inside = x >= 0 && x <= 512 && y >= 0 && y <= 512;
  }
  if (!inside) return out;
  out[0] = DARK[0];
  out[1] = DARK[1];
  out[2] = DARK[2];
  out[3] = 1;

  // 2. Amber glow (radial fade, like the pmGlow gradient)
  const gd = Math.hypot(x - GLOW.x, y - GLOW.y) / GLOW.r;
  if (gd < 1) {
    composite(out, AMBER, GLOW_ALPHA * (1 - gd));
  }

  // 3. Glyph (scaled into the 80% safe zone for maskable)
  let gx = x;
  let gy = y;
  if (variant === 'maskable') {
    gx = (x - 51.2) / 0.8;
    gy = (y - 51.2) / 0.8;
  }

  // 3a. Inner panel fill, then stroke on top (matches SVG paint order)
  const panelDist = sdRoundRect(gx, gy, PANEL_RECT);
  if (panelDist <= 0) {
    composite(out, PANEL, 1);
  }
  if (panelDist <= PANEL_STROKE / 2) {
    composite(out, AMBER, 1);
  }

  // 3b. Chart polyline (gradient light->deep along the path)
  for (let i = 0; i < LINE.length - 1; i++) {
    const [ax, ay] = LINE[i];
    const [bx, by] = LINE[i + 1];
    if (distToSegment(gx, gy, ax, ay, bx, by) <= LINE_WIDTH / 2) {
      composite(out, lineGradientColor(gx, gy), 1);
      break;
    }
  }

  // 3c. End dot
  if (Math.hypot(gx - DOT.x, gy - DOT.y) <= DOT.r) {
    composite(out, LIGHT, 1);
  }

  return out;
}

function renderIcon(size, variant) {
  const rgba = Buffer.alloc(size * size * 4);
  const scale = 512 / size; // final pixel -> 512-space conversion
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      for (let sy = 0; sy < SS; sy++) {
        for (let sx = 0; sx < SS; sx++) {
          const wx = (px + (sx + 0.5) / SS) * scale;
          const wy = (py + (sy + 0.5) / SS) * scale;
          const c = sampleScene(wx, wy, variant);
          r += c[0];
          g += c[1];
          b += c[2];
          a += c[3];
        }
      }
      const n = SS * SS;
      const idx = (py * size + px) * 4;
      rgba[idx] = Math.round(r / n);
      rgba[idx + 1] = Math.round(g / n);
      rgba[idx + 2] = Math.round(b / n);
      rgba[idx + 3] = Math.round((a / n) * 255);
    }
  }
  return encodePNG(size, size, rgba);
}

// ---------- main ----------
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(__dirname, '..', 'public');
fs.mkdirSync(outDir, { recursive: true });

const targets = [
  { file: 'pwa-512x512.png', size: 512, variant: 'app' },
  { file: 'pwa-192x192.png', size: 192, variant: 'app' },
  { file: 'pwa-maskable-512x512.png', size: 512, variant: 'maskable' },
  { file: 'apple-touch-icon.png', size: 180, variant: 'apple' },
];

for (const t of targets) {
  const png = renderIcon(t.size, t.variant);
  const out = path.join(outDir, t.file);
  fs.writeFileSync(out, png);
  console.log(`generated ${t.file} (${t.size}x${t.size}, ${t.variant}, ${png.length} bytes)`);
}
console.log('PWA icon generation complete.');
