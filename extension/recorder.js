import { createGif, createPalette } from './gif.js';

const MAX_FRAMES = 60;
const MAX_BYTES = 15_000_000;
const CAPTION = 30;
const fail = (code, message) => { throw Object.assign(new Error(message), { code }); };

// Drop the frame that carries the least time, never the first or the last.
export function thin(frames, limit = MAX_FRAMES) {
  while (frames.length > limit) {
    let at = 1;
    for (let i = 2; i < frames.length - 1; i++) if (frames[i + 1].at - frames[i - 1].at < frames[at + 1].at - frames[at - 1].at) at = i;
    frames.splice(at, 1);
  }
  return frames;
}
export function delays(frames) {
  return frames.map((frame, i) => i === frames.length - 1 ? 2500 : Math.min(2000, Math.max(frame.before ? 700 : 1100, frames[i + 1].at - frame.at)));
}

export function createRecorder({ now = Date.now, limit = MAX_FRAMES, render = renderGif } = {}) {
  const recordings = new Map(); // tab -> recording
  return {
    active: (tabId) => recordings.get(tabId) || null,
    list: () => [...recordings].map(([tab_id, item]) => ({ tab_id, frames: item.frames.length })),
    start(tabId, clientId, { maxWidth = 800 } = {}) {
      if (recordings.has(tabId)) fail('RECORDING_ACTIVE', 'This tab is already being recorded.');
      for (const [other, item] of recordings) if (item.clientId === clientId) fail('RECORDING_ACTIVE', `You are already recording tab ${other}; stop or cancel it first.`);
      recordings.set(tabId, { clientId, maxWidth, startedAt: now(), frames: [], thinned: false, caption: '' });
    },
    add(tabId, data, caption, { before = false } = {}) {
      const item = recordings.get(tabId);
      if (!item) return false;
      if (caption) item.caption = caption;
      const last = item.frames.at(-1);
      if (last && last.data === data && (!caption || last.caption === caption)) return false;
      item.frames.push({ data, caption: item.caption, at: now(), before });
      if (item.frames.length > limit) { item.thinned = true; thin(item.frames, limit); }
      return true;
    },
    discard: (tabId) => recordings.delete(tabId),
    forgetClient(clientId) { for (const [tabId, item] of recordings) if (item.clientId === clientId) recordings.delete(tabId); },
    async stop(tabId) {
      const item = recordings.get(tabId);
      if (!item) fail('NOT_RECORDING', 'This tab is not being recorded.');
      recordings.delete(tabId);
      if (!item.frames.length) fail('RECORDING_EMPTY', 'No frame could be captured.');
      let width = item.maxWidth; let result;
      for (let attempt = 0; attempt < 4; attempt++, width = Math.round(width * 0.7)) {
        result = await render(item.frames, width);
        if (result.bytes.length <= MAX_BYTES) return { ...result, frames: item.frames.length, ...(item.thinned ? { thinned: true } : {}), ...(attempt ? { reduced: true } : {}) };
      }
      return fail('RECORDING_TOO_LARGE', 'The GIF is too large even after reducing it; record a shorter flow.');
    },
  };
}

async function renderGif(frames, maxWidth) {
  const decode = async (data) => createImageBitmap(new Blob([Uint8Array.from(atob(data), (char) => char.charCodeAt(0))], { type: 'image/png' }));
  const first = await decode(frames[0].data);
  const scale = Math.min(1, maxWidth / first.width);
  const width = Math.max(1, Math.round(first.width * scale)); const picture = Math.max(1, Math.round(first.height * scale)); const height = picture + CAPTION;
  first.close();
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const draw = async (index) => {
    const image = await decode(frames[index].data);
    context.fillStyle = '#0d1117'; context.fillRect(0, 0, width, height);
    // A resized viewport keeps its proportions inside the first frame's area.
    const fit = Math.min(width / image.width, picture / image.height);
    context.imageSmoothingQuality = 'high';
    context.drawImage(image, 0, 0, Math.round(image.width * fit), Math.round(image.height * fit)); image.close();
    context.fillStyle = '#f3f6fa'; context.font = '600 13px system-ui, sans-serif'; context.textBaseline = 'middle';
    let caption = frames[index].caption || '';
    while (caption && context.measureText(caption).width > width - 24) caption = `${caption.replace(/…$/, '').slice(0, -1)}…`;
    context.fillText(caption, 12, picture + CAPTION / 2 - 1);
    context.fillStyle = '#3b82f6'; context.fillRect(0, height - 3, Math.round(width * (index + 1) / frames.length), 3);
    return context.getImageData(0, 0, width, height).data;
  };
  // Two passes keep a single frame in memory: colors first, pixels second.
  const palette = createPalette();
  for (let i = 0; i < frames.length; i++) palette.feed(await draw(i));
  const { colors, index } = palette.build();
  const gif = createGif(width, height, colors); const times = delays(frames);
  for (let i = 0; i < frames.length && gif.size <= MAX_BYTES; i++) gif.add(index(await draw(i)), times[i]);
  return { bytes: gif.finish(), width, height, duration_ms: times.reduce((a, b) => a + b, 0) };
}
