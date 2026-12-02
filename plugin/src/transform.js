// TRMNL serverless (Node): shows recent ntfy notifications from one or more topics.
// Runs inside TRMNL and talks only to the ntfy server the user set; the token goes nowhere else.
// No packages, only the global fetch. The token and authenticated URLs never appear in the returned data or errors.

const DEADLINE_MS = 4000; // TRMNL stops a run after 5 s
const DEFAULT_SERVER = 'https://ntfy.sh';
const UA = 'trmnl-ntfy-plugin'; // a named agent: Cloudflare in front of a server may refuse anonymous ones
const MAX_TOPICS = 10;
const MAX_MESSAGES = 20;
const MAX_TITLE_CHARS = 120;
const MAX_TEXT_CHARS = 500;
const MAX_READ_CHARS = 2 * 1024 * 1024;
const MAX_LINK_CHARS = 500;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // larger images are left out: the screen renderer has to download them
const MAX_IMAGE_CHECKS = 6;
const TOPIC_RE = /^[-_A-Za-z0-9]{1,64}$/;
const KEEP_PREVIOUS = new Set(['TIMEOUT', 'CONNECTION', 'UNEXPECTED_ERROR', 'RATE_LIMITED']);

class NtfyError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

const truthy = (v) => ['yes', 'true', '1', 'on'].includes(String(v).toLowerCase());

function toInt(value, fallback, low, high) {
  const n = Math.trunc(parseFloat(value));
  return Number.isNaN(n) ? fallback : Math.max(low, Math.min(n, high));
}

function settings(values) {
  let url = String(values.server_url || '').trim().replace(/\/+$/, '') || DEFAULT_SERVER;
  if (!url.includes('://')) url = 'https://' + url;
  let parts;
  try {
    parts = new URL(url);
  } catch (_) {
    parts = null;
  }
  // multi_string may arrive as a list or as one comma-separated string
  const raw = Array.isArray(values.topics) ? values.topics.join(',') : String(values.topics || '');
  const topics = [...new Set(raw.split(/[\s,]+/).filter(Boolean))];
  const s = {
    url, host: parts ? parts.hostname : '', topics,
    token: String(values.access_token || '').trim(),
    fromAccount: truthy(values.use_subscriptions),
    minPriority: toInt(values.min_priority, 1, 1, 5),
    hours: toInt(values.expiry_hours, 24, 0, 24 * 30), // 0: no limit, all the server still keeps
    max: toInt(values.max_messages, 6, 1, MAX_MESSAGES),
    showTopics: truthy(values.show_topics),
    emoji: truthy(values.show_emoji),
    hideRead: truthy(values.hide_read),
    images: !['no', 'false', '0', 'off'].includes(String(values.show_images ?? true).toLowerCase()),
  };
  if (!parts || !['http:', 'https:'].includes(parts.protocol) || !parts.hostname || parts.username || parts.password ||
      parts.search || parts.hash) {
    throw new NtfyError('INVALID', 'The server address must look like https://ntfy.example.com and contain no login.');
  }
  // one spelling of the address (lower-case host, no default port), so it matches the subscriptions' base_url
  s.url = (parts.origin + parts.pathname).replace(/\/+$/, '');
  if (s.fromAccount) {
    s.topics = []; // filled from the account; entered topics are ignored
    if (!s.token) throw new NtfyError('INVALID', 'Enter an access token to use the topics your account subscribes to.');
  } else if (!s.topics.length) {
    throw new NtfyError('INVALID', 'Enter at least one topic in the plugin settings.');
  }
  if (s.topics.length > MAX_TOPICS || !s.topics.every((t) => TOPIC_RE.test(t))) {
    throw new NtfyError('INVALID', `Topics are up to ${MAX_TOPICS} names of letters, digits, - and _, one per entry.`);
  }
  if (s.token && parts.protocol !== 'https:') throw new NtfyError('INVALID', 'Use an https:// address when you set a token.');
  return s;
}

