// Screen data from the saved fixture: times (and attachment expiry) shifted so the newest message is 5 minutes old,
// then the real transform's parse and image check. Usage: node scripts/fixture-data.mjs [max_messages] -> {"data": ...}
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const t = require('../plugin/src/transform.js');
const ROOT = new URL('..', import.meta.url).pathname;
const events = readFileSync(`${ROOT}plugin/test/fixtures/edge-cases.ndjson`, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
const now = Math.floor(Date.now() / 1000);
const shift = now - 300 - Math.max(...events.map((e) => e.time));
const body = events.map((e) => {
  if (e.attachment && e.attachment.expires) e.attachment.expires += shift;
  return JSON.stringify({ ...e, time: e.time + shift });
}).join('\n');
const s = t.settings({ topics: 'test', expiry_hours: '0', max_messages: process.argv[2] || '6' });
const messages = t.parse(body, s, now);
const shown = messages.slice(0, s.max).map(({ time, topic, ...m }) => m);
await t.checkImages(shown, 3500); // same as on the device: images that do not load are dropped
console.log(JSON.stringify({ data: { success: true, state: 'ok', show_topics: false, topics: [], topic_count: 1, hours: 0, total: messages.length, messages: shown } }));
