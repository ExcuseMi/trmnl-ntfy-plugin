// Run: node --test plugin/test
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const t = require('../src/transform.js');

const SECRET = 'tk_SECRETtoken0123456789';
const now = () => Math.floor(Date.now() / 1000);

function ev(i, { text, ago = 60, priority, title, topic = 'alerts', event = 'message', ...extra } = {}) {
  const e = { id: `id${i}`, time: now() - ago, event, topic, message: text ?? `Hello ${i}`, ...extra };
  if (priority !== undefined) e.priority = priority;
  if (title !== undefined) e.title = title;
  return e;
}

// Stands in for the global fetch: the ntfy server (poll, /v1/account) and image hosts (HEAD)
function fakeNtfy({ events = [], status, body, error, account, imageOk = (url) => !/broken|huge/.test(url) } = {}) {
  const calls = [];
  global.fetch = async (url, opts = {}) => {
    calls.push({ url, opts });
    if (opts.method === 'HEAD') {
      const ok = imageOk(url);
      return { status: ok ? 200 : 404, headers: new Map([['content-type', ok ? 'image/jpeg' : 'text/html'], ['content-length', '1000']]) };
    }
    if (error) throw error;
    if (status) return { status, text: async () => '{}' };
    if (url.endsWith('/v1/account')) return { status: 200, text: async () => JSON.stringify(account) };
    const text = body ?? events.map((e) => JSON.stringify(e)).join('\n') + '\n';
    return { status: 200, text: async () => text };
  };
  return calls;
}

async function run(values = {}, previous) {
  const input = { trmnl: { plugin_settings: { custom_fields_values: { topics: 'alerts', ...values } } } };
  if (previous) input.trmnl.previous_merge_variables = previous;
  return (await t.run(input)).data;
}

