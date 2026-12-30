const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = require('../app.js');
const ads = require('../ads.js');
const config = require('../config.js');
const repo = path.join(__dirname, '..');

test('six-month example: totals before, at and after the promotion boundary', () => {
  const { a, b } = app.COMPARE_CASE_SIX_MONTHS;
  const expected = [[1, 5000, 15000], [6, 30000, 90000], [7, 55000, 105000],
    [11, 155000, 165000], [12, 180000, 180000], [13, 205000, 195000], [24, 480000, 360000]];
  for (const [months, aTotal, bTotal] of expected) {
    assert.equal(app.periodCumulative(a, months), aTotal);
    assert.equal(app.lifetimeCumulative(b, months), bTotal);
  }
  const result = app.compareRatePlans({ a, b });
  assert.equal(result.breakEven, 13);
  assert.equal(result.rows[0].winner, 'tie');
  assert.equal(result.rows[1].bTotal - result.rows[1].aTotal, -120000);
});

test('one-off SIM and monthly bundle loss have different effects', () => {
  const example = app.COMPARE_CASE_SIX_MONTHS;
  const sim = app.compareRatePlans({ a: { ...example.a, usimWon: 5500 }, b: example.b });
  assert.equal(sim.breakEven, 12);
  assert.equal(sim.rows[0].aTotal, 185500);
  assert.equal(sim.series[10].a, 160500);
  const bundle = app.compareRatePlans({ a: { ...example.a, bundleLoss: 3000 }, b: example.b });
  assert.equal(bundle.breakEven, 10);
  assert.equal(bundle.series[8].a, 132000);
  assert.equal(bundle.series[9].a, 160000);
  assert.equal(bundle.rows[0].aTotal, 216000);
  const both = app.compareRatePlans({ a: { ...example.a, usimWon: 5500, bundleLoss: 3000 }, b: example.b });
  assert.equal(both.rows[0].aTotal, 221500);
  assert.equal(both.rows[1].aTotal, 557500);
  assert.equal(both.rows[1].aTotal - both.rows[1].bTotal, 197500);
  const sameCosts = app.compareRatePlans({ a: { ...example.a, usimWon: 5500, bundleLoss: 3000 },
    b: { ...example.b, usimWon: 5500, bundleLoss: 3000 } });
  assert.equal(sameCosts.breakEven, 13);
});

test('rendered static totals agree with the existing calculation core', () => {
  const html = fs.readFileSync(path.join(repo, 'breakeven.html'), 'utf8');
  const { a, b } = app.COMPARE_CASE_SIX_MONTHS;
  const rows = [...html.matchAll(/<tr><th scope="row">(\d+)개월<\/th><td>([\d,]+)원<\/td><td>([\d,]+)원<\/td><\/tr>/g)];
  assert.equal(rows.length, 3);
  for (const [, month, aText, bText] of rows) {
    assert.equal(Number(aText.replaceAll(',', '')), app.periodCumulative(a, Number(month)));
    assert.equal(Number(bText.replaceAll(',', '')), app.lifetimeCumulative(b, Number(month)));
  }
});

test('navigation, static metadata and original sitemap paths survive', () => {
  const html = fs.readFileSync(path.join(repo, 'breakeven.html'), 'utf8');
  assert.match(html, /href="\.\/#case-six-months"/);
  assert.match(html, /<link rel="canonical" href="https:\/\/hong-p.github.io\/mvno-calc\/breakeven.html">/);
  assert.match(html, /가상 사례/);
  for (const match of html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)) JSON.parse(match[1]);
  for (const page of ['index.html', 'about.html', 'privacy.html']) {
    assert.match(fs.readFileSync(path.join(repo, page), 'utf8'), /href="breakeven.html"/);
  }
  for (const match of html.matchAll(/href="([^"#]+)(?:#[^"]*)?"/g)) {
    if (!/^https?:/.test(match[1])) assert.ok(fs.existsSync(path.join(repo, match[1])), match[1]);
  }
  const sitemap = fs.readFileSync(path.join(repo, 'sitemap.xml'), 'utf8');
  for (const suffix of ['', 'about.html', 'privacy.html', 'breakeven.html']) {
    assert.ok(sitemap.includes(`<loc>https://hong-p.github.io/mvno-calc/${suffix}</loc>`));
  }
});

