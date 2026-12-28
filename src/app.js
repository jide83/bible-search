import Anthropic from '@anthropic-ai/sdk';
import { MODEL, buildBriefRequest, buildRequest, cost, flatten, readBrief, reference, results, runJob, shortTitle } from './core.js';
import { allJobs, deleteJob, saveJob } from './store.js';
import { makePdf } from './pdf.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = 'bible-search-key';
const getKey = () => localStorage.getItem(KEY) || '';

let books, chapters, jobs = [];
let shown = null;      // job on screen
let run = null;        // { job, controller } while a search is going

// ---------- API ----------
const client = (apiKey) => new Anthropic({ apiKey, dangerouslyAllowBrowser: true, maxRetries: 0, timeout: 90_000 });

function classify(err) {
  if (err instanceof Anthropic.AuthenticationError) return { kind: 'fatal', message: 'Anthropic did not accept the API key. Check it in Settings, then continue.' };
  if (err instanceof Anthropic.RateLimitError || err?.status === 529) {
    const s = Number(err.headers?.get?.('retry-after'));
    return { kind: 'rate', wait: s > 0 ? Math.min(s, 120) * 1000 : 0, message: 'Anthropic is limiting how fast your account can search. Wait a few minutes, then continue.' };
  }
  if (err instanceof Anthropic.APIConnectionError) return { kind: 'network', message: 'The connection was lost. Check your internet, then continue.' };
  if (err instanceof Anthropic.APIError && err.status >= 400 && err.status < 500) {
    return { kind: 'fatal', message: `Anthropic refused the request: ${err.error?.error?.message || err.message}` };
  }
  if (err instanceof Anthropic.APIError) return { kind: 'network', message: 'Anthropic’s service is having trouble. Wait a few minutes, then continue.' };
  return { kind: 'chapter', message: 'error' };
}

// ---------- Views ----------
function show(view) {
  for (const v of ['search', 'review', 'job', 'settings']) $(`view-${v}`).hidden = v !== view;
  if (view !== 'job') shown = null;
  if (view === 'settings') { $('key').value = getKey(); $('key-status').textContent = ''; }
  renderHistory();
  scrollTo(0, 0);
}
const showJob = (job) => { shown = job; show('job'); renderJob(true); };

