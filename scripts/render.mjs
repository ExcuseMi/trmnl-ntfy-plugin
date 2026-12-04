// Renders mock cases on OG, X and v2 with trmnlp build. Usage: node scripts/render.mjs <outdir> [case,...]
import { readFileSync, writeFileSync, mkdirSync, cpSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
const REPO = new URL('..', import.meta.url).pathname, OUT = process.argv[2];
const only = process.argv[3]?.split(',');
mkdirSync(OUT, { recursive: true });
const at = (min) => new Date(Date.now() - min * 60000).toISOString().replace(/\.\d+Z$/, 'Z');
const m = (title, text, min, priority = 3, topic = 'alerts', markdown = '') => ({ id: title + min, topic, title, text, markdown, priority, pinned: priority >= 4, sent_at: at(min) });
const ok = (messages, x = {}) => ({ data: { success: true, state: messages.length ? 'ok' : 'empty', show_topics: false, topics: [], topic_count: 1, hours: 24, total: messages.length, messages, ...x } });
const STATS = m('Stats for 2026-12-01 (UTC)', 'Messages:\n- Successful: 10.2M\n- Rate limited, daily quota: 7.2M\n- Rate limited, request rate: 2.0M\n- Failed, other: 1.1M\nPush deliveries:\n- Firebase: 5.6M\n- UnifiedPush: 727.1k\n- Matrix: 535.5k\nSubscribers:\n- Average: 153.3k\n- Peak: 160.3k', 600);
const MANY = [
  m('Disk almost full', 'Volume /srv/media is at 96 % (1.8 TB of 1.9 TB). Clean up the downloads folder or add a disk.', 35, 5, 'alerts'),
  m('UPS on battery', 'Power cut detected, 41 minutes of runtime left.', 90, 4, 'alerts'),
  m('Backup finished', 'Nightly backup took 42 minutes, 3 files skipped because they were open.', 3, 3, 'backups'),
  m('Doorbell pressed', '', 18, 3, 'home'),
  m('Washing machine done', 'Program Cotton 40 finished.', 64, 2, 'home'),
  m('Certificate renewed', 'ntfy.example.com valid until March 2, 2027.', 200, 3, 'alerts'),
];
const CASES = {
  many: ok(MANY, { show_topics: true, topics: ['alerts', 'backups', 'home'], topic_count: 3, total: 14 }),
  few: ok([STATS, m('Backup finished', 'Nightly backup took 42 minutes.', 3)]),
  one: ok([STATS]),
  markdown: ok([m('Deploy finished', 'Deploy finished', 4, 4, 'alerts', '**web-01** is live on `v2.3.1`\n\n- 14 tests passed\n- 2 warnings\n- *cache* warmed in 3 s\n- **db** migrations: none\n- CDN purge done\n- smoke test ok\n\nSee the [dashboard](https://x.example).'), MANY[2]]),
  long: ok([m('A very long title that keeps going and going beyond what fits on one line of the screen', 'Lorem ipsum dolor sit amet, consectetur adipiscing elit. '.repeat(10), 5, 5), ...MANY.slice(2, 5)]),
  image: ok([{ ...m('Front door', 'Motion at the front door.', 2, 4), image: 'data:image/jpeg;base64,' + readFileSync(process.env.PHOTO || `${REPO}assets/test-photo.jpg`).toString('base64') }, ...MANY.slice(2, 5)], { total: 9 }),
  qr: ok([{ ...m('Guest Wi-Fi', 'Scan to join the guest network. The code changes every Monday.', 2), link: 'WIFI:T:WPA;S:guest;P:example-pass;;' }, ...MANY.slice(2, 5)], { total: 9 }),
  edge: JSON.parse(execFileSync('node', [`${REPO}scripts/fixture-data.mjs`, '20'], { encoding: 'utf8' })),
  edgeimage: (() => { const d = JSON.parse(execFileSync('node', [`${REPO}scripts/fixture-data.mjs`, '20'], { encoding: 'utf8' })); d.data.messages = d.data.messages.filter((x) => x.image).concat(d.data.messages.filter((x) => !x.image)); return d; })(),
  twelve: ok([...MANY, ...MANY.map((x, i) => ({ ...x, id: x.id + 'b', title: x.title + ' again', priority: 3, pinned: false, sent_at: at(300 + i * 45) }))], { total: 12 }),
  linklater: ok([MANY[0], MANY[1], { ...m('Status page', 'Scan for the details of the outage.', 12), link: 'https://example.com/status?id=42' }, ...MANY.slice(2)], { total: 7 }),
  // 12 messages with a featured QR code (a link the sender set) and with a featured picture: the list beside or under it
  qrtwelve: ok([{ ...m('Guest Wi-Fi', 'Scan to join the guest network. The code changes every Monday.', 2), link: 'WIFI:T:WPA;S:guest;P:example-pass;;' }, ...MANY, ...MANY.slice(1).map((x, i) => ({ ...x, id: x.id + 'b', title: x.title + ' again', priority: 3, pinned: false, sent_at: at(300 + i * 45) }))], { total: 12 }),
  imagelong: ok([{ ...m('Front door', 'Motion at the front door.', 2, 4), image: 'data:image/jpeg;base64,' + readFileSync(process.env.PHOTO || `${REPO}assets/test-photo.jpg`).toString('base64') }, m('Nightly backup of the media volume finished', 'Took 42 minutes, 3 files skipped.', 3), m('Washing machine in the basement is done', 'Program Cotton 40 finished.', 64), m('Certificate for the home server renewed', 'Valid until March 2, 2027.', 200), m('Garage door left open for ten minutes', '', 18)], { total: 5 }),
  empty: ok([]),
  error: { data: { success: false, state: 'error', code: 'AUTH_FAILED', error: 'Auth Failed', message: 'Access denied. Check the access token and the topic permissions.' } },
};
// RENDER_DATA=file.json renders that screen data instead (for example a live run, kept outside the repo)
if (process.env.RENDER_DATA) { for (const k of Object.keys(CASES)) delete CASES[k]; CASES.data = JSON.parse(readFileSync(process.env.RENDER_DATA, 'utf8')); }
// trmnlp build draws a size as the TRMNL model of that size with its first palette (grey), and --palette only reduces the
// PNG's colours: the red and yellow of colour screens do not show here. For those: mkdir plugin/tests/shots && trmnlp test
const DEV = { og: [800, 480, 'gray-4'], x: [1872, 1404, 'gray-16'], v2: [2560, 1440, 'color-6a', 'frame'],
  ogp: [480, 800, 'gray-4', 'og'], xp: [1404, 1872, 'gray-16', 'x'] }; // portrait: DEVICES=ogp,xp
const devs = process.env.DEVICES?.split(',') ?? ['og', 'x', 'v2'];
for (const [c, data] of Object.entries(CASES)) {
  if (only && !only.includes(c)) continue;
  for (const d of devs) {
    const [w, h, pal, model = d] = DEV[d];
    const dir = `${tmpdir()}/tp-ntfy-render-${process.pid}`;
    rmSync(dir, { recursive: true, force: true }); mkdirSync(dir + '/src', { recursive: true });
    cpSync(REPO + 'plugin/src', dir + '/src', { recursive: true });
    const st = readFileSync(dir + '/src/settings.yml', 'utf8').replace(/^dark_mode: .*$/m, process.env.DARK ? "dark_mode: 'yes'" : '$&').replace(/^static_data: .*$/m, `static_data: ${JSON.stringify(JSON.stringify(data))}`);
    writeFileSync(dir + '/src/settings.yml', st);
    // the mock data replaces what the serverless code would return
    writeFileSync(dir + '/src/transform.js', `async function run(input) {\n  return ${JSON.stringify(data)};\n}\n`);
    writeFileSync(dir + '/.trmnlp.yml', `---\nwatch:\n  - src\ncustom_fields:\n  topics: alerts\nvariables:\n  trmnl:\n    device:\n      model: ${model}\n`);
    execFileSync('trmnlp', ['build', '--png', '--width', String(w), '--height', String(h), '--palette', pal, '-d', dir], { stdio: 'inherit', timeout: 300000 });
    for (const l of ['full', 'half_horizontal', 'half_vertical', 'quadrant']) cpSync(`${dir}/_build/${l}.png`, `${OUT}/${c}-${d}-${l}.png`);
    if (process.env.KEEP_HTML) cpSync(`${dir}/_build/full.html`, `${OUT}/${c}-${d}-full.html`);
    rmSync(dir, { recursive: true, force: true });
  }
}