test('breakeven.html and index.html wire AdSense meta, loader, config and shared ads.js', () => {
  const breakeven = fs.readFileSync(path.join(repo, 'breakeven.html'), 'utf8');
  const index = fs.readFileSync(path.join(repo, 'index.html'), 'utf8');
  const client = config.adsenseClient;

  assert.match(client, /^ca-pub-\d+$/);
  for (const html of [breakeven, index]) {
    assert.ok(html.includes(`<meta name="google-adsense-account" content="${client}">`));
    assert.ok(html.includes(`https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=${client}`));
    assert.ok(html.includes('<script src="config.js" defer></script>'));
    assert.ok(html.includes('<script src="ads.js" defer></script>'));
    assert.ok(html.indexOf('<script src="config.js" defer></script>') < html.indexOf('<script src="ads.js" defer></script>'));
  }
  assert.ok(index.indexOf('<script src="ads.js" defer></script>') < index.indexOf('<script src="app.js" defer></script>'));
  assert.ok(breakeven.includes('<div class="ad-slot" data-ad-position="inline" hidden></div>'));
  assert.ok(breakeven.includes('<div class="ad-slot" data-ad-position="bottom" hidden></div>'));
  assert.equal(config.adSlots.top, '7018650438');
  assert.equal(config.adSlots.inline, '8140160413');
  assert.equal(config.adSlots.bottom, '9261670396');
  const tabCompareStart = index.indexOf('<section id="tab-compare"');
  assert.ok(tabCompareStart >= 0, '#tab-compare exists');
  // Find matching closing </section> for #tab-compare accounting for nested <section> tags
  let depth = 0;
  let tabCompareEnd = -1;
  const tagRe = /<\/?section\b/g;
  tagRe.lastIndex = tabCompareStart;
  for (let m; (m = tagRe.exec(index)) !== null;) {
    depth += m[0].startsWith('</') ? -1 : 1;
    if (depth === 0) { tabCompareEnd = m.index; break; }
  }
  const bottomSlotPos = index.indexOf('<div class="ad-slot" data-ad-position="bottom" hidden></div>');
  assert.ok(tabCompareEnd > tabCompareStart, '#tab-compare closing tag found');
  assert.ok(bottomSlotPos > tabCompareEnd, 'index.html bottom ad slot should be outside hidden #tab-compare');
});

test('ads.js renderAdSlots hides empty slots and renders configured slots once', () => {
  function makeSlot(pos) {
    const attrs = { 'data-ad-position': pos };
    return {
      hidden: true,
      innerHTML: '',
      getAttribute(k) { return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null; },
      setAttribute(k, v) { attrs[k] = String(v); },
      removeAttribute(k) { delete attrs[k]; }
    };
  }

  const inlineEl = makeSlot('inline');
  const bottomEl = makeSlot('bottom');
  const doc = { querySelectorAll(sel) { return sel === '[data-ad-position]' ? [inlineEl, bottomEl] : []; } };
  const prevAds = globalThis.adsbygoogle;
  globalThis.adsbygoogle = [];

  try {
    // Empty slots stay hidden and never push
    const emptyCfg = { ...config, adSlots: { top: '', inline: '', bottom: '' } };
    assert.equal(ads.renderAdSlots(doc, emptyCfg), 0);
    assert.equal(inlineEl.hidden, true);
    assert.equal(bottomEl.hidden, true);
    assert.equal(globalThis.adsbygoogle.length, 0);

    // Configured slots render responsive ins and push once each
    assert.equal(ads.renderAdSlots(doc, config), 2);
    assert.equal(inlineEl.hidden, false);
    assert.equal(bottomEl.hidden, false);
    assert.match(inlineEl.innerHTML, /data-ad-slot="8140160413"/);
    assert.match(bottomEl.innerHTML, /data-ad-slot="9261670396"/);
    assert.equal(globalThis.adsbygoogle.length, 2);

    // Repeated call with same config is idempotent (no duplicate push)
    assert.equal(ads.renderAdSlots(doc, config), 0);
    assert.equal(globalThis.adsbygoogle.length, 2);

    // Disabling adsense hides and clears slots
    assert.equal(ads.renderAdSlots(doc, { ...config, adsenseEnabled: false }), 0);
    assert.equal(inlineEl.hidden, true);
    assert.equal(inlineEl.innerHTML, '');
    assert.equal(bottomEl.hidden, true);
  } finally {
    if (prevAds === undefined) delete globalThis.adsbygoogle;
    else globalThis.adsbygoogle = prevAds;
  }
});
