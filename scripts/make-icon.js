const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Generate a clean, anti-aliased 256x256 PNG + ICO for Orbit Browser (minimalist Ritim aesthetic)
const SIZE = 256;
const pixels = Buffer.alloc(SIZE * SIZE * 4);

function blendPixel(x, y, r, g, b, a) {
  if (x < 0 || x >= SIZE || y < 0 || y >= SIZE || a <= 0) return;
  const idx = (y * SIZE + x) * 4;
  const srcA = Math.min(1, a);
  const dstA = pixels[idx + 3] / 255;
  const outA = srcA + dstA * (1 - srcA);
  if (outA <= 0) return;
  pixels[idx] = Math.round((r * srcA + pixels[idx] * dstA * (1 - srcA)) / outA);
  pixels[idx + 1] = Math.round((g * srcA + pixels[idx + 1] * dstA * (1 - srcA)) / outA);
  pixels[idx + 2] = Math.round((b * srcA + pixels[idx + 2] * dstA * (1 - srcA)) / outA);
  pixels[idx + 3] = Math.round(outA * 255);
}

// Signed distance to rounded rectangle
function sdRoundRect(px, py, bx, by, r) {
  const qx = Math.abs(px) - bx + r;
  const qy = Math.abs(py) - by + r;
  return (
    Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) +
    Math.min(Math.max(qx, qy), 0) -
    r
  );
}

const cx = SIZE / 2;
const cy = SIZE / 2;

for (let y = 0; y < SIZE; y++) {
  for (let x = 0; x < SIZE; x++) {
    const dx = x + 0.5 - cx;
    const dy = y + 0.5 - cy;

    // Matte dark squircle card (#151816 -> subtle top sheen)
    const dBox = sdRoundRect(dx, dy, 108, 108, 52);
    if (dBox < 1.5) {
      const aa = Math.max(0, Math.min(1, 0.5 - dBox));
      const t = (y / SIZE) * 10;
      blendPixel(x, y, 22 - t * 0.4, 25 - t * 0.3, 23 - t * 0.4, aa);

      // Hairline border (#3a433d)
      if (dBox > -3.5) {
        const borderAA = Math.max(0, Math.min(1, 1 - Math.abs(dBox + 1.5) / 1.5)) * aa;
        blendPixel(x, y, 76, 88, 80, borderAA * 0.9);
      }
    }

    // Crisp minimalist outer orbit ring (#f1f3f0)
    const r = Math.hypot(dx, dy);
    const dRing = Math.abs(r - 58) - 8.5;
    if (dRing < 1.5) {
      const aa = Math.max(0, Math.min(1, 0.5 - dRing));
      blendPixel(x, y, 238, 242, 238, aa);
    }

    // Inner calm core dot (#a4c5ac — Ritim forest sage accent)
    const dCore = r - 18;
    if (dCore < 1.5) {
      const aa = Math.max(0, Math.min(1, 0.5 - dCore));
      blendPixel(x, y, 164, 197, 172, aa);
    }

    // Small orbiting satellite dot at top-right of the ring
    const sx = dx - 41;
    const sy = dy + 41;
    const dSatBg = Math.hypot(sx, sy) - 21;
    if (dSatBg < 1.5) {
      const aa = Math.max(0, Math.min(1, 0.5 - dSatBg));
      blendPixel(x, y, 20, 23, 21, aa);
    }
    const dSat = Math.hypot(sx, sy) - 13.5;
    if (dSat < 1.5) {
      const aa = Math.max(0, Math.min(1, 0.5 - dSat));
      blendPixel(x, y, 164, 197, 172, aa);
    }
  }
}

// Encode PNG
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

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

const rawRows = Buffer.alloc(SIZE * (SIZE * 4 + 1));
for (let y = 0; y < SIZE; y++) {
  rawRows[y * (SIZE * 4 + 1)] = 0;
  pixels.copy(rawRows, y * (SIZE * 4 + 1) + 1, y * SIZE * 4, (y + 1) * SIZE * 4);
}

const ihdr = Buffer.alloc(13);
ihdr.writeUInt32BE(SIZE, 0);
ihdr.writeUInt32BE(SIZE, 4);
ihdr[8] = 8; // bit depth
ihdr[9] = 6; // RGBA
ihdr[10] = 0;
ihdr[11] = 0;
ihdr[12] = 0;

const png = Buffer.concat([
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
  pngChunk('IHDR', ihdr),
  pngChunk('IDAT', zlib.deflateSync(rawRows, { level: 9 })),
  pngChunk('IEND', Buffer.alloc(0)),
]);

// Wrap PNG inside a standard Windows ICO container (256x256 PNG entry)
const icoHeader = Buffer.alloc(6 + 16);
icoHeader.writeUInt16LE(0, 0); // reserved
icoHeader.writeUInt16LE(1, 2); // type = ICO
icoHeader.writeUInt16LE(1, 4); // count = 1
icoHeader[6] = 0; // 0 = 256px width
icoHeader[7] = 0; // 0 = 256px height
icoHeader[8] = 0; // colors
icoHeader[9] = 0; // reserved
icoHeader.writeUInt16LE(1, 10); // planes
icoHeader.writeUInt16LE(32, 12); // bpp
icoHeader.writeUInt32LE(png.length, 14); // image size
icoHeader.writeUInt32LE(22, 18); // offset

const ico = Buffer.concat([icoHeader, png]);

const assetsDir = path.resolve(__dirname, '../assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'orbit.png'), png);
fs.writeFileSync(path.join(assetsDir, 'orbit.ico'), ico);
console.log('Generated assets/orbit.png and assets/orbit.ico');
