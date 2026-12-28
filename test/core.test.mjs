import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRequest, flatten, readResponse, reference, results, runJob } from '../src/core.js';
const chapters = flatten(JSON.parse(readFileSync(new URL('../docs/bible.json', import.meta.url))));
const reply = (matches, extra = {}) => ({ stop_reason: 'end_turn', content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: JSON.stringify({ matches }) }], usage: { input_tokens: 10, output_tokens: 5 }, ...extra });
const mk = (n) => ({ theme: 't', chapters: [...Array(n).keys()], done: {}, failed: {}, usage: { input: 0, output: 0 } });
const base = (job, call, o = {}) => ({ job, chapters, call, classify: (e) => e, onProgress() {}, signal: new AbortController().signal, sleep: (ms) => new Promise((r) => setTimeout(r, Math.min(ms, 5))), ...o });

test('all 1,189 chapters are present and each request holds only its own chapter', () => {
  assert.equal(chapters.length, 1189);
  const r = JSON.stringify(buildRequest('love', chapters[28]));
  assert.match(r, /Genesis 29/); assert.match(r, /Jacob loved Rachel/); assert.doesNotMatch(r, /In the beginning God created/);
});
test('references that do not exist are dropped, order and duplicates fixed', () => {
  const ch = chapters[0]; // 31 verses
  const m = (s, e) => ({ start_verse: s, end_verse: e, description: 'x' });
  const out = readResponse(reply([m(5, 6), m(1, 1), m(5, 6), m(30, 32), m(0, 2), m(9, 3)]), ch);
  assert.deepEqual(out.map((x) => [x.s, x.e]), [[1, 1], [5, 6]]);
  assert.equal(reference(ch, out[1]), 'Genesis 1:5–6');
});
test('full run covers every chapter once, in Bible order', async () => {
  const job = mk(1189); let calls = 0, active = 0, peak = 0;
  const end = await runJob(base(job, async () => { calls++; peak = Math.max(peak, ++active); await new Promise((r) => setTimeout(r, Math.random() * 4)); active--; return reply([{ start_verse: 1, end_verse: 1, description: 'd' }]); }));
  assert.equal(end, 'finished'); assert.equal(calls, 1189); assert.ok(peak <= 16);
  assert.deepEqual(results(job, chapters).map((r) => r.ch), chapters);
  assert.equal(job.usage.input, 11890);
});
test('rate limits are waited out without losing chapters', async () => {
  const job = mk(60); let n = 0;
  const end = await runJob(base(job, async () => { if (++n > 20 && n < 30) throw { kind: 'rate', wait: 20, message: 'r' }; return reply([]); }));
  assert.equal(end, 'finished'); assert.equal(Object.keys(job.done).length, 60); assert.deepEqual(job.failed, {});
});
test('a bad key stops at once and keeps progress resumable', async () => {
  const job = mk(100); let n = 0;
  const end = await runJob(base(job, async () => { if (++n > 30) throw { kind: 'fatal', message: 'bad key' }; return reply([]); }));
  assert.equal(end.error, 'bad key'); assert.ok(n < 60); const kept = Object.keys(job.done).length; let more = 0;
  assert.equal(await runJob(base(job, async () => { more++; return reply([]); })), 'finished'); assert.equal(kept + more, 100);
});
test('declined and unreadable chapters are reported, not hidden', async () => {
  const job = mk(3);
  await runJob(base(job, async (r) => { const t = r.messages[0].content; if (t.includes('"Genesis 1"')) return reply([], { stop_reason: 'refusal' }); if (t.includes('"Genesis 2"')) return reply([], { stop_reason: 'max_tokens' }); return reply([]); }));
  assert.deepEqual(job.failed, { 0: 'declined', 1: 'incomplete' }); assert.deepEqual(Object.keys(job.done), ['2']);
});
