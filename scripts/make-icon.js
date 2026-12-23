const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');

// Generates assets/orbit.png and assets/orbit.ico: a ringed planet on a transparent background.
// Every ICO size is drawn from the geometry instead of being scaled down, so the thin ring stays crisp at 16px.

// Geometry in a 256-unit square, centred on 128,128.
const LOGO = {
  planet: { r: 81, from: '#9b9ca4', to: '#85541f' },
  ring: { rx: 113.5, ry: 37, width: 25, from: '#9dc9ff', to: '#6683a6' },
  gap: 5, // clear space between the planet and the front half of the ring
  tilt: 28, // degrees, right side up
  rearShade: 0.8, // the half of the ring behind the planet is darker
};
const ICO_SIZES = [16, 20, 24, 32, 40, 48, 64, 128, 256];

const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const mix = (a, b, t) => a.map((v, i) => v + (b[i] - v) * Math.min(1, Math.max(0, t)));

const planetFrom = hexToRgb(LOGO.planet.from);
const planetTo = hexToRgb(LOGO.planet.to);
const ringFrom = hexToRgb(LOGO.ring.from);
const ringTo = hexToRgb(LOGO.ring.to);
const cos = Math.cos((LOGO.tilt * Math.PI) / 180);
const sin = Math.sin((LOGO.tilt * Math.PI) / 180);

// One quarter of the ring's centre line as a polyline; the other three are mirror images.
const QUARTER = Array.from({ length: 97 }, (_, i) => {
  const t = (i / 96) * (Math.PI / 2);
  return [LOGO.ring.rx * Math.cos(t), LOGO.ring.ry * Math.sin(t)];
});

function distanceToRing(x, y) {
  const px = Math.abs(x);
  const py = Math.abs(y);
  let best = Infinity;
  for (let i = 1; i < QUARTER.length; i++) {
    const [ax, ay] = QUARTER[i - 1];
    const dx = QUARTER[i][0] - ax;
    const dy = QUARTER[i][1] - ay;
    const t = Math.min(1, Math.max(0, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
    best = Math.min(best, Math.hypot(px - ax - t * dx, py - ay - t * dy));
  }
  return best;
}

// Color of one point (relative to the centre), or null where the icon is transparent.
function sample(x, y) {
  const { planet, ring, gap, rearShade } = LOGO;
  const lx = x * cos - y * sin;
  const ly = x * sin + y * cos;
  const half = ring.width / 2;
  const d = distanceToRing(lx, ly);
  const ringColor = () => mix(ringFrom, ringTo, (lx + ring.rx) / (2 * ring.rx));

  const roundEnd = Math.hypot(Math.abs(lx) - ring.rx, ly) <= half;
  if ((ly >= 0 && d <= half) || roundEnd) return ringColor();
  const inGap = ly >= 0 && d <= half + gap;
  if (!inGap && Math.hypot(x, y) <= planet.r) {
    return mix(planetFrom, planetTo, (x + y) / (2 * Math.SQRT2 * planet.r) + 0.5);
  }
  if (ly < 0 && d <= half) return ringColor().map((v) => v * rearShade);
  return null;
}

// Averages a grid of samples per pixel, which gives smooth edges at every size.
function drawIcon(size) {
  const grid = size >= 128 ? 4 : 8;
  const scale = 256 / size;
  const pixels = Buffer.alloc(size * size * 4);
  for (let py = 0; py < size; py++) {
    for (let px = 0; px < size; px++) {
      const sum = [0, 0, 0];
      let hits = 0;
      for (let s = 0; s < grid * grid; s++) {
        const x = (px + ((s % grid) + 0.5) / grid) * scale - 128;
        const y = (py + (Math.floor(s / grid) + 0.5) / grid) * scale - 128;
        const color = sample(x, y);
        if (!color) continue;
        hits++;
        for (let c = 0; c < 3; c++) sum[c] += color[c];
      }
      if (hits === 0) continue;
      const idx = (py * size + px) * 4;
      for (let c = 0; c < 3; c++) pixels[idx + c] = Math.round(sum[c] / hits);
      pixels[idx + 3] = Math.round((hits / (grid * grid)) * 255);
    }
  }
  return pixels;
}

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

function encodePng(size, pixels) {
  const stride = size * 4;
  const rawRows = Buffer.alloc(size * (stride + 1)); // each row starts with filter byte 0
  for (let y = 0; y < size; y++) {
    pixels.copy(rawRows, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', zlib.deflateSync(rawRows, { level: 9 })),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

// Wraps the PNGs in a standard Windows ICO container
function encodeIco(images) {
  const header = Buffer.alloc(6 + images.length * 16);
  header.writeUInt16LE(1, 2); // type = ICO
  header.writeUInt16LE(images.length, 4);
  let offset = header.length;
  images.forEach(({ size, png }, i) => {
    const at = 6 + i * 16;
    header[at] = size % 256; // 0 = 256px
    header[at + 1] = size % 256;
    header.writeUInt16LE(1, at + 4); // planes
    header.writeUInt16LE(32, at + 6); // bpp
    header.writeUInt32LE(png.length, at + 8);
    header.writeUInt32LE(offset, at + 12);
    offset += png.length;
  });
  return Buffer.concat([header, ...images.map((image) => image.png)]);
}

const images = ICO_SIZES.map((size) => ({ size, png: encodePng(size, drawIcon(size)) }));
const assetsDir = path.resolve(__dirname, '../assets');
fs.mkdirSync(assetsDir, { recursive: true });
fs.writeFileSync(path.join(assetsDir, 'orbit.png'), images[images.length - 1].png);
fs.writeFileSync(path.join(assetsDir, 'orbit.ico'), encodeIco(images));
console.log('Generated assets/orbit.png and assets/orbit.ico');
