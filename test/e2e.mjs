// Drives the built app in a real browser with a simulated Anthropic API. Usage: node test/e2e.mjs <output dir>
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFileSync, writeFileSync } from 'node:fs';
import assert from 'node:assert/strict';
const { chromium, devices } = createRequire(import.meta.url)('playwright');
const out = process.argv[2] || '.';
const types = { html: 'text/html', js: 'text/javascript', css: 'text/css', json: 'application/json', png: 'image/png', webmanifest: 'application/manifest+json' };
const server = createServer((q, r) => {
  const f = q.url.split('?')[0].replace(/^\/app\//, '') || 'index.html';
  try { const b = readFileSync(`docs/${f}`); r.writeHead(200, { 'content-type': types[f.split('.').pop()] }); r.end(b); } catch { r.writeHead(404); r.end(); }
}).listen(Number(process.argv[3] || 8123));
const T = 15000;
const url = `http://localhost:${process.argv[3] || 8123}/app/`;
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices['iPad Pro 11 landscape'], defaultBrowserType: undefined, acceptDownloads: true });
const hits = { 'Genesis 24': [67, 67, 'Isaac loves Rebekah and is comforted after his mother’s death.'], 'Genesis 29': [18, 20, 'Jacob loves Rachel and serves seven years for her.'], '1 Samuel 1': [4, 8, 'Elkanah gives Hannah a double portion because he loves her.'], 'Song of Solomon 4': [9, 10, 'The bridegroom tells his bride she has ravished his heart.'], 'Hosea 3': [1, 3, 'Hosea is told to love his wife again and buys her back.'] };
const ramble = 'So um I am thinking about how the Bible can help someone in the work place, you know, and any passage that gives specific instructions. '.repeat(20).trim();
const brief = 'Find passages that give instructions a business professional could act on at work, such as honesty, diligence or dealing with a boss.';
const reviews = []; let reviewDown = false;
const briefs = new Set(); let briefDown = false;
let seen = [], delay = 15, badKey = false, refuse = '';
const errors = [];
ctx.setDefaultTimeout(T);
await ctx.route('https://api.anthropic.com/**', async (route) => {
  const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*, x-api-key', 'access-control-expose-headers': '*' };
  if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 200, headers: cors });
  if (badKey) return route.fulfill({ status: 401, headers: cors, json: { type: 'error', error: { type: 'authentication_error', message: 'invalid x-api-key' } } });
  const body = route.request().postDataJSON();
  const ref = /reference="([^"]+)"/.exec(body.messages[0].content)?.[1];
  await new Promise((r) => setTimeout(r, delay));
  if (ref) { seen.push(ref); if (seen.length === 300) return route.abort().catch(() => {}); }
  const cand = /<candidates>\n([\s\S]*)\n<\/candidates>/.exec(body.messages[0].content)?.[1];
  if (cand) {
    reviews.push(body);
    if (reviewDown) return route.fulfill({ status: 500, headers: cors, json: { type: 'error', error: { type: 'api_error', message: 'x' } } });
    const id = (r) => Number(new RegExp(`^(\\d+)\\. ${r}`, 'm').exec(cand)[1]);
    const picks = [['1 Samuel 1', 'Speaking up'], ['Genesis 29', 'Agreeing terms'], ['Genesis 24', 'Speaking up'], ['Genesis 24', 'Speaking up'], ['Hosea 3', 'Agreeing terms']].map(([r, group]) => ({ id: id(r), group, description: `Chosen: ${r}.` }));
    const ev = (type, d) => `event: ${type}\ndata: ${JSON.stringify({ type, ...d })}\n\n`;
    const text = JSON.stringify({ picks: [{ id: 999, group: 'x', description: 'x' }, ...picks] });
    return route.fulfill({ headers: { ...cors, 'content-type': 'text/event-stream' }, body:
      ev('message_start', { message: { id: 'r', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, usage: { input_tokens: 20000, output_tokens: 1 } } }) +
      ev('content_block_start', { index: 0, content_block: { type: 'text', text: '' } }) + ev('content_block_delta', { index: 0, delta: { type: 'text_delta', text } }) + ev('content_block_stop', { index: 0 }) +
      ev('message_delta', { delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 3000 } }) + ev('message_stop', {}) });
  }
  const words = /<reader_words>\n([\s\S]*)\n<\/reader_words>/.exec(body.messages[0].content)?.[1];
  if (words) {
    assert.equal(body.model, 'claude-sonnet-5-6');
    if (briefDown) return route.abort();
    return route.fulfill({ headers: cors, json: { id: 'b', type: 'message', role: 'assistant', model: body.model, stop_reason: 'end_turn', usage: { input_tokens: 400, output_tokens: 200 },
      content: [{ type: 'text', text: JSON.stringify({ title: 'Guidance for professionals at work', brief }) }] } });
  }
  if (ref) assert.equal(body.model, 'claude-haiku-5-5');
  if (ref) briefs.add(/<looking_for>\n([\s\S]*)\n<\/looking_for>/.exec(body.messages[0].content)[1]);
  const h = hits[ref];
  await route.fulfill({ headers: cors, json: { id: 'm', type: 'message', role: 'assistant', model: body.model, stop_reason: ref && ref === refuse ? 'refusal' : 'end_turn', usage: { input_tokens: 1400, output_tokens: 120 },
    content: [{ type: 'text', text: JSON.stringify({ matches: h ? [{ start_verse: h[0], end_verse: h[1], description: h[2] }] : [] }) }] } }).catch(() => {});
});
const watch = (p) => { p.on('pageerror', (e) => errors.push(String(e))); p.on('console', (m) => m.type() === 'error' && !/ERR_FAILED|401|status of 500/.test(m.text()) && errors.push(m.text())); return p; };
let page = watch(await ctx.newPage());
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
await page.goto(url);
await page.waitForSelector('#view-settings:not([hidden])');
badKey = true; await page.fill('#key', 'sk-bad'); await page.click('#save-key');
await page.waitForFunction(() => /Not saved/.test(document.getElementById('key-status').textContent));
badKey = false; await page.fill('#key', 'sk-test'); await page.click('#save-key');
await page.waitForFunction(() => /It works/.test(document.getElementById('key-status').textContent));
await shot('1-settings');
await page.click('#new'); await page.fill('#theme', ramble);
console.log('estimate:', await page.textContent('#estimate')); await shot('2-search');
await page.click('#go'); await page.waitForSelector('#view-review:not([hidden])'); assert.equal(seen.length, 0, 'nothing searched before approval'); await shot('2b-review');
await page.click('#back'); assert.equal(await page.inputValue('#theme'), ramble); await page.click('#go'); await page.waitForSelector('#view-review:not([hidden])');
await page.getByLabel('Every match').check();
await page.fill('#brief', `${brief} Include parables.`); await page.click('text=Start search');
await page.waitForFunction(() => parseInt(document.getElementById('count').textContent.replace(',', '')) > 350);
await shot('3-running');
await page.close();                                   // iPadOS closes the app mid-search
const before = seen.length;
page = watch(await ctx.newPage()); await page.goto(url);
await page.waitForSelector('#pdf:not([hidden])', { timeout: 60000 });
console.log('calls before close', before, 'total', seen.length);
assert.equal(new Set(seen).size, 1189); assert.ok(seen.length < 1189 + 60, 'should not start again from the beginning');
assert.equal(await page.locator('article').count(), 5); assert.deepEqual([...briefs], [`${brief} Include parables.`], 'every chapter gets the approved brief, not the ramble');
await shot('4-results');
await page.evaluate(() => { navigator.canShare = () => false; });
const save = async (n) => { const [d] = await Promise.all([page.waitForEvent('download'), page.click('#pdf')]); console.log(d.suggestedFilename()); await d.saveAs(`${out}/${n}.pdf`); };
await save('results');
// Narrow an existing list: only one more request, nothing is read again
const readBefore = seen.length;
await page.evaluate(() => { document.getElementById('narrow').open = true; });
await page.fill('#notes', 'Leave out prayers to God.'); await page.fill('#narrow-limit', '3'); await shot('4b-narrow'); await page.click('#narrow-form button');
await page.waitForSelector('#results h2');
assert.equal(seen.length, readBefore); assert.equal(reviews.length, 1);
assert.match(reviews[0].messages[0].content, /Leave out prayers[\s\S]*at most 3 passages/);
assert.deepEqual(await page.locator('#results h2, #results h3').allTextContents(), ['Speaking up', 'Genesis 24:67', '1 Samuel 1:4–8', 'Agreeing terms', 'Genesis 29:18–20']);
await shot('4c-chosen'); assert.equal(await page.locator('blockquote:visible').count(), 0); await page.locator('.verses summary').first().click(); assert.match(await page.locator('blockquote:visible').textContent(), /he loved her/); await save('chosen');
await page.click('#toggle-all'); assert.equal(await page.locator('article').count(), 5); await page.click('#toggle-all'); assert.equal(await page.locator('article').count(), 3);
// Chosen books, a declined chapter, pause and continue
refuse = 'Ruth 2'; delay = 150;
await page.click('#new'); await page.fill('#theme', 'Ọlọ́run “provides” food'); await page.getByLabel('Choose books').check();
await page.getByLabel('Genesis').check(); await page.getByLabel('Ruth').check(); await shot('5-books');
briefDown = true; await page.click('#go'); await page.waitForSelector('#view-review:not([hidden])'); await page.getByLabel('Every match').check(); assert.match(await page.textContent('#review-note'), /could not be tidied/); assert.match(await page.inputValue('#brief'), /provides/);
await page.click('text=Start search'); await page.waitForTimeout(400); await page.click('#stop');
await page.waitForSelector('#resume:not([hidden])'); await page.click('#resume');
await page.waitForSelector('#retry:not([hidden])'); assert.match(await page.textContent('#notice'), /1 chapter could not be checked: Ruth 2/);
await save('declined'); refuse = ''; await page.click('#retry'); await page.waitForFunction(() => document.getElementById('retry').hidden && !document.getElementById('pdf').hidden);
// New search with a limit: a failed review keeps everything found and can be tried again
await page.click('#new'); await page.fill('#theme', 'love'); briefDown = false; delay = 5; reviewDown = true;
await page.getByLabel('Choose books').check(); for (const b of ['Genesis', 'Hosea']) await page.getByLabel(b, { exact: true }).check(); await page.getByLabel('1 Samuel').check();
await page.click('#go'); await page.waitForSelector('#view-review:not([hidden])'); await page.getByLabel('Best 40').check(); await page.click('text=Start search');
await page.waitForSelector('#notice:not([hidden])', { timeout: 30000 }); assert.match(await page.textContent('#notice'), /could not be chosen/); assert.ok(await page.locator('article').count() >= 4);
reviewDown = false; await page.click('#resume'); await page.waitForSelector('#results h2'); assert.equal(await page.locator('article').count(), 4);
await page.click('#again'); await page.waitForSelector('#view-review:not([hidden])'); assert.equal(await page.inputValue('#brief'), brief);
// Offline start
await page.waitForFunction(() => navigator.serviceWorker.controller); server.close(); server.closeAllConnections();
await page.reload(); await page.waitForSelector('#history li'); assert.equal(await page.locator('#history li').count(), 3);
await page.setViewportSize({ width: 390, height: 844 }); await page.emulateMedia({ colorScheme: 'dark' });
await page.locator('#history button').nth(2).click(); await shot('6-narrow-dark');
assert.deepEqual(errors, []);
await browser.close(); console.log('ALL PASSED');
