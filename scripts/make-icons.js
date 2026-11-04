// Draws the app icons (green tile with a white shopping cart) as PNGs.
// Run once: node scripts/make-icons.js
const fs   = require('fs');
const path = require('path');
const zlib = require('zlib');

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}

function draw(size) {
  const px = Buffer.alloc(size * (size * 4 + 1));
  const u = size / 100;                       // design on a 100×100 grid
  const inSeg = (x, y, x1, y1, x2, y2, w) => {  // distance to a line segment
    const dx = x2 - x1, dy = y2 - y1;
    const t = Math.max(0, Math.min(1, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)));
    return Math.hypot(x - (x1 + t * dx), y - (y1 + t * dy)) <= w;
  };
  for (let y = 0; y < size; y++) {
    px[y * (size * 4 + 1)] = 0;               // filter: none
    for (let x = 0; x < size; x++) {
      const gx = x / u, gy = y / u;
      // Rounded green tile (full-bleed so it also works as a maskable icon)
      let r = 16, g = 185, b = 129;
      // Cart: handle, basket (trapezoid outline + bars), wheels
      const white =
        inSeg(gx, gy, 18, 26, 28, 26, 3.2) ||
        inSeg(gx, gy, 28, 26, 36, 62, 3.2) ||
        inSeg(gx, gy, 36, 62, 74, 62, 3.2) ||
        inSeg(gx, gy, 31, 36, 82, 36, 3.2) ||
        inSeg(gx, gy, 82, 36, 76, 54, 3.2) ||
        inSeg(gx, gy, 76, 54, 34, 54, 3.2) ||
        (gx > 33 && gx < 79 && gy > 36 && gy < 54 && gx < 82 - (gy - 36) / 3 && gx > 31 + (gy - 36) * 0.14) ||
        Math.hypot(gx - 41, gy - 72) <= 5.5 ||
        Math.hypot(gx - 69, gy - 72) <= 5.5;
      if (white) { r = 255; g = 255; b = 255; }
      const o = y * (size * 4 + 1) + 1 + x * 4;
      px[o] = r; px[o + 1] = g; px[o + 2] = b; px[o + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;   // 8-bit RGBA
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(px)), chunk('IEND', Buffer.alloc(0)),
  ]);
}

const dir = path.join(__dirname, '..', 'public', 'icons');
fs.mkdirSync(dir, { recursive: true });
for (const s of [192, 512]) fs.writeFileSync(path.join(dir, `icon-${s}.png`), draw(s));
console.log('Icons written to', dir);
