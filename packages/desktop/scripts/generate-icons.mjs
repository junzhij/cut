#!/usr/bin/env node
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const __dirname = dirname(fileURLToPath(import.meta.url));
const BUILD_DIR = resolve(__dirname, "..", "build");
const PNG_SIGNATURE = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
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

function makePngChunk(type, data) {
  const typeBuf = Buffer.from(type, "ascii");
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function encodeRgbaPng(width, height, rgba) {
  const stride = width * 4;
  const raw = Buffer.alloc(height * (1 + stride));
  for (let y = 0; y < height; y++) {
    const rowStart = y * (1 + stride);
    raw[rowStart] = 0; // filter: None
    rgba.copy(raw, rowStart + 1, y * stride, (y + 1) * stride);
  }

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0; // compression
  ihdr[11] = 0; // filter
  ihdr[12] = 0; // interlace

  const idat = deflateSync(raw, { level: 9 });
  return Buffer.concat([
    PNG_SIGNATURE,
    makePngChunk("IHDR", ihdr),
    makePngChunk("IDAT", idat),
    makePngChunk("IEND", Buffer.alloc(0)),
  ]);
}

function inRoundedRect(x, y, rx, ry, rw, rh, radius) {
  if (x < rx || x > rx + rw || y < ry || y > ry + rh) return false;
  const cx = Math.max(rx + radius, Math.min(x, rx + rw - radius));
  const cy = Math.max(ry + radius, Math.min(y, ry + rh - radius));
  const dx = x - cx;
  const dy = y - cy;
  return dx * dx + dy * dy <= radius * radius;
}

function pointInPolygon(x, y, pts) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const xi = pts[i][0];
    const yi = pts[i][1];
    const xj = pts[j][0];
    const yj = pts[j][1];
    const intersect =
      yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

// Normalized coordinates in [0, 1024]
const LEFT_GATE_POLY = [
  [320, 326],
  [510, 326],
  [424, 512],
  [510, 698],
  [320, 698],
];

const RIGHT_WEDGE_POLY = [
  [556, 326],
  [758, 512],
  [556, 698],
  [484, 512],
];

function sampleCutIcon(nx, ny) {
  // Outside outer squircle (64..960, radius 200) -> transparent
  if (!inRoundedRect(nx, ny, 64, 64, 896, 896, 200)) {
    return [0, 0, 0, 0];
  }

  const tBg = Math.max(0, Math.min(1, (ny - 64) / 896));
  let r = Math.round(34 + (18 - 34) * tBg);
  let g = Math.round(32 + (17 - 32) * tBg);
  let b = Math.round(30 + (16 - 30) * tBg);
  const a = 255;

  // Outer subtle border (inset 10px)
  if (!inRoundedRect(nx, ny, 74, 74, 876, 876, 190)) {
    return [51, 48, 44, 255];
  }

  // Inner film-frame border (196, 232, 632, 560, r=52)
  if (inRoundedRect(nx, ny, 196, 232, 632, 560, 52)) {
    if (!inRoundedRect(nx, ny, 212, 248, 600, 528, 38)) {
      r = 54;
      g = 51;
      b = 46;
    } else {
      r = 24;
      g = 23;
      b = 21;
    }
  }

  // Left warm-paper C-frame block (rounded left corners + polygon right cut)
  const inLeftRoundedCap =
    inRoundedRect(nx, ny, 274, 326, 92, 372, 46) && nx <= 330;
  const inLeftGate = inLeftRoundedCap || pointInPolygon(nx, ny, LEFT_GATE_POLY);
  if (inLeftGate) {
    r = 243;
    g = 241;
    b = 236;
  }

  // Right emerald splice/play wedge
  if (pointInPolygon(nx, ny, RIGHT_WEDGE_POLY)) {
    const tAcc = Math.max(0, Math.min(1, ((nx - 490) + (ny - 310)) / 640));
    r = Math.round(92 + (31 - 92) * tAcc);
    g = Math.round(242 + (201 - 242) * tAcc);
    b = Math.round(191 + (146 - 191) * tAcc);
  }

  // Center timeline cut hairline
  if (inRoundedRect(nx, ny, 466, 272, 14, 480, 7)) {
    r = 18;
    g = 17;
    b = 16;
    if (inRoundedRect(nx, ny, 470, 284, 6, 456, 3)) {
      r = 78;
      g = 76;
      b = 72;
    }
  }

  return [r, g, b, a];
}

function renderIconPng(size) {
  const rgba = Buffer.alloc(size * size * 4);
  const subOffsets = [0.25, 0.75];
  const scale = 1024 / size;

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      let sr = 0;
      let sg = 0;
      let sb = 0;
      let sa = 0;
      for (const oy of subOffsets) {
        for (const ox of subOffsets) {
          const [r, g, b, a] = sampleCutIcon((x + ox) * scale, (y + oy) * scale);
          sr += r * a;
          sg += g * a;
          sb += b * a;
          sa += a;
        }
      }
      const idx = (y * size + x) * 4;
      if (sa === 0) {
        rgba[idx] = 0;
        rgba[idx + 1] = 0;
        rgba[idx + 2] = 0;
        rgba[idx + 3] = 0;
      } else {
        rgba[idx] = Math.round(sr / sa);
        rgba[idx + 1] = Math.round(sg / sa);
        rgba[idx + 2] = Math.round(sb / sa);
        rgba[idx + 3] = Math.round(sa / 4);
      }
    }
  }

  return encodeRgbaPng(size, size, rgba);
}