function timeoutError(e) {
  return e && (e.name === 'TimeoutError' || e.name === 'AbortError');
}

// One GET to the user's ntfy server with the token; redirects are not followed (the token must not travel on)
async function get(s, path, accept, ms) {
  const headers = { Accept: accept, 'User-Agent': UA };
  if (s.token) headers.Authorization = 'Bearer ' + s.token;
  let response;
  try {
    response = await fetch(s.url + path, { headers, redirect: 'manual', signal: AbortSignal.timeout(Math.max(100, ms)) });
  } catch (e) {
    if (timeoutError(e)) throw new NtfyError('TIMEOUT', 'The ntfy server took too long to answer.');
    throw new NtfyError('CONNECTION', 'Could not connect to the ntfy server. Check the address.');
  }
  if (response.status !== 200) {
    throw new NtfyError(`HTTP_${response.status || 302}`, `The ntfy server answered with status ${response.status}.`);
  }
  try {
    return (await response.text()).slice(0, MAX_READ_CHARS);
  } catch (e) {
    if (timeoutError(e)) throw new NtfyError('TIMEOUT', 'The ntfy server took too long to answer.');
    throw new NtfyError('CONNECTION', 'Could not connect to the ntfy server. Check the address.');
  }
}

// A subscription's base_url spelled as settings() spells the server address; null when absent or not a URL
function normalBase(value) {
  if (!value) return null;
  try {
    const u = new URL(String(value));
    return (u.origin + u.pathname).replace(/\/+$/, '');
  } catch (_) {
    return '';
  }
}

// The topics the account subscribes to on this server (GET /v1/account, synced from the web app).
// Only the topic names are kept: the answer also lists the account's tokens, which are dropped at once.
async function accountTopics(s, ms) {
  let account;
  try {
    account = JSON.parse(await get(s, '/v1/account', 'application/json', ms));
  } catch (e) {
    if (e instanceof NtfyError) throw e;
    throw new NtfyError('PROTOCOL', 'The server gave an unexpected answer. Is the address an ntfy server?');
  }
  const topics = [];
  const subs = account && typeof account === 'object' && Array.isArray(account.subscriptions) ? account.subscriptions : [];
  for (const sub of subs) {
    if (!sub || typeof sub !== 'object') continue;
    const base = normalBase(sub.base_url) ?? s.url;
    const topic = String(sub.topic || '');
    if (base === s.url && TOPIC_RE.test(topic) && !topics.includes(topic)) topics.push(topic);
  }
  if (!topics.length) {
    throw new NtfyError('NO_TOPICS', 'This account subscribes to no topics on this server. Enter topics in the plugin settings.');
  }
  return topics.slice(0, MAX_TOPICS);
}

// GET <server>/<topics>/json?poll=1&since=<N>h; the raw NDJSON text
function fetchMessages(s, ms) {
  let query = `poll=1&since=${s.hours ? s.hours + 'h' : 'all'}`;
  if (s.minPriority > 1) {
    const levels = [];
    for (let p = s.minPriority; p <= 5; p++) levels.push(p);
    query += '&priority=' + levels.join(',');
  }
  return get(s, `/${s.topics.join(',')}/json?${query}`, 'application/x-ndjson', ms);
}

