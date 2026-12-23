// Small decoder written from the GIF89a specification, independent of the encoder.
export function readGif(bytes) {
  let at = 0; const u8 = () => bytes[at++]; const u16 = () => u8() | u8() << 8;
  const blocks = () => { const out = []; for (let n = u8(); n; n = u8()) { out.push(...bytes.subarray(at, at + n)); at += n; } return out; };
  if (String.fromCharCode(...bytes.subarray(0, 6)) !== 'GIF89a') throw new Error('header'); at = 6;
  const width = u16(); const height = u16(); at += 3;
  const colors = Array.from({ length: 256 }, () => [u8(), u8(), u8()]);
  const screen = new Uint8Array(width * height); const frames = []; let control = {};
  for (;;) {
    const kind = u8();
    if (kind === 0x3b) break;
    if (kind === 0x21) { const label = u8(); if (label === 0xf9) { at++; const flags = u8(); control = { delay: u16() * 10, transparent: flags & 1 ? u8() : (u8(), -1) }; at++; } else blocks(); continue; }
    if (kind !== 0x2c) throw new Error(`block ${kind}`);
    const [x, y, w, h] = [u16(), u16(), u16(), u16()]; at++;
    const min = u8(); const data = blocks(); const clear = 1 << min; const end = clear + 1;
    let size = min + 1; let table = []; let bit = 0; let previous = null; const out = [];
    const reset = () => { table = Array.from({ length: clear + 2 }, (_, i) => [i]); size = min + 1; previous = null; };
    for (;;) {
      let code = 0; for (let i = 0; i < size; i++, bit++) { if (bit >> 3 >= data.length) throw new Error('no end code'); code |= (data[bit >> 3] >> (bit & 7) & 1) << i; }
      if (code === clear) { reset(); continue; } if (code === end) break;
      const entry = table[code] || (code === table.length && previous ? [...previous, previous[0]] : null);
      if (!entry) throw new Error('bad code');
      for (const value of entry) out.push(value);
      if (previous && table.length < 4096) table.push([...previous, entry[0]]);
      if (table.length === 1 << size && size < 12) size++;
      previous = entry;
    }
    if (out.length !== w * h) throw new Error(`pixels ${out.length} != ${w * h}`);
    out.forEach((value, i) => { if (value !== control.transparent) screen[(y + (i / w | 0)) * width + x + i % w] = value; });
    frames.push({ delay: control.delay, area: [x, y, w, h], pixels: screen.slice() });
  }
  return { width, height, colors, frames };
}
