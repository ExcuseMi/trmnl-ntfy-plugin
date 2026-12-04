# Run: trmnlp test (from plugin/)
require 'json'
require 'base64'
require 'fileutils'

NOW = '2030-01-02T12:00:00Z'.freeze
FIELDS = { topics: 'alerts' }.freeze

def note(title, text, at: '2030-01-02T11:40:00Z', priority: 3, topic: 'alerts', markdown: '')
  { id: title + at, topic:, title:, text:, markdown:, priority:, pinned: priority >= 4, sent_at: at }
end

PHOTO_URI = "data:image/jpeg;base64,#{Base64.strict_encode64(File.binread(File.expand_path('../../assets/test-photo.jpg', __dir__)))}".freeze

def ntfy(messages, **extra)
  { data: { success: true, state: messages.empty? ? 'empty' : 'ok', show_topics: false, topics: [], topic_count: 1,
            hours: 24, total: messages.size, messages: }.merge(extra) }
end

def render_ntfy(view, data, **screen)
  trmnl.render(view:, now: NOW, data:, transform: false, custom_fields: FIELDS, **screen)
end

# The screens TRMNL draws a recipe on (trmnlp's 'a publishable recipe'): landscape and portrait
SCREENS = [{ device: 'og_png' }, { device: 'og_plus' }, { device: 'og_plus', orientation: :portrait },
           { device: 'v2' }, { device: 'v2', orientation: :portrait }].freeze
VIEWS = %w[full half_horizontal half_vertical quadrant].freeze

# Text the Framework clamped down to a stub ("Gu...") although the full text is longer: a squeezed box, which trmnlp's own
# clamped_with_room skips when the text shares a flex row (a title beside its time). Fewer than 8 visible characters.
SQUEEZED_SCRIPT = <<~'JS'.freeze
  [...document.querySelectorAll('.view [data-clamp-original]')].filter((el) => {
    const ellipsis = /(\.\.\.|…)$/;
    const original = el.getAttribute('data-clamp-original').trim();
    const raw = el.textContent.trim();
    const shown = raw.replace(ellipsis, '');
    return el.getClientRects().length && ellipsis.test(raw) && !ellipsis.test(original) &&
      shown.length < 8 && original.length >= 8;
  }).map((el) => `"${el.textContent.trim()}" of "${el.getAttribute('data-clamp-original').trim()}"`)
JS

MANY = [note('Disk almost full', 'Volume /srv/media is at 96 %. Clean up the downloads folder.', priority: 5),
        note('UPS on battery', 'Power cut detected, 41 minutes of runtime left.', at: '2030-01-02T10:00:00Z', priority: 4),
        note('Backup finished', 'Nightly backup took 42 minutes.', at: '2030-01-02T11:58:00Z', topic: 'backups'),
        note('Doorbell pressed', '', topic: 'home'),
        note('Washing machine done', 'Program Cotton 40 finished.', at: '2030-01-01T18:00:00Z', topic: 'home'),
        note('Certificate renewed', 'Valid until March 2, 2031.')].freeze
LONG = [note('A very long title that keeps going and going beyond one line of the screen', 'Lorem ipsum dolor sit amet. ' * 30, priority: 5),
        *MANY.drop(2)].freeze

TWELVE = (MANY + MANY.drop(2).map { |m| m.merge(id: "#{m[:id]}b", title: "#{m[:title]} again") } +
          [note('Router restarted', 'Uptime was 41 days.', at: '2030-01-01T09:00:00Z'), note('Mail queue empty', '', at: '2030-01-01T08:00:00Z')]).freeze
# rows the Overflow engine left on the screen (its own "And N more" label is an .item too)
def rows(screen) = screen.all('.item:not([data-overflow-label])').count

STATS = note('Stats for 2030-01-01 (UTC)', "Messages:\n- Successful: 10.2M\n- Rate limited, daily quota: 7.2M\n- Failed, other: 1.1M\nPush deliveries:\n- Firebase: 5.6M\n- UnifiedPush: 727.1k\nSubscribers:\n- Average: 153.3k\n- Peak: 160.3k",
             at: '2030-01-02T01:15:00Z').freeze

# Rendered type size: the computed font size times the screen's zoom (the TRMNL X is drawn zoomed)
FONT_PX = <<~'JS'.freeze
  ((selector) => {
    const el = [...document.querySelectorAll(selector)].find((e) => e.getClientRects().length);
    if (!el) return 0;
    const zoom = el.offsetHeight ? el.getBoundingClientRect().height / el.offsetHeight : 1;
    return parseFloat(getComputedStyle(el).fontSize) * zoom;
  })
