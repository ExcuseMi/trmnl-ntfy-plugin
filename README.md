# TRMNL ntfy Notifications

Shows recent [ntfy](https://ntfy.sh) notifications on your TRMNL, from ntfy.sh or your own server, from one or more topics.

## How it works

`plugin/src/transform.js` (Node, only the global `fetch`) runs inside TRMNL and calls
`GET <server>/<topic1>,<topic2>/json?poll=1&since=<N>h` (plus `priority=` when a minimum is set). It keeps `message` events and puts priority 4 and 5 on top, then the rest, newest first.
An access token goes only from TRMNL to your ntfy server; it never appears in the data or errors. Redirects are not followed (the error says to use the https:// address).

- Every message up to Maximum Messages is rendered; the Framework's Overflow engine shows the rows that fit and adds "+N more" (the host's own counter text is only half translated in some locales, so a small scoped script rewrites it). Wide views use two columns when one is not enough, portrait and half vertical one; the quadrant shows the latest plus "+N more". Fewer messages get larger type and more lines; one message fills the view.
- Urgent (5) and high (4) are on top and marked with an icon: a red box with "!" and a yellow box with a warning triangle on colour screens (Frame, 4-colour OG; the urgent title is red too), solid black and a bare triangle on grey screens. Low (1-2) gets an arrow down. A message read in an ntfy app (`read`) is shown quieter: a check, normal weight, grey on 16-grey screens. Empty: "No notifications in the last N h".
- A message without a title shows its first line as the title. Emoji are removed unless Show Emoji is on (off by default: 1-bit screens draw them as grey shapes); with it on, tags that name an emoji (`warning`, `tada`) go in front of the title, as in the ntfy apps.
- Markdown messages (`Markdown: yes`) are rendered: escaped first, then `markdown_to_html`, so raw HTML stays text. Markdown images (inline or reference) become their alt text or a plain link, and any `<img>` left after rendering is shown as text, so a message never makes the screen load a picture from the web. The framework's `data-clamp` keeps only plain text, so Markdown rows are trimmed by a small scoped script that keeps the markup.
- Updated and deleted messages (`sequence_id`) are followed.
- Pictures and links: the first message with an image attachment (Show Images, on by default), else the first with a link its sender set (`click` or a `view` action; `link_source` in the data, a link that only occurs in the text is `text` and gets just the link mark), is shown large with its picture or a QR code of the link, wherever it is in the list; the other messages stay beside it in their order (titles there may take two lines; with a QR code, half horizontal lists them in two columns and half vertical puts the code beside its text, so the list gets most of the view). Other rows show a thumbnail or a link mark. ntfy serves `/file/<id>` without a login, so the screen loads it directly.
- Frame (2560 x 1440): TRMNL serves it at pixel ratio 1 with the md size class, so every Framework size is the OG's on a screen three times as wide. A small script draws it as the X is drawn: 1280 x 720 at 2x with the lg size class. It acts only while the Frame is served that way, so it turns itself off once TRMNL fixes it.
- Topic names are hidden unless Show Topic Names is on (then each row has a line above its title with the topic and the time, so the title keeps the full width); when off they are not even in the screen data.
- On a timeout or connection error the last good screen stays.

## Setup

Server address (empty means ntfy.sh), an access token for protected topics (web app, Account, Access tokens; works on ntfy.sh with a free account too; best a user with read access only), and topics (one per entry, or all topics the token's account subscribes to on that server: `GET /v1/account`, only the topic names are read). Optional: show topic names, hide read messages, show emoji, show images, minimum priority, hide after hours, maximum messages, time format.

## Tests

```bash
node --test plugin/test/*.test.js         # serverless code against a fake ntfy
cd plugin && trmnlp test && trmnlp lint   # every view and case, snapshots
node scripts/render.mjs <outdir> [case]   # mock renders on OG, X and Frame, in grey
mkdir plugin/tests/shots && (cd plugin && trmnlp test)   # also keeps colour pictures (Frame, 4-colour OG) there
```

## Icon

`assets/icon.svg` and the title bar icon use the ntfy logo from [binwiederhier/ntfy](https://github.com/binwiederhier/ntfy) (`web/src/img/ntfy.svg`, Apache License 2.0). Modified: recoloured (white on a teal gradient for the icon, black in the title bar) and resized. The plugin's own code is MIT; see `LICENSE`.
