// Minimal animated GIF (89a) encoder: one shared palette and only the pixels that changed in each frame.
export const TRANSPARENT = 255;

// Median cut over a 15-bit histogram. feed() every frame, then build() at most 255 colors.
export function createPalette() {
  const count = new Float64Array(32768); const red = new Float64Array(32768); const green = new Float64Array(32768); const blue = new Float64Array(32768);
  const bin = (r, g, b) => (r >> 3) << 10 | (g >> 3) << 5 | b >> 3;
  return {
    feed(rgba) { for (let i = 0; i < rgba.length; i += 4) { const k = bin(rgba[i], rgba[i + 1], rgba[i + 2]); count[k]++; red[k] += rgba[i]; green[k] += rgba[i + 1]; blue[k] += rgba[i + 2]; } },
    build(size = 255) {
      const used = []; for (let k = 0; k < 32768; k++) if (count[k]) used.push(k);
      const channel = [(k) => k >> 10, (k) => k >> 5 & 31, (k) => k & 31];
      const box = (bins) => {
        let axis = 0; let range = -1; let weight = 0;
        for (let c = 0; c < 3; c++) { let lo = 31; let hi = 0; for (const k of bins) { const v = channel[c](k); if (v < lo) lo = v; if (v > hi) hi = v; } if (hi - lo > range) { range = hi - lo; axis = c; } }
        for (const k of bins) weight += count[k];
        // Square root keeps small but distinct colors (icons, alerts) from being swallowed by the background.
        return { bins, axis, weight, priority: bins.length > 1 ? range * Math.sqrt(weight) : -1 };
      };
      const boxes = used.length ? [box(used)] : [];
      while (boxes.length < size) {
        let at = -1; for (let i = 0; i < boxes.length; i++) if (boxes[i].priority > 0 && (at < 0 || boxes[i].priority > boxes[at].priority)) at = i;
        if (at < 0) break;
        const { bins, axis, weight } = boxes[at];
        bins.sort((a, b) => channel[axis](a) - channel[axis](b));
        let sum = 0; let cut = 1;
        for (let i = 0; i < bins.length - 1; i++) { sum += count[bins[i]]; cut = i + 1; if (sum >= weight / 2) break; }
        boxes.splice(at, 1, box(bins.slice(0, cut)), box(bins.slice(cut)));
      }
      const colors = boxes.map(({ bins, weight }) => {
        let r = 0; let g = 0; let b = 0; for (const k of bins) { r += red[k]; g += green[k]; b += blue[k]; }
        return [Math.round(r / weight), Math.round(g / weight), Math.round(b / weight)];
      });
      const lookup = new Uint8Array(32768); const known = new Uint8Array(32768);
      return { colors, index(rgba) {
        const out = new Uint8Array(rgba.length / 4);
        for (let i = 0, p = 0; i < rgba.length; i += 4, p++) {
          const r = rgba[i]; const g = rgba[i + 1]; const b = rgba[i + 2]; const k = bin(r, g, b);
          if (!known[k]) {
            let best = 0; let distance = Infinity;
            for (let c = 0; c < colors.length; c++) { const [x, y, z] = colors[c]; const d = (r - x) ** 2 * 2 + (g - y) ** 2 * 4 + (b - z) ** 2 * 3; if (d < distance) { distance = d; best = c; } }
            lookup[k] = best; known[k] = 1;
          }
          out[p] = lookup[k];
        }
        return out;
      } };
    },
  };
}

function lzw(pixels, write) {
  const block = new Uint8Array(255); let used = 0; let bits = 0; let pending = 0;
  const byte = (value) => { block[used++] = value; if (used === 255) { write(255); write(block.subarray(0, 255)); used = 0; } };
  const emit = (code, size) => { pending |= code << bits; bits += size; while (bits >= 8) { byte(pending & 255); pending >>>= 8; bits -= 8; } };
  const CLEAR = 256; const END = 257;
  let size = 9; let next = 258; let table = new Map();
  write(8); emit(CLEAR, size);
  let prefix = pixels[0];
  for (let i = 1; i < pixels.length; i++) {
    const key = prefix << 8 | pixels[i]; const code = table.get(key);
    if (code !== undefined) { prefix = code; continue; }
    emit(prefix, size);
    if (next < 4096) { if (next === 1 << size) size++; table.set(key, next++); }
    else { emit(CLEAR, size); table = new Map(); size = 9; next = 258; }
    prefix = pixels[i];
  }
  emit(prefix, size);
  // The decoder adds an entry for that last code too, which may widen the final one.
  if (next === 1 << size && size < 12) size++;
  emit(END, size);
  if (bits) byte(pending & 255);
  if (used) { write(used); write(block.subarray(0, used)); }
  write(0);
}

export function createGif(width, height, colors) {
  let bytes = new Uint8Array(1 << 16); let length = 0; let previous = null;
  const write = (value) => {
    const list = typeof value === 'number' ? [value] : value;
    if (length + list.length > bytes.length) { const grown = new Uint8Array(Math.max(bytes.length * 2, length + list.length)); grown.set(bytes); bytes = grown; }
    bytes.set(list, length); length += list.length;
  };
  const short = (value) => write([value & 255, value >> 8]);
  const text = (value) => write([...value].map((char) => char.charCodeAt(0)));
  text('GIF89a'); short(width); short(height); write([0xf7, 0, 0]);
  const table = new Uint8Array(768); colors.forEach((color, i) => table.set(color, i * 3)); write(table);
  write([0x21, 0xff, 11]); text('NETSCAPE2.0'); write([3, 1, 0, 0, 0]);
  return {
    // delay in milliseconds
    add(indices, delay) {
      let left = 0; let top = 0; let right = width - 1; let bottom = height - 1;
      if (previous) {
        left = width; top = height; right = -1; bottom = -1;
        for (let y = 0, i = 0; y < height; y++) for (let x = 0; x < width; x++, i++) if (indices[i] !== previous[i]) { if (x < left) left = x; if (x > right) right = x; if (y < top) top = y; bottom = y; }
        if (right < 0) { left = top = right = bottom = 0; }
      }
      const w = right - left + 1; const h = bottom - top + 1; const pixels = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (top + y) * width + left + x; pixels[y * w + x] = previous && previous[i] === indices[i] ? TRANSPARENT : indices[i]; }
      write([0x21, 0xf9, 4, 0x05]); short(Math.max(2, Math.round(delay / 10))); write([TRANSPARENT, 0]);
      write(0x2c); short(left); short(top); short(w); short(h); write(0);
      lzw(pixels, write);
      previous = indices;
    },
    get size() { return length; },
    finish() { write(0x3b); return bytes.slice(0, length); },
  };
}
