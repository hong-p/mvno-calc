const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const app = require('../app.js');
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
