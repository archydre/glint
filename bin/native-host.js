#!/usr/bin/env node
import fs from 'node:fs';
import { pathToFileURL } from 'node:url';
import { runtimeConfiguration } from '../src/runtime.js';
import { VERSION } from '../src/version.js';

function encodeMessage(payload) {
  const body = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length, 0);
  return Buffer.concat([header, body]);
}

export function decodeFrames(buffer) {
  const messages = [];
  let offset = 0;
  while (offset + 4 <= buffer.length) {
    const length = buffer.readUInt32LE(offset);
    if (offset + 4 + length > buffer.length) break;
    const raw = buffer.subarray(offset + 4, offset + 4 + length).toString('utf8');
    messages.push(JSON.parse(raw));
    offset += 4 + length;
  }
  return { messages, rest: buffer.subarray(offset) };
}

export function handleNativeMessage(message) {
  if (message?.action === 'get_token') {
    const runtime = runtimeConfiguration();
    return { ok: true, token: runtime.token };
  }
  if (message?.action === 'ping') {
    return { ok: true, version: VERSION };
  }
  return { ok: false, error: 'Unsupported native host action.' };
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) {
  let pending = Buffer.alloc(0);
  process.stdin.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    const { messages, rest } = decodeFrames(pending);
    pending = rest;
    for (const msg of messages) {
      try {
        process.stdout.write(encodeMessage(handleNativeMessage(msg)));
      } catch (error) {
        process.stdout.write(encodeMessage({ ok: false, error: error.message }));
      }
    }
  });
}