const KEEP_SYMBOLS = new Set(['°', '©', '®', '™', '№']); // degree, (c), (R), TM, No.
const DROP_CHARS = new Set(['️', '︎', '‍', '⃣']); // emoji variation selectors, joiner, keycap
const SYMBOL = /^[\p{So}\p{Sk}\p{Cs}\p{Co}]$/u;
const MD_LINK = /!?\[([^\]]*)\]\([^)]*\)/g;
const MD_IMAGE = /!\[([^\]]*)\]\([^)]*\)/g;
const MD_MARKS = /(\*\*|__|~~|`)/g;
const MD_EMPHASIS = /(?<![\p{L}\p{N}_*])([*_])(?=\S)(.+?)(?<=\S)\1(?![\p{L}\p{N}_*])/gu; // *a* or _a_, not snake_case
const MD_LINE = /^[ \t]{0,3}(#{1,6}[ \t]+|>[ \t]?)/gm;
const MD_HEADING = /^[ \t]{0,3}#{1,6}[ \t]+(.+?)[ \t#]*$/gm;
const IMAGE_EXT = /\.(jpe?g|png|gif|webp|bmp)$/i;
const URL_IN_TEXT = /https?:\/\/[^\s<>"'\])]+/;

// E-ink has no emoji font: they print as boxes
function noEmoji(text, keep = false) {
  let out = '';
  for (const ch of text) {
    if (!keep && (DROP_CHARS.has(ch) || (ch.codePointAt(0) > 0x7f && SYMBOL.test(ch) && !KEEP_SYMBOLS.has(ch)))) continue;
    out += ch;
  }
  const lines = out.replace(/\r\n/g, '\n').split('\n').map((l) => l.replace(/[ \t]+/g, ' ').trimEnd());
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// Text without Markdown marks, for titles and rows
function plain(text, keep = false) {
  const t = text.replace(MD_LINK, '$1').replace(MD_MARKS, '').replace(MD_EMPHASIS, '$2').replace(MD_LINE, '');
  return noEmoji(t, keep).split('\n').map((l) => l.trim()).join('\n');
}

// Markdown the screen may render: no images (they would load from the web, and tell the sender when the screen
// refreshed), headings as bold lines. Any "![" left after the inline images (reference images, escaped brackets) loses
// its "!", so it can only become a link. The template escapes it before markdown_to_html, so raw HTML stays text,
// and it turns any <img> that still gets through into text
function markdown(text, keep = false) {
  return noEmoji(text.replace(MD_IMAGE, '$1').replace(/!\[/g, '[').replace(MD_HEADING, '**$1**'), keep);
}

function cut(text, limit) {
  const chars = [...text];
  return chars.length <= limit ? text : chars.slice(0, limit - 1).join('').trimEnd() + '…';
}

const clean = (text, limit, keep = false) => cut(plain(String(text ?? ''), keep), limit);

// ntfy tags that name an emoji are shown in front of the title, as the ntfy apps do (a common subset of ntfy's list)
const TAG_EMOJI = {
  warning: '\u26a0\ufe0f', rotating_light: '\u{1f6a8}', white_check_mark: '\u2705', heavy_check_mark: '\u2714\ufe0f',
  x: '\u274c', no_entry: '\u26d4', no_entry_sign: '\u{1f6ab}', skull: '\u{1f480}', fire: '\u{1f525}', boom: '\u{1f4a5}',
  tada: '\u{1f389}', partying_face: '\u{1f973}', '+1': '\u{1f44d}', thumbsup: '\u{1f44d}', '-1': '\u{1f44e}',
  thumbsdown: '\u{1f44e}', loudspeaker: '\u{1f4e2}', bell: '\u{1f514}', triangular_flag_on_post: '\u{1f6a9}',
  computer: '\u{1f4bb}', desktop_computer: '\u{1f5a5}\ufe0f', cd: '\u{1f4bf}', floppy_disk: '\u{1f4be}',
  package: '\u{1f4e6}', rocket: '\u{1f680}', zap: '\u26a1', battery: '\u{1f50b}', electric_plug: '\u{1f50c}',
  house: '\u{1f3e0}', door: '\u{1f6aa}', lock: '\u{1f512}', unlock: '\u{1f513}', key: '\u{1f511}',
  camera: '\u{1f4f7}', video_camera: '\u{1f4f9}', calendar: '\u{1f4c5}', alarm_clock: '\u23f0', hourglass: '\u231b',
  thermometer: '\u{1f321}\ufe0f', sunny: '\u2600\ufe0f', cloud: '\u2601\ufe0f', umbrella: '\u2614', snowflake: '\u2744\ufe0f',
  droplet: '\u{1f4a7}', email: '\u{1f4e7}', envelope: '\u2709\ufe0f', phone: '\u260e\ufe0f', iphone: '\u{1f4f1}',
  page_facing_up: '\u{1f4c4}', memo: '\u{1f4dd}', chart_with_upwards_trend: '\u{1f4c8}', moneybag: '\u{1f4b0}',
  shopping_cart: '\u{1f6d2}', car: '\u{1f697}', bike: '\u{1f6b2}', dog: '\u{1f415}', cat: '\u{1f408}', heart: '\u2764\ufe0f',
  star: '\u2b50', bulb: '\u{1f4a1}', wrench: '\u{1f527}', hammer: '\u{1f528}', gear: '\u2699\ufe0f', mag: '\u{1f50d}',
  information_source: '\u2139\ufe0f', question: '\u2753', exclamation: '\u2757', bangbang: '\u203c\ufe0f',
  green_circle: '\u{1f7e2}', yellow_circle: '\u{1f7e1}', red_circle: '\u{1f534}', large_blue_circle: '\u{1f535}',
  facepalm: '\u{1f926}', smile: '\u{1f604}', cry: '\u{1f622}', robot: '\u{1f916}', ghost: '\u{1f47b}',
};

function tagEmoji(tags) {
  return (Array.isArray(tags) ? tags : []).map((t) => TAG_EMOJI[String(t).toLowerCase()] || '').join('');
}

// URL of an image attachment the screen can load itself: ntfy serves /file/<id> without a login
// (the random id is the protection), and an attached link is public anyway. Expired or non-https ones are left out.
function image(event, s, now) {
  const att = event.attachment;
  if (!s.images || !att || typeof att !== 'object') return '';
  const url = String(att.url || '');
  let path = '';
  try {
    path = new URL(url).pathname;
  } catch (_) { /* not a URL */ }
  const isImage = String(att.type || '').startsWith('image/') || IMAGE_EXT.test(String(att.name || '')) || IMAGE_EXT.test(path);
  const expires = parseInt(att.expires, 10);
  const size = parseInt(att.size, 10);
  if (!isImage || (expires && expires < now) || size > MAX_IMAGE_BYTES || !url.startsWith('https://') || url.length > 1000) {
    return '';
  }
  return url;
}

// What the QR code opens, and where it came from: the click action ("click"), else the first view action ("action"), else
// the first web link in the text ("text"). The screen gives a QR code its own block only for the first two, which the sender
// set on purpose; a link that merely occurs in the text gets the small link mark in its row
function linked(event) {
  let l = String(event.click || '').trim();
  let source = 'click';
  if (!l) {
    for (const a of Array.isArray(event.actions) ? event.actions : []) {
      if (a && a.action === 'view' && a.url) {
        l = String(a.url).trim();
        source = 'action';
        break;
      }
    }
  }
  if (!l) {
    const found = String(event.message || '').match(URL_IN_TEXT);
    l = found ? found[0].replace(/[.,;:!?]+$/, '') : '';
    source = 'text';
  }
  return l.length > 0 && l.length <= MAX_LINK_CHARS ? { link: l, link_source: source } : { link: '', link_source: '' };
}
function link(event) {
  return linked(event).link;
}

// HEAD without any login: the screen loads the image itself, so it must answer 200 with an image and not be huge
async function imageOk(url, ms) {
  try {
    const r = await fetch(url, { method: 'HEAD', headers: { 'User-Agent': UA }, signal: AbortSignal.timeout(ms) });
    const size = parseInt(r.headers.get('content-length') || '0', 10) || 0;
    return r.status === 200 && String(r.headers.get('content-type') || '').startsWith('image/') && size <= MAX_IMAGE_BYTES;
  } catch (_) {
    return false;
  }
}

// Drops images that are gone (attachments expire, links break) or too large, checking the shown ones in parallel
async function checkImages(messages, leftMs, ok = imageOk) {
  const withImage = messages.filter((m) => m.image);
  const todo = withImage.slice(0, MAX_IMAGE_CHECKS);
  withImage.slice(MAX_IMAGE_CHECKS).forEach((m) => { m.image = ''; });
  if (!todo.length) return;
  if (leftMs <= 200) {
    todo.forEach((m) => { m.image = ''; });
    return;
  }
  const results = await Promise.all(todo.map((m) => ok(m.image, Math.min(1500, leftMs - 100))));
  todo.forEach((m, i) => { if (!results[i]) m.image = ''; });
}

// NDJSON lines -> messages: event message, inside the window, at the minimum priority.
// Urgent, then high (pinned), then the rest, newest first.
function parse(raw, s, now) {
  const cutoff = s.hours ? now - s.hours * 3600 : 0;
  const found = new Map();
  const attachments = {};
  const lines = raw.split(/\r?\n/);
  if (raw.trim() && !lines.some((l) => l.trimStart().startsWith('{'))) {
    throw new NtfyError('PROTOCOL', 'The server gave an unexpected answer. Is the address an ntfy server?');
  }
  for (const line of lines) {
    let event;
    try {
      event = JSON.parse(line);
    } catch (_) {
      continue;
    }
    if (!event || typeof event !== 'object' || Array.isArray(event)) continue;
    const key = String(event.sequence_id || event.id || found.size);
    if (event.event === 'message_delete') { // newer ntfy: the message was deleted
      found.delete(key);
      continue;
    }
    if (event.event === 'message_clear') { // newer ntfy: marked read (PUT /<topic>/<sequence_id>/read), on every device
      if (found.has(key)) found.get(key).read = true;
      continue;
    }
    if (event.event !== 'message') continue;
    const at = parseInt(event.time || 0, 10);
    const priority = parseInt(event.priority || 3, 10);
    if (Number.isNaN(at) || Number.isNaN(priority) || at < cutoff || priority < s.minPriority) continue;
    if (event.attachment && typeof event.attachment === 'object') attachments[String(event.id || '')] = event.attachment;
    found.delete(key); // an update (same sequence_id) replaces the old one and moves to its new time
    found.set(key, {
      id: String(event.id || ''), topic: String(event.topic || ''),
      title: clean(event.title, MAX_TITLE_CHARS, s.emoji), text: clean(event.message, MAX_TEXT_CHARS, s.emoji),
      markdown: event.content_type === 'text/markdown' ? cut(markdown(String(event.message || ''), s.emoji), MAX_TEXT_CHARS) : '',
      tag_emoji: s.emoji ? tagEmoji(event.tags) : '',
      priority: Math.max(1, Math.min(priority, 5)), pinned: priority >= 4, read: false, time: at,
      image: image(event, s, now), ...linked(event),
      sent_at: new Date(at * 1000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
    });
  }
  for (const m of found.values()) {
    const name = String((attachments[m.id] || {}).name || '');
    if (m.image && name && m.text === `You received a file: ${name}`) { // ntfy's text for a bare upload
      m.title = m.title || name;
      m.text = '';
      m.markdown = '';
    }
    if (!m.title && m.text) { // no title: the first line becomes the title, the rest the body
      const i = m.text.indexOf('\n');
      m.title = cut(i < 0 ? m.text : m.text.slice(0, i), MAX_TITLE_CHARS);
      m.text = i < 0 ? '' : m.text.slice(i + 1).trim();
      if (m.markdown) {
        const j = m.markdown.indexOf('\n');
        m.markdown = j < 0 ? '' : m.markdown.slice(j + 1).trim();
      }
    }
  }
  for (const [k, m] of found) {
    if (m.read) m.pinned = false; // a read urgent message no longer stays on top
    if (m.read && s.hideRead) found.delete(k);
  }
  for (const m of found.values()) { // tag emoji in front of the title (or alone when there is none), as in the ntfy apps
    if (m.tag_emoji) m.title = cut(m.title ? `${m.tag_emoji} ${m.title}` : m.tag_emoji, MAX_TITLE_CHARS);
    delete m.tag_emoji;
  }
  const unique = new Map(); // exact repeats (same topic, title and text) become one message with a count
  for (const m of [...found.values()].sort((a, b) => b.time - a.time)) {
    const same = JSON.stringify([m.topic, m.title, m.text]);
    if (unique.has(same)) unique.get(same).repeats += 1;
    else unique.set(same, { ...m, repeats: 1 });
  }
  const rank = (m) => (m.pinned ? -m.priority : 0);
  return [...unique.values()].sort((a, b) => (b.pinned - a.pinned) || (rank(a) - rank(b)) || (b.time - a.time));
}

const titleCase = (code) => code.toLowerCase().split('_').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

async function run(input) {
  const started = Date.now();
  const left = () => DEADLINE_MS - (Date.now() - started);
  const trmnl = (input && input.trmnl) || {};
  const previous = trmnl.previous_merge_variables || {};
  const values = (trmnl.plugin_settings || {}).custom_fields_values || {};
  let code;
  let text;
  try {
    const s = settings(values);
    if (s.fromAccount) s.topics = await accountTopics(s, DEADLINE_MS / 2);
    const messages = parse(await fetchMessages(s, left()), s, Date.now() / 1000);
    const shown = messages.slice(0, s.max).map((m) => {
      const { time, topic, ...rest } = m; // topic names can be secret: only with Show Topic Names
      return s.showTopics ? { ...rest, topic } : rest;
    });
    await checkImages(shown, left());
    return {
      data: {
        success: true, state: shown.length ? 'ok' : 'empty', show_topics: s.showTopics,
        topics: s.showTopics ? s.topics : [], topic_count: s.topics.length, hours: s.hours,
        total: messages.length, messages: shown, ms: Date.now() - started,
      },
    };
  } catch (e) {
    if (e instanceof NtfyError) {
      code = e.code;
      text = e.message;
    } else {
      code = 'UNEXPECTED_ERROR';
      text = 'Something went wrong while reading notifications.';
    }
  }
  if (code === 'HTTP_401' || code === 'HTTP_403') {
    code = 'AUTH_FAILED';
    text = 'Access denied. Check the access token and the topic permissions.';
  } else if (code === 'HTTP_404') {
    code = 'NOT_FOUND';
    text = 'No ntfy server found at this address.';
  } else if (code === 'HTTP_429') {
    code = 'RATE_LIMITED';
    text = 'The ntfy server asks to slow down. Try a longer refresh interval.';
  } else if (/^HTTP_3\d\d$/.test(code)) {
    code = 'REDIRECT';
    text = /^\s*http:\/\//i.test(String(values.server_url || ''))
      ? 'The server redirects elsewhere. Use its https:// address.'
      : 'The server redirects elsewhere. Enter the address it redirects to.';
  } else if (code.startsWith('HTTP_')) {
    text = `The ntfy server answered with an error (${code.slice(5)}).`;
  }
  const previousData = previous.data || {};
  if (KEEP_PREVIOUS.has(code) && previousData.success) {
    return { ...previous, data: { ...previousData, stale_reason: code } };
  }
  return { data: { success: false, state: 'error', code, error: titleCase(code), message: text } };
}

// For the tests (node --test); TRMNL only calls run()
if (typeof module !== 'undefined') {
  module.exports = { run, settings, parse, link, linked, image, checkImages, imageOk, accountTopics, NtfyError, MAX_IMAGE_CHECKS };
}