test('defaults to ntfy.sh and polls the window', async () => {
  const calls = fakeNtfy({ events: [ev(1)] });
  const data = await run();
  assert.equal(calls[0].url, 'https://ntfy.sh/alerts/json?poll=1&since=24h');
  assert.equal(calls[0].opts.headers.Authorization, undefined);
  assert.equal(calls[0].opts.redirect, 'manual');
  assert.equal(calls[0].opts.headers['User-Agent'], 'trmnl-ntfy-plugin');
  assert.ok(data.success);
  const { sent_at, ...m } = data.messages[0];
  assert.deepEqual(m, { id: 'id1', title: 'Hello 1', text: '', markdown: '', priority: 3, pinned: false, read: false, image: '', link: '', link_source: '', repeats: 1 });
  assert.match(sent_at, /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
  assert.deepEqual(data.topics, []);
  assert.ok(!JSON.stringify(data).includes('alerts'));
});

test('several topics as list or string, own server, hours', async () => {
  const calls = fakeNtfy();
  const data = await run({ server_url: 'ntfy.example.com/', topics: 'alerts, backups,home alerts', expiry_hours: '6', show_topics: 'true' });
  assert.equal(calls[0].url, 'https://ntfy.example.com/alerts,backups,home/json?poll=1&since=6h');
  assert.deepEqual(data.topics, ['alerts', 'backups', 'home']);
  assert.equal(data.state, 'empty');
  await run({ topics: ['alerts', ' backups ', 'alerts'] });
  assert.ok(calls[1].url.startsWith('https://ntfy.sh/alerts,backups/json?'));
});

test('bearer token', async () => {
  const calls = fakeNtfy();
  await run({ access_token: SECRET });
  assert.equal(calls[0].opts.headers.Authorization, 'Bearer ' + SECRET);
});

test('urgent, then high, then newest first; only message events', async () => {
  fakeNtfy({ events: [ev(1, { ago: 10 }), ev(2, { ago: 500, priority: 5 }), ev(3, { ago: 5 }), ev(4, { ago: 100, priority: 4 }),
    ev(5, { event: 'keepalive' }), ev(6, { event: 'open' })] });
  const data = await run();
  assert.deepEqual(data.messages.map((m) => m.id), ['id2', 'id4', 'id3', 'id1']);
});

test('priority filter, window and limit', async () => {
  const calls = fakeNtfy({ events: [ev(1, { priority: 1 }), ev(2, { priority: 3 }), ev(3, { priority: 4 }), ev(4, { ago: 7200, priority: 5 })] });
  const data = await run({ min_priority: '3', expiry_hours: '1' });
  assert.ok(calls[0].url.includes('priority=3,4,5'));
  assert.deepEqual(data.messages.map((m) => m.id), ['id3', 'id2']);
  fakeNtfy({ events: Array.from({ length: 30 }, (_, i) => ev(i, { ago: i + 1 })) });
  const many = await run({ max_messages: '4' });
  assert.equal(many.messages.length, 4);
  assert.equal(many.total, 30);
});

test('0 hours means no limit', async () => {
  const calls = fakeNtfy({ events: [ev(1, { ago: 90 * 24 * 3600 })] });
  const data = await run({ expiry_hours: '0' });
  assert.ok(calls[0].url.includes('since=all'));
  assert.equal(data.messages.length, 1);
});

test('long text is cut, bad lines skipped', async () => {
  fakeNtfy({ body: 'garbage\n' + JSON.stringify(ev(1, { text: 'x'.repeat(2000), title: 't'.repeat(500) })) + '\n{"event":"message","time":"bad"}\n' });
  const m = (await run()).messages;
  assert.equal(m.length, 1);
  assert.equal([...m[0].text].length, 500);
  assert.equal([...m[0].title].length, 120);
});

for (const [values, fragment] of [
  [{ topics: '' }, 'at least one topic'], [{ use_subscriptions: true }, 'Enter an access token'], [{ topics: 'a/b' }, 'Topics are'],
  [{ server_url: 'ftp://x' }, 'server address'], [{ server_url: 'https://u:p@x' }, 'server address'],
  [{ server_url: 'http://x', access_token: SECRET }, 'https://'],
]) {
  test(`invalid settings: ${JSON.stringify(values)}`, async () => {
    const calls = fakeNtfy();
    const data = await run(values);
    assert.equal(data.code, 'INVALID');
    assert.ok(data.message.includes(fragment), data.message);
    assert.equal(calls.length, 0);
  });
}

for (const [status, code] of [[401, 'AUTH_FAILED'], [403, 'AUTH_FAILED'], [404, 'NOT_FOUND'], [429, 'RATE_LIMITED'], [500, 'HTTP_500'], [302, 'REDIRECT'], [301, 'REDIRECT']]) {
  test(`http ${status}`, async () => {
    fakeNtfy({ status });
    const data = await run({ access_token: SECRET });
    assert.equal(data.success, false);
    assert.equal(data.code, code);
    assert.ok(!JSON.stringify(data).includes(SECRET));
  });
}

test('not an ntfy server', async () => {
  fakeNtfy({ body: '<html>hello</html>' });
  assert.equal((await run()).code, 'PROTOCOL');
});

for (const [error, code] of [[Object.assign(new Error('t'), { name: 'TimeoutError' }), 'TIMEOUT'], [new TypeError('fetch failed'), 'CONNECTION']]) {
  test(`network error ${code} keeps the previous screen`, async () => {
    fakeNtfy({ error });
    assert.equal((await run()).code, code);
    const out = await run({}, { data: { success: true, messages: [{ id: 'old' }] } });
    assert.deepEqual(out.messages, [{ id: 'old' }]);
    assert.equal(out.stale_reason, code);
  });
}

test('emoji and markdown removed from plain text (Show Emoji off)', async () => {
  fakeNtfy({ events: [ev(1, { title: '\u2705 **Smoke test** \u2014 RECOVERED', text: '\u23f1 Was failing for `10 min` at 21\u00b0C\n\n## Details\nSee [the log](https://x.example)' })] });
  const m = (await run({ show_emoji: 'false' })).messages[0];
  assert.equal(m.title, 'Smoke test \u2014 RECOVERED');
  assert.equal(m.text, 'Was failing for 10 min at 21\u00b0C\n\nDetails\nSee the log');
});

test('updates and deletes by sequence_id', async () => {
  fakeNtfy({ events: [ev(1, { text: 'Downloading 10%', ago: 50, sequence_id: 'dl' }), ev(2, { text: 'Downloading 90%', ago: 40, sequence_id: 'dl' }),
    ev(3, { text: 'Other', ago: 30, sequence_id: 'x' }), { id: 'id4', time: now() - 20, event: 'message_delete', sequence_id: 'x' }] });
  assert.deepEqual((await run()).messages.map((m) => m.title), ['Downloading 90%']);
});

test('read (message_clear): kept as read and unpinned, or hidden with Hide Read Messages', async () => {
  const events = [ev(1, { text: 'Disk full', priority: 5, ago: 50, sequence_id: 'disk' }), ev(2, { text: 'Backup done', ago: 40 }),
    { id: 'id3', time: now() - 20, event: 'message_clear', sequence_id: 'disk' }];
  fakeNtfy({ events });
  const shown = (await run()).messages;
  assert.deepEqual(shown.map((m) => [m.title, m.read, m.pinned]), [['Backup done', false, false], ['Disk full', true, false]]);
  fakeNtfy({ events });
  assert.deepEqual((await run({ hide_read: 'true' })).messages.map((m) => m.title), ['Backup done']);
});

test('topics shown only when asked', async () => {
  fakeNtfy({ events: [ev(1, { topic: 'secret-topic-123' })] });
  assert.ok(!JSON.stringify(await run({ topics: 'secret-topic-123' })).includes('secret-topic-123'));
  const data = await run({ topics: 'secret-topic-123', show_topics: true });
  assert.deepEqual(data.topics, ['secret-topic-123']);
  assert.equal(data.messages[0].topic, 'secret-topic-123');
});

test('markdown only for markdown messages; untitled first line becomes title', async () => {
  fakeNtfy({ events: [
    ev(1, { title: 'Disk', text: '# Disk\n**full** on `srv`\n![pic](https://x.example/a.png) <b>x</b>', content_type: 'text/markdown' }),
    ev(2, { text: '**not markdown**', ago: 100 }),
    ev(3, { text: 'Stats for today\nMessages:\n- ok: 10', ago: 110 }),
    ev(4, { text: 'Head\n**body**', ago: 120, content_type: 'text/markdown' }),
  ] });
  const [a, b, c, d] = (await run()).messages;
  assert.equal(a.markdown, '**Disk**\n**full** on `srv`\npic <b>x</b>');
  assert.equal(a.text, 'Disk\nfull on srv\npic <b>x</b>');
  assert.equal(b.markdown, '');
  assert.deepEqual([c.title, c.text], ['Stats for today', 'Messages:\n- ok: 10']);
  assert.deepEqual([d.title, d.text, d.markdown], ['Head', 'body', '**body**']);
});

test('repeats fold; *emphasis* and _emphasis_ stripped but not snake_case', async () => {
  fakeNtfy({ events: [ev(1, { title: 'Same', text: 'Body', ago: 50 }), ev(2, { title: 'Same', text: 'Body', ago: 40 }),
    ev(3, { text: 'Bold, _italic_, *star* and snake_case_name', ago: 60 })] });
  const [a, b] = (await run()).messages;
  assert.deepEqual([a.id, a.repeats], ['id2', 2]);
  assert.equal(b.title, 'Bold, italic, star and snake_case_name');
});

test('images: upload, link, expired, pdf, http, too big, setting off', async () => {
  const future = now() + 3600;
  fakeNtfy({ events: [
    ev(1, { text: 'You received a file: cat.jpg', attachment: { name: 'cat.jpg', type: 'image/jpeg', expires: future, url: 'https://ntfy.example.com/file/abc.jpg' } }),
    ev(2, { text: 'Look', title: 'Cam', ago: 90, attachment: { name: 'snap.png', url: 'https://cam.example/snap.png' } }),
    ev(3, { ago: 100, attachment: { name: 'old.jpg', type: 'image/jpeg', expires: 5, url: 'https://x/file/o.jpg' } }),
    ev(4, { ago: 110, attachment: { name: 'a.pdf', type: 'application/pdf', url: 'https://x/file/a.pdf' } }),
    ev(5, { ago: 120, attachment: { name: 'b.jpg', url: 'http://x/file/b.jpg' } }),
    ev(6, { ago: 130, attachment: { name: 'big.jpg', type: 'image/jpeg', size: 9000000, url: 'https://x/file/big.jpg' } }),
    ev(7, { ago: 140, attachment: { name: 'c.jpg', url: 'https://x.example/broken/c.jpg' } }),
  ] });
  const m = (await run({ max_messages: 20 })).messages;
  assert.deepEqual([m[0].image, m[0].title, m[0].text], ['https://ntfy.example.com/file/abc.jpg', 'cat.jpg', '']);
  assert.equal(m[1].image, 'https://cam.example/snap.png');
  assert.deepEqual(m.slice(2).map((x) => x.image), ['', '', '', '', '']);
  assert.ok((await run({ show_images: 'false' })).messages.every((x) => !x.image));
});

test('image check: HEAD without login, status, type, size', async () => {
  const seen = [];
  const answers = [[200, 'image/png', '1000'], [200, 'text/html', '10'], [200, 'image/jpeg', '15000000']];
  global.fetch = async (url, opts) => {
    seen.push(opts);
    const [status, type, size] = answers.shift();
    return { status, headers: new Map([['content-type', type], ['content-length', size]]) };
  };
  assert.deepEqual([await t.imageOk('https://x/a', 500), await t.imageOk('https://x/a', 500), await t.imageOk('https://x/a', 500)], [true, false, false]);
  assert.equal(seen[0].method, 'HEAD');
  assert.equal(seen[0].headers.Authorization, undefined);
  global.fetch = async () => { throw new TypeError('down'); };
  assert.equal(await t.imageOk('https://x/a', 500), false);
});

test('link for the QR code: click, view action, text', async () => {
  fakeNtfy({ events: [
    ev(1, { text: 'Guest network, see https://other.example', click: 'WIFI:T:WPA;S:guest;P:secret;;' }),
    ev(2, { text: 'Door https://text.example', ago: 90, actions: [{ action: 'http', url: 'https://api.example' }, { action: 'view', url: 'https://view.example/x' }] }),
    ev(3, { text: 'Read https://blog.example/post?id=1). Thanks', ago: 100 }),
    ev(4, { text: 'No link here', ago: 110 }),
  ] });
  assert.deepEqual((await run()).messages.map((m) => m.link), ['WIFI:T:WPA;S:guest;P:secret;;', 'https://view.example/x', 'https://blog.example/post?id=1', '']);
  assert.deepEqual((await run()).messages.map((m) => m.link_source), ['click', 'action', 'text', '']);
});

test('all subscribed topics: from /v1/account, this server only, tokens dropped', async () => {
  const account = { username: 'screen', tokens: [{ token: SECRET }], subscriptions: [
    { base_url: 'https://ntfy.example.com', topic: 'alerts' }, { base_url: 'https://ntfy.sh', topic: 'elsewhere' },
    { base_url: 'https://ntfy.example.com/', topic: 'home' }] };
  const calls = fakeNtfy({ events: [ev(1)], account });
  const data = await run({ use_subscriptions: 'true', topics: 'stats', server_url: 'https://ntfy.example.com', access_token: SECRET, show_topics: 'true' });
  assert.deepEqual(data.topics, ['alerts', 'home']);
  assert.ok(calls[1].url.startsWith('https://ntfy.example.com/alerts,home/json?'));
  assert.ok(!JSON.stringify(data).includes(SECRET));
  fakeNtfy({ account: { subscriptions: [] } });
  assert.equal((await run({ use_subscriptions: true, server_url: 'https://ntfy.example.com', access_token: SECRET })).code, 'NO_TOPICS');
});

test('saved fixture of real edge cases', async () => {
  const events = fs.readFileSync(path.join(__dirname, 'fixtures/edge-cases.ndjson'), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const shift = now() - 300 - Math.max(...events.map((e) => e.time));
  const moved = events.map((e) => {
    const att = e.attachment && e.attachment.expires ? { ...e.attachment, expires: e.attachment.expires + shift } : e.attachment;
    return { ...e, time: e.time + shift, ...(att ? { attachment: att } : {}) };
  });
  const body = moved.map((e) => JSON.stringify(e)).join('\n');
  fakeNtfy({ body });
  const data = await run({ topics: 'test', expiry_hours: '0', max_messages: '20', show_emoji: 'false' }); // titles without tag emoji
  const every = t.parse(body, t.settings({ topics: 'test', expiry_hours: '0', show_emoji: 'false' }), now());
  const withEmoji = t.parse(body, t.settings({ topics: 'test', expiry_hours: '0', show_emoji: 'true' }), now());
  assert.ok(withEmoji.some((m) => m.title.startsWith('\u{1f6a8}') || m.title.startsWith('\u26a0')), 'tag emoji in front of a title');
  const byTitle = Object.fromEntries(every.map((m) => [m.title, m]));
  const shown = Object.fromEntries(data.messages.map((m) => [m.title, m]));
  assert.ok(data.success);
  assert.equal(data.messages[0].priority, 5);
  assert.equal(byTitle['Same text twice'].repeats, 2);
  assert.equal(byTitle['Not an image'].image, '');
  assert.ok(shown['Landscape photo'].image.startsWith('https://'));
  assert.equal(shown['snapshot.jpg'].text, '');
  assert.ok(byTitle['Wi-Fi guest code'].link && byTitle['Action link'].link);
  assert.ok(byTitle.Markdown.markdown && !byTitle.Markdown.text.includes('**'));
  assert.ok(every.every((m) => !m.text.includes('\u{1F680}')));
  assert.ok(data.messages.filter((m) => m.image).length <= t.MAX_IMAGE_CHECKS);
  assert.ok(JSON.stringify(data).length < 90 * 1024);
});

test('Show Emoji: off by default; on keeps emoji and puts tags that name one in front of the title', async () => {
  fakeNtfy({ events: [
    ev(1, { title: 'Disk full', text: 'Rocket \u{1f680} and fire \u{1f525}', tags: ['warning', 'backup', 'rotating_light'] }),
    ev(2, { text: '\u{1f44d}', tags: ['tada'], ago: 90 }),
    ev(3, { title: 'Plain', text: 'x', tags: ['backup', 'server'], ago: 100 }),
  ] });
  const [a, b, c] = (await run({ show_emoji: 'true' })).messages;
  assert.equal(a.title, '\u26a0\ufe0f\u{1f6a8} Disk full');
  assert.equal(a.text, 'Rocket \u{1f680} and fire \u{1f525}');
  assert.equal(b.title, '\u{1f389} \u{1f44d}');
  assert.equal(c.title, 'Plain');
  assert.ok(!('tag_emoji' in a));
  fakeNtfy({ events: [ev(1, { title: 'Disk full', text: 'Rocket \u{1f680}', tags: ['warning'] })] });
  for (const values of [{}, { show_emoji: 'false' }]) {
    const off = (await run(values)).messages[0];
    assert.deepEqual([off.title, off.text], ['Disk full', 'Rocket']);
  }
});

test('redirect: says to use https for an http:// address', async () => {
  fakeNtfy({ status: 301 });
  assert.match((await run({ server_url: 'http://ntfy.example.com' })).message, /https:\/\//);
});

test('server address: one spelling (lower-case host, no fragment), matched to subscriptions', async () => {
  assert.equal(t.settings({ topics: 'a', server_url: 'HTTPS://NTFY.Example.com:443/' }).url, 'https://ntfy.example.com');
  assert.throws(() => t.settings({ topics: 'a', server_url: 'https://ntfy.example.com/#x' }), /server address/);
  const account = { subscriptions: [{ base_url: 'https://NTFY.example.com/', topic: 'alerts' }, { base_url: 'not a url', topic: 'x' }] };
  fakeNtfy({ events: [ev(1)], account });
  const data = await run({ use_subscriptions: 'true', server_url: 'https://ntfy.EXAMPLE.com', access_token: SECRET, show_topics: 'true' });
  assert.deepEqual(data.topics, ['alerts']);
});

test('Markdown never keeps an image: inline, reference or with escaped brackets', async () => {
  const text = '![a](https://t.example/1.png) ![b][r] ![c\\]d](https://t.example/2.png)\n\n[r]: https://t.example/3.png';
  fakeNtfy({ events: [ev(1, { title: 'x', text, content_type: 'text/markdown' })] });
  const m = (await run()).messages[0];
  assert.ok(m.markdown && !m.markdown.includes('!['), m.markdown);
});

// A server that answers only when told (or never): the run must end inside TRMNL's 5 s
function slowNtfy(delays) {
  global.fetch = (url, opts = {}) => new Promise((resolve, reject) => {
    const kind = opts.method === 'HEAD' ? 'head' : url.endsWith('/v1/account') ? 'account' : 'poll';
    const body = kind === 'account' ? JSON.stringify({ subscriptions: [{ topic: 'alerts' }] })
      : JSON.stringify(ev(1, { attachment: { name: 'a.jpg', type: 'image/jpeg', url: 'https://ntfy.sh/file/a.jpg' } })) + '\n';
    const timer = delays[kind] === undefined ? null
      : setTimeout(() => resolve({ status: 200, headers: new Map([['content-type', 'image/jpeg'], ['content-length', '1000']]), text: async () => body }), delays[kind]);
    opts.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(opts.signal.reason); });
  });
}

test('deadline: account, poll and image checks together stay under 4.5 s', async () => {
  slowNtfy({ account: 1500, poll: 2300 }); // image checks never answer
  let started = Date.now();
  const data = await run({ use_subscriptions: 'true', access_token: SECRET, show_images: 'true' });
  assert.ok(Date.now() - started < 4500, `took ${Date.now() - started} ms`);
  assert.ok(data.success);
  assert.equal(data.messages[0].image, '');
  slowNtfy({ account: 10 }); // the poll never answers
  started = Date.now();
  assert.equal((await run({ use_subscriptions: 'true', access_token: SECRET })).code, 'TIMEOUT');
  assert.ok(Date.now() - started < 4500, `took ${Date.now() - started} ms`);
});