function buildIcns(entries) {
  const chunks = entries.map(({ type, png }) => {
    const typeBuf = Buffer.from(type, "ascii");
    if (typeBuf.length !== 4) {
      throw new Error(`Invalid ICNS chunk type: ${type}`);
    }
    const header = Buffer.alloc(8);
    typeBuf.copy(header, 0);
    header.writeUInt32BE(8 + png.length, 4);
    return Buffer.concat([header, png]);
  });

  const body = Buffer.concat(chunks);
  const rootHeader = Buffer.alloc(8);
  rootHeader.write("icns", 0, 4, "ascii");
  rootHeader.writeUInt32BE(8 + body.length, 4);
  return Buffer.concat([rootHeader, body]);
}

function verifyGeneratedAssets(pngPath, icnsPath) {
  const pngBuf = readFileSync(pngPath);
  if (!pngBuf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    throw new Error(`Invalid PNG signature in ${pngPath}`);
  }
  const width = pngBuf.readUInt32BE(16);
  const height = pngBuf.readUInt32BE(20);
  const bitDepth = pngBuf[24];
  const colorType = pngBuf[25];
  if (width < 512 || height < 512 || bitDepth !== 8 || colorType !== 6) {
    throw new Error(
      `Unexpected PNG metadata (${width}x${height}, depth=${bitDepth}, colorType=${colorType})`,
    );
  }

  const icnsBuf = readFileSync(icnsPath);
  const magic = icnsBuf.subarray(0, 4).toString("ascii");
  const declaredLen = icnsBuf.readUInt32BE(4);
  if (magic !== "icns" || declaredLen !== icnsBuf.length) {
    throw new Error(`Invalid ICNS header: magic=${magic}, len=${declaredLen}/${icnsBuf.length}`);
  }

  const foundTypes = [];
  let offset = 8;
  while (offset < icnsBuf.length) {
    const chunkType = icnsBuf.subarray(offset, offset + 4).toString("ascii");
    const chunkLen = icnsBuf.readUInt32BE(offset + 4);
    if (chunkLen < 16 || offset + chunkLen > icnsBuf.length) {
      throw new Error(`Corrupt ICNS chunk ${chunkType} length=${chunkLen}`);
    }
    const payload = icnsBuf.subarray(offset + 8, offset + chunkLen);
    if (!payload.subarray(0, 8).equals(PNG_SIGNATURE)) {
      throw new Error(`ICNS chunk ${chunkType} is not a PNG payload`);
    }
    foundTypes.push(chunkType);
    offset += chunkLen;
  }

  for (const required of ["ic07", "ic08", "ic09", "ic10"]) {
    if (!foundTypes.includes(required)) {
      throw new Error(`Missing required ICNS chunk ${required}; found: ${foundTypes.join(",")}`);
    }
  }

  return { width, height, foundTypes, pngBytes: pngBuf.length, icnsBytes: icnsBuf.length };
}

function main() {
  mkdirSync(BUILD_DIR, { recursive: true });
  const png128 = renderIconPng(128);
  const png256 = renderIconPng(256);
  const png512 = renderIconPng(512);
  const png1024 = renderIconPng(1024);

  const pngPath = join(BUILD_DIR, "icon.png");
  const icnsPath = join(BUILD_DIR, "icon.icns");

  writeFileSync(pngPath, png1024);
  writeFileSync(
    icnsPath,
    buildIcns([
      { type: "ic07", png: png128 },
      { type: "ic08", png: png256 },
      { type: "ic09", png: png512 },
      { type: "ic10", png: png1024 },
    ]),
  );

  const summary = verifyGeneratedAssets(pngPath, icnsPath);
  console.log(
    `[generate-icons] Wrote icon.png (${summary.width}x${summary.height}, ${summary.pngBytes} bytes) and icon.icns (${summary.foundTypes.join(",")}, ${summary.icnsBytes} bytes)`,
  );
}

main();