JS
def font_px(screen, selector) = screen.evaluate("#{FONT_PX}(#{selector.to_json})")

RSpec.describe 'ntfy' do
  %w[full half_horizontal half_vertical quadrant].each do |view|
    { 'many' => ntfy(MANY, show_topics: true, topics: %w[alerts backups home], topic_count: 3, total: 14), 'long' => ntfy(LONG),
      'one' => ntfy([STATS]), 'two' => ntfy([STATS, MANY[3]]),
      'qr' => ntfy([note('Guest Wi-Fi', 'Scan to join the guest network.').merge(link: 'WIFI:T:WPA;S:guest;P:example;;'), *MANY.drop(2)], total: 9),
      'image' => ntfy([note('Front door', 'Motion at the front door.', priority: 4).merge(image: PHOTO_URI), *MANY.drop(2)], total: 9) }.each do |name, data|
      it "shows #{name} in #{view}" do
        screen = render_ntfy(view, data)
        expect(screen).to have_no_problems
        expect(screen).to have_no_overflow
        expect(screen).to match_snapshot
      end
    end

    it "shows the empty state in #{view}" do
      screen = render_ntfy(view, ntfy([], hours: 6))
      expect(screen).to have_text('No notifications')
      expect(screen).to have_text('in the last 6 h')
      expect(screen).to have_no_overflow
    end

    it "shows an error in #{view}" do
      error = { data: { success: false, state: 'error', code: 'AUTH_FAILED', error: 'Auth Failed', message: 'Access denied.' } }
      screen = render_ntfy(view, error)
      expect(screen).to have_css('.title', text: 'Auth Failed')
      expect(screen).to have_no_overflow
    end
  end

  it 'marks urgent and high, shows time and topic, counts the rest up to the maximum' do
    screen = render_ntfy('full', ntfy(MANY, show_topics: true, topics: %w[alerts backups home], topic_count: 3, total: 14))
    expect(screen).to have_css('[data-priority="urgent"] svg', count: 1)
    expect(screen).to have_css('[data-priority="high"] svg', count: 1)
    expect(screen).to have_no_css('[data-priority="low"]')
    expect(screen).to have_text('11:58')
    expect(screen).to have_text('backups')
    expect(screen.text.index('Disk almost full')).to be < screen.text.index('Backup finished')
  end

  it 'marks low priority, and colours only with Framework classes' do
    screen = render_ntfy('full', ntfy([note('Quiet', 'Low.', priority: 2), note('Loud', 'Urgent.', priority: 5), MANY[2]]))
    expect(screen).to have_css('[data-priority="low"] svg', count: 1)
    expect(screen).to have_css('[data-priority="urgent"].bg--red')
    expect(screen).to have_css('.title.text--red', text: 'Loud')
    Dir[File.expand_path('../src/*.liquid', __dir__)].each do |file|
      source = File.read(file)
      expect(source).not_to match(/<style|style=/), file
      expect(source).not_to match(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}]/), file
    end
  end

  it 'shows as many of 12 messages as fit, in columns on wide views, and counts the rest' do
    data = ntfy(TWELVE, total: 30)
    expect(TWELVE.size).to eq(12)
    [{ device: 'og_plus' }, { device: 'v2' }, { device: 'og_plus', orientation: :portrait }, { device: 'frame', palette: 'color-6a' }].each do |screen|
      VIEWS.first(3).each do |view|
        drawn = render_ntfy(view, data, **screen)
        where = "#{view} on #{screen}"
        shown = rows(drawn)
        expect(drawn.overflowing).to eq([]), where
        expect(drawn).to have_css('[data-priority="urgent"]'), where  # the urgent row is on the screen (its title may be cut)
        expect(shown).to be >= 2, where
        expect(drawn).to have_text("+#{12 - shown} more"), where if shown < 12  # counts up to Maximum Messages, not total
      end
    end
    expect(rows(render_ntfy('full', data, device: 'v2'))).to be > 6
    expect(rows(render_ntfy('full', data, device: 'og_plus'))).to be > 6
    expect(rows(render_ntfy('full', ntfy(MANY)))).to eq(6)
  end

  # Colour screens: the Frame (6 colours, and the md size class on 2560 px) and the 4-colour OG. With a folder
  # plugin/tests/shots (not in git) the pictures are kept there, because trmnlp build cannot set a palette's screen class.
  it 'prints red and yellow on colour screens and fits there' do
    shots = File.expand_path('shots', __dir__)
    cases = { 'many' => ntfy(MANY, show_topics: true, topics: %w[alerts backups home], topic_count: 3), 'twelve' => ntfy(TWELVE),
              'two' => ntfy([STATS, MANY[3]]), 'one' => ntfy([STATS]),
              'image' => ntfy([MANY[0], note('Front door', 'Motion.', priority: 4).merge(image: PHOTO_URI), *MANY.drop(2)]) }
    [{ device: 'frame', palette: 'color-6a' }, { device: 'og_bwry' }].each do |screen|
      cases.each do |name, data|
        VIEWS.each do |view|
          drawn = render_ntfy(view, data, **screen)
          where = "#{name} / #{view} / #{screen[:device]}"
          expect(drawn.overflowing).to eq([]), where
          expect(drawn.problems).to eq([]), where
          FileUtils.cp(drawn.png_path, File.join(shots, "#{name}-#{screen[:device]}-#{view}.png")) if Dir.exist?(shots) && (view == 'full' || name == 'twelve')
        end
      end
      drawn = render_ntfy('full', cases['many'], **screen)
      red = drawn.evaluate("getComputedStyle(document.querySelector('[data-priority=\"urgent\"]')).backgroundColor")
      yellow = drawn.evaluate("getComputedStyle(document.querySelector('[data-priority=\"high\"]')).backgroundColor")
      expect(red).to match(/rgb\((2\d\d|1[5-9]\d), [0-4]?\d, [0-4]?\d\)/), "#{screen[:device]}: #{red}"
      expect(yellow).to match(/rgb\((2\d\d), (2\d\d), \d{1,2}\)/), "#{screen[:device]}: #{yellow}"
    end
    gray = render_ntfy('full', cases['many'], device: 'og_plus')
    expect(gray.evaluate("getComputedStyle(document.querySelector('[data-priority=\"urgent\"]')).backgroundColor")).to eq('rgb(0, 0, 0)')
  end

  it 'shows a read message quieter: a check, no priority mark, no red' do
    read = note('Old alarm', 'Seen on the phone.', priority: 5).merge(read: true, pinned: false)
    screen = render_ntfy('full', ntfy([MANY[0], read, MANY[2]]), device: 'frame', palette: 'color-6a')
    expect(screen).to have_css('[data-read] [data-priority="read"] svg', count: 1)
    expect(screen).to have_css('[data-priority="urgent"]', count: 1)
    expect(screen).to have_css('[data-read] .title.font--regular', text: 'Old alarm')
    expect(screen).to have_no_css('[data-read] .text--red')
    expect(screen).to have_css('.title.text--red', text: 'Disk almost full')
  end

  it 'hides topic names unless asked' do
    screen = render_ntfy('full', ntfy(MANY.map { |m| m.merge(topic: nil) }, topic_count: 3))
    expect(screen).to have_no_text('backups')
  end

  it 'renders a Markdown message shown alone, with HTML left as text' do
    md = note('Disk', "Disk full on srv\n\none\ntwo <b>x</b>", markdown: "**Disk** full on `srv`\n\n- one\n- two <b>x</b>")
    screen = render_ntfy('full', ntfy([md]))
    expect(screen).to have_css('strong', text: 'Disk')
    expect(screen).to have_css('li', text: 'one')
    expect(screen).to have_text('<b>x</b>')
  end

  # transform.js already drops Markdown images; this is the template's own guard for any that get through
  it 'never loads a picture from Markdown' do
    md = note('Deploy', 'x', markdown: "![a](https://tracker.example/1.png) ![b][r]\n\n[r]: https://tracker.example/2.png")
    %w[full quadrant].each do |view|
      screen = render_ntfy(view, ntfy([md]))
      expect(screen.evaluate("document.querySelectorAll('img[src*=\"tracker\"]').length")).to eq(0), view
    end
  end

  it 'keeps the line breaks of a single message single' do
    one = note('Stats', "Messages:\n- one\n- two\n- three\n- four")
    screen = render_ntfy('half_horizontal', ntfy([one]))
    expect(screen).to have_text('- four')
  end

  it 'keeps Markdown in list rows and cuts them to their lines' do
    long = note('Deploy', 'x', markdown: "**web-01** is live on `v2.3.1`\n\n" + (1..30).map { |i| "- check #{i} passed" }.join("\n"))
    %w[full half_horizontal half_vertical].each do |view|
      screen = render_ntfy(view, ntfy([long, MANY[2]]))
      expect(screen).to have_css('strong', text: 'web-01')
      expect(screen).to have_css('code', text: 'v2.3.1')
      expect(screen).to have_no_text('check 30 passed')
      expect(screen).to have_no_overflow
    end
  end

  it 'gives a Markdown message the room that is left, and bullets inside a single message' do
    short = note('Deploy', 'x', markdown: "**web-01** is live\n\n" + (1..7).map { |i| "- check #{i} passed" }.join("\n") + "\n\nSee the [dashboard](https://x.example).")
    %w[full half_vertical].each do |view|
      screen = render_ntfy(view, ntfy([short, MANY[2]]))
      expect(screen).to have_text('check 7 passed'), view
      expect(screen).to have_text('See the dashboard'), view
      expect(screen).to have_no_overflow
    end
    screen = render_ntfy('quadrant', ntfy([short, MANY[2]]))
    expect(screen).to have_css('ul.pl--5 li', minimum: 1)
    expect(screen).to have_text('+1 more')
  end

  it 'counts the other messages in a quadrant with a picture' do
    screen = render_ntfy('quadrant', ntfy([note('Front door', 'Motion').merge(image: PHOTO_URI), *MANY.first(3)]))
    expect(screen).to have_text('+3 more')
  end

  it 'shows all six rows of the full view on the Frame, in two columns' do
    screen = render_ntfy('full', ntfy(MANY.first(6)), device: 'frame', palette: 'color-6a')
    expect(screen.all('[data-row-title]').size).to eq(6)
    expect(screen).to have_no_text('more')
    expect(screen).to have_no_overflow
  end

  it 'keeps the line breaks of one message' do
    screen = render_ntfy('full', ntfy([STATS]))
    expect(screen).to have_css('br')
    expect(screen).to have_text('Peak: 160.3k')
  end

  it 'shows a QR code for the link of the newest message' do
    screen = render_ntfy('full', ntfy([note('Docs', 'See the page').merge(link: 'https://example.com/docs'), MANY[2]]))
    expect(screen).to have_css('img[src^="data:image/svg+xml;base64,"]', visible: :all, minimum: 2)
    expect(screen).to have_text('See the page')
  end

  it 'fits every case in every view on every screen, landscape and portrait' do
    md_row = note('Deploy', 'x', markdown: "**web-01** is live on `v2.3.1`\n\n" + (1..30).map { |i| "- check #{i} passed" }.join("\n"))
    cases = { 'many' => ntfy(MANY, show_topics: true, topics: %w[alerts backups home], topic_count: 3, total: 14),
              'long' => ntfy(LONG), 'one' => ntfy([STATS]), 'two' => ntfy([STATS, MANY[3]]),
              'image' => ntfy([note('Front door', 'Motion.', priority: 4).merge(image: PHOTO_URI), *MANY.drop(2)], total: 9),
              'qr' => ntfy([note('Guest Wi-Fi', 'Scan to join.').merge(link: 'WIFI:T:WPA;S:guest;P:example;;'), *MANY.drop(2)]),
              'markdown row' => ntfy([md_row, MANY[2]]), 'empty' => ntfy([]),
              'error' => { data: { success: false, state: 'error', code: 'AUTH_FAILED', error: 'Auth Failed', message: 'Access denied.' } } }
    problems = []
    SCREENS.each do |screen|
      VIEWS.each do |view|
        cases.each do |name, data|
          drawn = render_ntfy(view, data, **screen)
          where = "#{name} / #{view} / #{screen[:device]} #{screen[:orientation] || :landscape}"
          problems << "#{where}: overflow #{drawn.overflowing.inspect}" unless drawn.overflowing.empty?
          problems << "#{where}: #{drawn.problems.inspect}" unless drawn.problems.empty?
          squeezed = drawn.evaluate(SQUEEZED_SCRIPT)
          problems << "#{where}: text cut to almost nothing #{squeezed.inspect}" unless squeezed.empty?
          touching = drawn.overlapping_text
          problems << "#{where}: overlapping text #{touching.inspect}" unless touching.empty?
        end
      end
    end
    expect(problems).to eq([])
  end

  it 'features the first message with a link when an urgent text alert is on top' do
    link = 'https://example.com/status?id=42'
    data = ntfy([MANY[0], MANY[1], note('Status page', 'Scan for the details.').merge(link:), *MANY.drop(2)])
    SCREENS.each do |screen|
      %w[full half_horizontal half_vertical].each do |view|
        drawn = render_ntfy(view, data, **screen)
        expect(drawn.qr_codes).to eq([link]), "#{view} on #{screen}"
        expect(drawn).to have_css('[data-priority="urgent"]'), "#{view} on #{screen}"
        expect(drawn.overflowing).to eq([]), "#{view} on #{screen}"
      end
    end
    full = render_ntfy('full', data)
    expect(full).to have_css('[data-priority="urgent"]')
    expect(full.text.index('Disk almost full')).to be < full.text.index('UPS on battery')
    expect(render_ntfy('quadrant', data).qr_codes).to eq([])  # one message fits there: the urgent one
  end

  # The owner's screen of 2026-12-02: 12 messages from two topics with long names, topic names shown, one message with a link
  def crowded(link_source)
    release = ->(n, at) { note("Example App 1.4.#{n} released", 'Released: update from the store, or wait for the automatic update tonight.', at:, topic: 'app-store-releases') }
    plain = ->(title, text) { note(title, text, topic: 'household-alerts-mixed') }
    ntfy([note('URGENT test', 'Priority 5, should bypass When and show first.', priority: 5, topic: 'household-alerts-mixed'),
          note('High priority', 'Priority 4', priority: 4, topic: 'household-alerts-mixed'),
          release.(4, '2030-01-02T11:47:00Z'), release.(3, '2030-01-02T10:53:00Z'), release.(2, '2030-01-02T10:42:00Z'), release.(1, '2030-01-02T10:09:00Z'),
          plain.('Long body', 'This is a long message body to see how the wrapping works, with a link at the end.').merge(link: 'https://example.com/docs/long-body', link_source:),
          plain.('Same text twice', 'Duplicate body').merge(repeats: 2), plain.('Multi line', "Line one\nLine two\nLine three"),
          plain.('Unicode', 'Café, naïve, Ærø, ß, Ünïcödé'), plain.('Nederlands', 'De vaatwasser is klaar. Vergeet de was niet.'),
          plain.('Last one', 'The twelfth message.')],
         show_topics: true, topics: %w[app-store-releases household-alerts-mixed], topic_count: 2)
  end

  it 'keeps titles readable with 12 messages, long topic names and a link' do
    %w[text click].each do |source|
      data = crowded(source)
      titles = data[:data][:messages].map { |m| m[:title] }
      [{ device: 'og_plus' }, { device: 'v2' }].each do |screen|
        drawn = render_ntfy('full', data, **screen)
        where = "link from #{source} on #{screen[:device]}"
        expect(drawn.overflowing).to eq([]), where
        expect(drawn.problems).to eq([]), where
        shown = drawn.all('[data-row-title]').map(&:text)
        expect(shown.size).to be >= 4, where
        shown.each { |title| expect(titles.include?(title) || title.length >= 12).to be(true), "#{where}: title cut to #{title.inspect}" }
        expect(drawn).to have_css('[data-kicker] .label--outline', minimum: 4), where  # the topic sits above the title
        expect(drawn).to have_no_text('And '), where  # the counter is "+N more", not the host's half-translated text
        # only a link the sender set (click, view action) gets the QR block; a link found in the text gets the mark in its row
        expect(drawn.qr_codes).to eq(source == 'click' ? ['https://example.com/docs/long-body'] : []), where
      end
    end
  end

  it 'prefers a picture over a link, and marks a row that has a link' do
    data = ntfy([MANY[0], note('Docs', 'Read more.').merge(link: 'https://example.com/docs'),
                 note('Front door', 'Motion.').merge(image: PHOTO_URI), MANY[2]])
    screen = render_ntfy('full', data)
    expect(screen.qr_codes).to eq([])
    expect(screen).to have_css('img.image--contain', count: 1)
    expect(screen).to have_css('[data-link] svg', count: 1)
  end

  it 'draws a QR code a phone can read, on every screen' do
    link = 'https://example.com/guest?code=1234'
    data = ntfy([note('Guest page', 'Scan to open.').merge(link:), MANY[2]])
    SCREENS.each do |screen|
      %w[full half_horizontal half_vertical quadrant].each do |view|
        expect(render_ntfy(view, data, **screen).qr_codes).to eq([link]), "#{view} on #{screen}"
      end
    end
  end

  # The Frame (2560 px) is served with the md size class, which gives it the OG's type; the plugin switches it to lg
  it 'renders the Frame with the TRMNL X sizes in every view' do
    frame = { device: 'frame', palette: 'color-6a' }
    data = ntfy(TWELVE, show_topics: true, topics: %w[alerts backups home], topic_count: 3)
    VIEWS.each do |view|
      on_x = render_ntfy(view, data, device: 'v2')
      drawn = render_ntfy(view, data, **frame)
      expect(drawn.evaluate("document.querySelector('.screen').className")).to include('screen--lg'), view
      ['.title_bar .title', '.item .title', '.item .label'].each do |part|
        expect(font_px(drawn, part)).to be >= font_px(on_x, part) * 0.95, "#{part} in #{view}"
      end
      expect(drawn.overflowing).to eq([]), view
      expect(drawn.problems).to eq([]), view
    end
    # one long message: the limiter cuts it in lg type
    VIEWS.each do |view|
      [ntfy([LONG[0]]), ntfy([STATS])].each do |one|
        drawn = render_ntfy(view, one, **frame)
        where = "#{one[:data][:messages][0][:title][0, 12]} in #{view}"
        expect(font_px(drawn, '.content')).to be >= 30, where
        expect(drawn.overflowing).to eq([]), where
        expect(drawn.problems).to eq([]), where
      end
    end
  end

  it 'gives the list the room in the half views when a QR code is featured' do
    link = 'https://example.com/guest?code=1234'
    data = ntfy([note('Guest page', 'Scan to open the guest page.').merge(link:), *TWELVE.first(11)])
    { { device: 'og_png' } => [5, 4], { device: 'og_plus' } => [5, 4], { device: 'v2' } => [6, 5] }.each do |screen, (wide, tall)|
      { 'half_horizontal' => wide, 'half_vertical' => tall }.each do |view, least|
        drawn = render_ntfy(view, data, **screen)
        where = "#{view} on #{screen[:device]}"
        expect(drawn.qr_codes).to eq([link]), where
        expect(rows(drawn)).to be >= least, where
        expect(drawn).to have_text("+#{11 - rows(drawn)} more"), where
        expect(drawn.overflowing).to eq([]), where
        expect(drawn.evaluate(SQUEEZED_SCRIPT)).to eq([]), where
        expect(drawn.overlapping_text).to eq([]), where
      end
    end
  end

  it 'shows long titles in the list beside a featured picture' do
    titles = ['Nightly backup of the media volume finished', 'Washing machine in the basement is done',
              'Certificate for the home server renewed', 'Garage door left open for ten minutes']
    data = ntfy([note('Front door', 'Motion.', priority: 4).merge(image: PHOTO_URI), *titles.map { |t| note(t, 'Short text.') }])
    [{ device: 'v2' }, { device: 'og_plus' }].each do |screen|
      %w[half_horizontal full].each do |view|
        drawn = render_ntfy(view, data, **screen)
        where = "#{view} on #{screen[:device]}"
        shown = drawn.all('[data-row-title]').map(&:text)
        expect(shown.size).to be >= 2, where
        shown.each { |title| expect(titles).to include(title), "#{where}: title cut to #{title.inspect}" }
        expect(drawn).to have_css('img.image--contain', count: 1), where
        expect(drawn.overflowing).to eq([]), where
      end
    end
  end

  it 'shows how many more in the quadrant' do
    expect(render_ntfy('quadrant', ntfy(MANY, total: 23))).to have_text('+5 more')  # up to Maximum Messages, not total
  end

  it 'never puts markup from a message on the screen' do
    screen = render_ntfy('full', ntfy([note('<b>x</b>', '<script>x()</script>')]))
    expect(screen).to have_text('<b>x</b>')
    expect(screen).to have_no_css('script', visible: :all)
    md = render_ntfy('full', ntfy([note('a', 'b', markdown: '<script>x()</script> **b**'), MANY[2]]))
    expect(md).to have_text('<script>x()</script>')
    expect(md.all('script', visible: :all).map(&:text).join).not_to include('x()')
  end
end
