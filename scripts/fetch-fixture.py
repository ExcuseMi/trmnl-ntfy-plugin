#!/usr/bin/env python3
"""Saves a sanitized copy of a real ntfy topic as a test fixture (NDJSON), for tests, snapshots and renders.

Usage: NTFY_URL=https://ntfy.example.com NTFY_TOPIC=mytopic NTFY_TOKEN_FILE=~/.config/trmnl-ntfy/token \\
       python3 scripts/fetch-fixture.py plugin/test/fixtures/edge-cases.ndjson

The server address, topic and token never reach the file: the host becomes ntfy.example.com, the topic `test`,
ids and times stay (times are shifted in the tests). An image attachment is saved next to it as <name>.img.
"""
import json
import os
import pathlib
import sys
import urllib.parse
import urllib.request

url = os.environ['NTFY_URL'].rstrip('/')
topic = os.environ['NTFY_TOPIC']
token = pathlib.Path(os.path.expanduser(os.environ['NTFY_TOKEN_FILE'])).read_text().strip()
out = pathlib.Path(sys.argv[1])
host = urllib.parse.urlsplit(url).hostname
base = '.'.join(host.split('.')[-2:])  # the owner's domain: other subdomains of it in messages are scrubbed too
EXTRA = [w for w in os.environ.get('NTFY_SCRUB', '').split(',') if w]  # more private words (other topic names), -> 'private'
UA = 'trmnl-ntfy-plugin'  # Cloudflare in front of a server may refuse Python's default user agent

req = urllib.request.Request(f'{url}/{topic}/json?poll=1&since=all', headers={'Authorization': 'Bearer ' + token,
                                                                                  'User-Agent': UA})
with urllib.request.urlopen(req, timeout=15) as r:
    lines = [json.loads(line) for line in r.read().decode().splitlines() if line.strip()]


def scrub(value):
    if isinstance(value, str):
        value = value.replace(url, 'https://ntfy.example.com').replace(host, 'ntfy.example.com').replace(base, 'example.com')
        for word in EXTRA:
            value = value.replace(word, 'private')
        return value
    if isinstance(value, dict):  # the topic only in its own field: the name may also be an ordinary word in a message
        return {k: ('test' if k == 'topic' else scrub(v)) for k, v in value.items()}
    if isinstance(value, list):
        return [scrub(v) for v in value]
    return value


out.parent.mkdir(parents=True, exist_ok=True)
images = 0
for event in lines:
    att = event.get('attachment') or {}
    if str(att.get('type', '')).startswith('image/') and att.get('url', '').startswith(url) and not images:
        with urllib.request.urlopen(urllib.request.Request(att['url'], headers={'User-Agent': UA}), timeout=15) as r:  # /file/<id> needs no login
            out.with_suffix('.img').write_bytes(r.read(5 * 1024 * 1024))
        images += 1
out.write_text(''.join(json.dumps(scrub(e), ensure_ascii=False) + '\n' for e in lines))
text = out.read_text()
assert base not in text and token not in text and not any(w in text for w in EXTRA) and f'"topic": "{topic}"' not in text
print(f'{len(lines)} events, {images} image(s) -> {out}')
