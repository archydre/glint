import { inflateSync } from 'node:zlib';
// Minimal PNG reader for screenshots emitted by Chromium (8-bit RGB/RGBA).
export function pngPixel(base64, x, y) {
  const png = Buffer.from(base64, 'base64');
  let width; let height; let channels; const parts = [];
  for (let offset = 8; offset < png.length;) {
    const length = png.readUInt32BE(offset); const type = png.toString('ascii', offset + 4, offset + 8); const bytes = png.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = bytes.readUInt32BE(0); height = bytes.readUInt32BE(4);
      if (bytes[8] !== 8 || ![2, 6].includes(bytes[9])) throw new Error('Unsupported screenshot PNG format');
      channels = bytes[9] === 2 ? 3 : 4;
    }
    if (type === 'IDAT') parts.push(bytes);
    offset += length + 12;
  }
  x = Math.floor(x); y = Math.floor(y);
  if (x < 0 || x >= width || y < 0 || y >= height) throw new Error('Pixel outside image');
  const data = inflateSync(Buffer.concat(parts)); const stride = width * channels;
  let previous = Buffer.alloc(stride);
  const paeth = (a, b, c) => { const p = a + b - c; const pa = Math.abs(p - a); const pb = Math.abs(p - b); const pc = Math.abs(p - c); return pa <= pb && pa <= pc ? a : pb <= pc ? b : c; };
  for (let row = 0; row <= y; row++) {
    const filter = data[row * (stride + 1)]; const decoded = Buffer.from(data.subarray(row * (stride + 1) + 1, (row + 1) * (stride + 1)));
    for (let i = 0; i < stride; i++) {
      const a = i >= channels ? decoded[i - channels] : 0; const b = previous[i]; const c = i >= channels ? previous[i - channels] : 0;
      decoded[i] = (decoded[i] + (filter === 0 ? 0 : filter === 1 ? a : filter === 2 ? b : filter === 3 ? Math.floor((a + b) / 2) : filter === 4 ? paeth(a, b, c) : NaN)) & 255;
    }
    previous = decoded;
  }
  return [...previous.subarray(x * channels, x * channels + 3)];
}