function renderHistory() {
  $('no-history').hidden = jobs.length > 0;
  $('history').replaceChildren(...jobs.map((job) => {
    const b = el('button');
    const n = results(job, chapters).length;
    const state = run?.job === job ? 'Searching' : left(job) ? 'Paused' : new Date(job.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    b.append(el('b', job.title), el('small', `${n} found · ${state}`));
    b.setAttribute('aria-current', String(shown === job));
    b.onclick = () => showJob(job);
    const li = el('li'); li.append(b); return li;
  }));
}

const checked = (job) => Object.keys(job.done).length;
const missed = (job) => Object.keys(job.failed);
const left = (job) => job.chapters.length - checked(job) - missed(job).length;
const plural = (n, one, many = `${one}s`) => `${n.toLocaleString()} ${n === 1 ? one : many}`;

let drawn = '';
function renderJob(full) {
  const job = shown;
  if (!job) return;
  const going = run?.job === job;
  const found = results(job, chapters);
  $('job-theme').textContent = job.title;
  $('job-brief').textContent = job.theme;
  $('job-brief').hidden = job.theme === job.title;
  const spent = cost(job.usage);
  $('job-meta').textContent = `${plural(found.length, 'passage')} · ${job.scope} · cost so far $${spent.toFixed(spent < 0.1 ? 3 : 2)}`;
  const read = job.chapters.length - left(job);
  $('progress').hidden = !left(job);
  $('fill').style.width = `${(read / job.chapters.length) * 100}%`;
  $('bar').setAttribute('aria-valuemax', job.chapters.length);
  $('bar').setAttribute('aria-valuenow', read);
  $('count').textContent = `${read.toLocaleString()} of ${job.chapters.length.toLocaleString()} chapters`;
  $('now').textContent = going ? (job.last ? `· just read ${job.last}` : '') : '· paused';
  $('awake').textContent = !going ? '' : lock ? 'Keep this app on screen while it searches. If you leave, it picks up where it stopped when you return.'
    : 'Keep this app open and the screen on while it searches. If it is interrupted, it picks up where it stopped.';

  const m = missed(job);
  const note = job.error || (m.length && !left(job)
    ? `${plural(m.length, 'chapter')} could not be checked: ${m.map((i) => `${chapters[i].book} ${chapters[i].chapter}`).join(', ')}.` : '');
  $('notice').hidden = !note || going;
  $('notice').textContent = note;
  $('stop').hidden = !going;
  $('resume').hidden = going || !left(job);
  $('resume').disabled = !!run;
  $('retry').hidden = going || !!left(job) || !m.length;
  $('retry').disabled = !!run;
  $('pdf').hidden = !checked(job) || going;
  $('delete').hidden = going;

  const sig = `${job.id}:${found.length}:${!left(job)}`;
  if (!full && sig === drawn) return;
  drawn = sig;
  if (!found.length) {
    $('results').replaceChildren(el('p', left(job) ? 'Passages will appear here as they are found.' : 'No passages matched. Try describing it more broadly.', 'muted'));
    return;
  }
  $('results').replaceChildren(...found.map(({ ch, m }) => {
    const a = el('article');
    const q = el('blockquote');
    ch.verses.slice(m.s - 1, m.e).forEach((v, i) => {
      if (!v) return;
      if (m.e > m.s) q.append(el('sup', m.s + i));
      q.append(`${v} `);
    });
    a.append(el('h3', reference(ch, m)), el('p', m.d, 'muted'), q);
    return a;
  }));
}

// ---------- Keeping the screen on ----------
let lock = null;
async function keepAwake() {
  if (!run || lock || document.visibilityState !== 'visible') return;
  try {
    lock = await navigator.wakeLock.request('screen');
    lock.addEventListener('release', () => { lock = null; });
    if (!run) lock.release();
  } catch { lock = null; }
}

// ---------- Running ----------
let saveTimer = null;
const saveSoon = (job) => { saveTimer ??= setTimeout(() => flush(job), 400); };
async function flush(job) {
  clearTimeout(saveTimer); saveTimer = null;
  if (!jobs.includes(job)) return;
  try { await saveJob(job); } catch { job.error = 'This device could not save the search. Check that it has free storage.'; }
}

let drawing = false;
function draw() {
  if (drawing) return;
  drawing = true;
  setTimeout(() => { drawing = false; renderJob(); renderHistory(); }, 200);
}

async function start(job) {
  if (run) return;
  const key = getKey();
  if (!key) { show('settings'); $('key-status').textContent = 'Add your API key first. Your search is saved under Past searches.'; return; }
  const controller = new AbortController();
  run = { job, controller };
  job.error = ''; job.running = true;
  await flush(job);
  await keepAwake();
  renderJob(); renderHistory();
  const api = client(key);
  const end = await runJob({
    job, chapters, classify, sleep, signal: controller.signal,
    call: (req) => api.messages.create(req, { signal: controller.signal }),
    onProgress: (i) => { job.last = `${chapters[i].book} ${chapters[i].chapter}`; saveSoon(job); draw(); },
  });
  run = null;
  job.running = false;
  if (end.error) job.error = end.error;
  lock?.release();
  await flush(job);
  renderJob(true); renderHistory();
}

// ---------- Search form ----------
const scopeValue = () => document.querySelector('input[name=scope]:checked').value;
function pick() {
  const v = scopeValue();
  const chosen = new Set([...document.querySelectorAll('#books input:checked')].map((i) => Number(i.value)));
  const inScope = { all: () => true, ot: (b) => b < 39, nt: (b) => b >= 39, books: (b) => chosen.has(b) }[v];
  const list = chapters.flatMap((c, i) => (inScope(c.bi) ? [i] : []));
  const names = [...chosen].sort((a, b) => a - b).map((b) => books[b].name);
  const label = { all: 'Whole Bible', ot: 'Old Testament', nt: 'New Testament', books: names.length > 4 ? `${names.length} books` : names.join(', ') }[v];
  return { list, label };
}
function estimate() {
  $('books').hidden = scopeValue() !== 'books';
  const { list } = pick();
  $('go').disabled = !list.length;
  if (!list.length) { $('estimate').textContent = 'Choose at least one book'; return; }
  // Measured from the text itself; thinking and answers vary, so show a range.
  const chars = list.reduce((n, i) => n + JSON.stringify(buildRequest('', chapters[i])).length, 0);
  const low = cost({ input: chars / 4, output: list.length * 80 }), high = cost({ input: chars / 3, output: list.length * 500 });
  $('estimate').textContent = `${plural(list.length, 'chapter')} · ` +
    (high < 0.02 ? 'under 2¢' : `about ${Math.max(1, Math.round(low * 100))}–${Math.round(high * 100)}¢`);
}

// ---------- Wiring ----------
$('new').onclick = () => { show('search'); $('theme').focus(); };
$('open-settings').onclick = () => show('settings');
$('form').oninput = estimate;
// Step 1: turn the reader's words into a brief they can check. Nothing is searched yet.
let draft = null;      // { words, list, label, usage }
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const words = $('theme').value.trim();
  const { list, label } = pick();
  if (!words || !list.length || $('go').disabled) return;
  const key = getKey();
  if (!key) { show('settings'); $('key-status').textContent = 'Add your API key first. Your words are still under New search.'; return; }
  const mine = draft = { words, list, label, usage: { input: 0, output: 0 } };
  $('go').disabled = true;
  $('form-status').textContent = 'Reading your description…';
  let out, note = 'This is how your words were understood. Change anything that is not right.';
  try {
    const res = await client(key).messages.create(buildBriefRequest(words), { maxRetries: 2 });
    mine.usage = { input: res.usage.input_tokens, output: res.usage.output_tokens };
    out = readBrief(res);
  } catch (err) {
    const c = classify(err);
    if (c.kind === 'fatal') { $('form-status').textContent = c.message; $('go').disabled = false; return; }
    out = { title: shortTitle(words), brief: words };
    note = 'Your words could not be tidied up just now, so they are shown as you gave them. You can edit them or search as they are.';
  }
  $('go').disabled = false;
  $('form-status').textContent = '';
  if (draft !== mine || $('view-search').hidden) return;  // the reader has moved on
  $('title').value = out.title;
  $('brief').value = out.brief;
  $('review-note').textContent = note;
  $('review-scope').textContent = `${label} · ${$('estimate').textContent}`;
  show('review');
};
$('back').onclick = () => show('search');
// Step 2: search with the approved brief.
$('review-form').onsubmit = async (e) => {
  e.preventDefault();
  const title = $('title').value.trim(), theme = $('brief').value.trim();
  if (!title || !theme || !draft) return;
  const { words, list, label, usage } = draft;
  draft = null;
  const job = { id: crypto.randomUUID(), created: Date.now(), title, theme, words, scope: label, chapters: list, done: {}, failed: {}, usage, error: '' };
  if (run) job.error = 'Another search is running. Continue this one when it finishes.';
  jobs.unshift(job);
  await flush(job);
  $('theme').value = '';
  navigator.storage?.persist?.();
  showJob(job);
  start(job);
};
$('stop').onclick = () => run?.controller.abort();
$('resume').onclick = () => start(shown);
$('retry').onclick = () => { shown.failed = {}; start(shown); };
$('delete').onclick = async () => {
  const job = shown;
  if (!job || run?.job === job || !confirm('Delete this search and its results?')) return;
  jobs = jobs.filter((j) => j !== job);
  await deleteJob(job.id);
  show('search');
};
$('pdf').onclick = async () => {
  const file = makePdf(shown, chapters, shown.scope);
  // A Home Screen app has no downloads list, so iPad uses the share sheet (Save to Files, Mail, Print).
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; } catch (err) { if (err.name === 'AbortError') return; }
  }
  const a = el('a'); a.href = URL.createObjectURL(file); a.download = file.name;
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
};
$('key-form').onsubmit = async (e) => {
  e.preventDefault();
  const key = $('key').value.trim();
  if (!key) return;
  $('save-key').disabled = true;
  $('key-status').textContent = 'Testing…';
  try {
    await client(key).messages.create({ model: MODEL, max_tokens: 16, messages: [{ role: 'user', content: 'Hi' }] });
    localStorage.setItem(KEY, key);
    $('key-status').textContent = 'Key saved. It works.';
  } catch (err) {
    const c = classify(err);
    if (c.kind === 'fatal') $('key-status').textContent = `Not saved. ${c.message.replace(' Check it in Settings, then continue.', ' Check that you copied all of it.')}`;
    else { localStorage.setItem(KEY, key); $('key-status').textContent = 'Key saved, but it could not be tested right now.'; }
  }
  $('save-key').disabled = false;
};
$('remove-key').onclick = () => { localStorage.removeItem(KEY); $('key').value = ''; $('key-status').textContent = 'Key removed from this device.'; };
document.addEventListener('visibilitychange', () => { if (run) { if (document.hidden) flush(run.job); else keepAwake(); } });

(async () => {
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  try {
    books = await (await fetch('bible.json')).json();
    jobs = await allJobs();
  } catch {
    document.querySelector('main').replaceChildren(el('p', 'The app could not load. Connect to the internet and open it again.'));
    return;
  }
  chapters = flatten(books);
  $('books').append(...books.map((b, i) => {
    const l = el('label'), n = el('input');
    n.type = 'checkbox'; n.value = i; l.append(n, el('span', b.name)); return l;
  }));
  estimate();
  const cut = jobs.find((j) => j.running && left(j));  // the app was closed mid-search
  if (cut) { showJob(cut); start(cut); } else show(getKey() ? 'search' : 'settings');
})();
