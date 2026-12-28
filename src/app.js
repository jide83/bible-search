import Anthropic from '@anthropic-ai/sdk';
import { ChapterError, MODEL, buildBriefRequest, buildRequest, buildReviewRequest, cost, flatten, readBrief, readReview, reference, results, reviewCost, runJob, shortTitle, shownResults } from './core.js';
import { allJobs, deleteJob, saveJob } from './store.js';
import { makePdf } from './pdf.js';

const $ = (id) => document.getElementById(id);
const el = (tag, text, cls) => { const n = document.createElement(tag); if (text != null) n.textContent = text; if (cls) n.className = cls; return n; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = 'bible-search-key';
const getKey = () => localStorage.getItem(KEY) || '';

let books, chapters, jobs = [];
let shown = null;      // job on screen
let run = null;        // { job, controller, choosing } while a search is going
let showAll = false;   // show everything found instead of the chosen list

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
const showJob = (job) => {
  shown = job; showAll = false;
  $('narrow').open = !job.picks && !job.needsPick && !left(job) && results(job, chapters).length > 60;
  $('notes').value = job.notes || '';
  $('narrow-limit').value = job.limit || 40;
  show('job'); renderJob(true);
};

function renderHistory() {
  $('no-history').hidden = jobs.length > 0;
  $('history').replaceChildren(...jobs.map((job) => {
    const b = el('button');
    const n = shownResults(job, chapters).length;
    const state = run?.job === job ? (run.choosing ? 'Choosing' : 'Searching') : left(job) || job.needsPick ? 'Paused' : new Date(job.created).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
    b.append(el('b', job.title), el('small', `${n} ${job.picks ? 'chosen' : 'found'} · ${state}`));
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
  const total = results(job, chapters).length;
  const found = shownResults(job, chapters, showAll);
  const choosing = going && run.choosing;
  $('job-theme').textContent = job.title;
  $('job-brief').textContent = job.theme;
  $('job-brief').hidden = job.theme === job.title;
  const spent = cost(job.usage) + (job.reviewSpent || 0);
  $('job-meta').textContent = `${job.picks ? `${job.picks.length} chosen from ${total.toLocaleString()} found` : plural(total, 'passage')} · ${job.scope} · cost so far $${spent.toFixed(spent < 0.1 ? 3 : 2)}`;
  const read = job.chapters.length - left(job);
  $('progress').hidden = !left(job) && !choosing;
  $('fill').style.width = `${(read / job.chapters.length) * 100}%`;
  $('bar').setAttribute('aria-valuemax', job.chapters.length);
  $('bar').setAttribute('aria-valuenow', read);
  $('count').textContent = `${read.toLocaleString()} of ${job.chapters.length.toLocaleString()} chapters`;
  $('now').textContent = choosing ? `· comparing ${total.toLocaleString()} passages to choose the strongest ${job.limit}. This can take a minute or two.` : going ? (job.last ? `· just read ${job.last}` : '') : '· paused';
  $('awake').textContent = !going ? '' : lock ? 'Keep this app on screen while it searches. If you leave, it picks up where it stopped when you return.'
    : 'Keep this app open and the screen on while it searches. If it is interrupted, it picks up where it stopped.';

  const m = missed(job);
  const note = job.error || (m.length && !left(job)
    ? `${plural(m.length, 'chapter')} could not be checked: ${m.map((i) => `${chapters[i].book} ${chapters[i].chapter}`).join(', ')}.` : '');
  $('notice').hidden = !note || going;
  $('notice').textContent = note;
  $('stop').hidden = !going;
  $('resume').hidden = going || !(left(job) || job.needsPick);
  $('resume').textContent = left(job) ? 'Continue' : 'Choose the strongest';
  $('resume').disabled = !!run;
  $('retry').hidden = going || !!left(job) || !m.length;
  $('retry').disabled = !!run;
  $('pdf').hidden = !checked(job) || going;
  $('delete').hidden = $('again').hidden = going;
  $('toggle-all').hidden = going || !job.picks;
  $('toggle-all').textContent = showAll ? `Show the ${job.picks?.length} chosen` : `Show all ${total.toLocaleString()} found`;
  $('narrow').hidden = going || !!left(job) || job.needsPick || total < 2;
  $('narrow-title').textContent = job.picks ? 'Choose again' : 'Narrow this down';
  $('narrow-form').querySelector('button').disabled = !!run;
  $('narrow-cost').textContent = `about ${pickCents(total).join('–')}¢`;

  const sig = `${job.id}:${found.length}:${!left(job)}:${job.pickedAt}:${showAll}`;
  if (!full && sig === drawn) return;
  drawn = sig;
  if (!found.length) {
    $('results').replaceChildren(el('p', left(job) ? 'Passages will appear here as they are found.' : 'No passages matched. Try describing it more broadly.', 'muted'));
    return;
  }
  let last = null;
  $('results').replaceChildren(...found.flatMap(({ ch, m, group }) => {
    const a = el('article');
    const q = el('blockquote');
    ch.verses.slice(m.s - 1, m.e).forEach((v, i) => {
      if (!v) return;
      if (m.e > m.s) q.append(el('sup', m.s + i));
      q.append(`${v} `);
    });
    const more = el('details', null, 'verses');
    more.append(el('summary', 'Read the passage'), q);
    a.append(el('h3', reference(ch, m)), el('p', m.d), more);
    if (!group || group === last) return [a];
    last = group;
    return [el('h2', group), a];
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

// About 90 tokens for each candidate, plus thinking and the written list.
const pickCents = (n) => {
  const low = (n * 70 + 900) * 2e-4 + 2, high = (n * 100 + 900) * 2e-4 + 9;
  return [Math.round(low), Math.round(high)];
};

async function choose(job, api, controller) {
  const found = results(job, chapters);
  if (!found.length) { job.needsPick = false; return; }
  run.choosing = true;
  await flush(job);
  renderJob(); renderHistory();
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await api.messages.stream(buildReviewRequest(job, found), { signal: controller.signal, maxRetries: 2, timeout: 600_000 }).finalMessage();
      job.reviewSpent = (job.reviewSpent || 0) + reviewCost(res.usage);
      job.picks = readReview(res, found, job.limit);
      job.pickedAt = Date.now();
      job.needsPick = false;
      showAll = false;
      return;
    } catch (err) {
      if (controller.signal.aborted) return;
      const c = classify(err);
      if (attempt < 2 && c.kind !== 'fatal') { await sleep(c.wait || 3000); continue; }
      job.error = `Every chapter was read, but the strongest passages could not be chosen. ${err instanceof ChapterError || c.kind === 'chapter' ? 'Try again.' : c.message} Everything found is listed below.`;
      return;
    }
  }
}

async function start(job) {
  if (run) return;
  const key = getKey();
  if (!key) { show('settings'); $('key-status').textContent = 'Add your API key first. Your search is saved under Past searches.'; return; }
  const controller = new AbortController();
  run = { job, controller };
  job.error = ''; job.running = true;
  renderJob();  // before any waiting, so the paused controls never flash up
  await flush(job);
  await keepAwake();
  renderJob(); renderHistory();
  const api = client(key);
  const end = await runJob({
    job, chapters, classify, sleep, signal: controller.signal,
    call: (req) => api.messages.create(req, { signal: controller.signal }),
    onProgress: (i) => { job.last = `${chapters[i].book} ${chapters[i].chapter}`; saveSoon(job); draw(); },
  });
  if (end.error) job.error = end.error;
  else if (end === 'finished' && job.needsPick) await choose(job, api, controller);
  run = null;
  job.running = false;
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
  const [low, high] = cents(list);
  $('estimate').textContent = `${plural(list.length, 'chapter')} · ` + (high < 2 ? 'under 2¢' : `about ${Math.max(1, low)}–${high}¢`);
}
// Measured from the text itself; thinking and answers vary, so show a range.
function cents(list) {
  const chars = list.reduce((n, i) => n + JSON.stringify(buildRequest('', chapters[i])).length, 0);
  return [cost({ input: chars / 4, output: list.length * 80 }), cost({ input: chars / 3, output: list.length * 500 })].map((c) => Math.round(c * 100));
}

// ---------- Wiring ----------
$('new').onclick = () => { show('search'); $('theme').focus(); };
$('open-settings').onclick = () => show('settings');
$('form').oninput = estimate;
// Step 1: turn the reader's words into a brief they can check. Nothing is searched yet.
let draft = null;      // { words, list, label, spent }
const limitValue = () => Number(document.querySelector('input[name=limit]:checked').value);
function showReviewScope() {
  const { list, label } = draft, [lo, hi] = cents(list);
  const extra = limitValue() ? [3, Math.min(16, 5 + Math.round(list.length / 100))] : [0, 0];
  $('review-scope').textContent = `${label} · ${plural(list.length, 'chapter')} · about ${Math.max(1, lo) + extra[0]}–${Math.max(2, hi) + extra[1]}¢`;
}
$('limits').onchange = showReviewScope;
$('again').onclick = () => {
  const job = shown;
  draft = { words: job.words, list: job.chapters, label: job.scope, spent: 0 };
  $('theme').value = job.words || job.theme;
  $('title').value = job.title;
  $('brief').value = job.theme;
  $('review-note').textContent = 'Change the description, then search again. The earlier search is kept.';
  showReviewScope();
  show('review');
};
$('toggle-all').onclick = () => { showAll = !showAll; renderJob(true); };
$('narrow-form').onsubmit = (e) => {
  e.preventDefault();
  const n = Number($('narrow-limit').value);
  if (run || !(n >= 1)) return;
  Object.assign(shown, { limit: Math.round(n), notes: $('notes').value.trim(), needsPick: true });
  $('narrow').open = false;
  start(shown);
};
$('form').onsubmit = async (e) => {
  e.preventDefault();
  const words = $('theme').value.trim();
  const { list, label } = pick();
  if (!words || !list.length || $('go').disabled) return;
  const key = getKey();
  if (!key) { show('settings'); $('key-status').textContent = 'Add your API key first. Your words are still under New search.'; return; }
  const mine = draft = { words, list, label, spent: 0 };
  $('go').disabled = true;
  $('form-status').textContent = 'Reading your description…';
  let out, note = 'This is how your words were understood. Change anything that is not right.';
  try {
    const res = await client(key).messages.create(buildBriefRequest(words), { maxRetries: 2 });
    mine.spent = reviewCost(res.usage);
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
  showReviewScope();
  show('review');
};
$('back').onclick = () => show('search');
// Step 2: search with the approved brief.
$('review-form').onsubmit = async (e) => {
  e.preventDefault();
  const title = $('title').value.trim(), theme = $('brief').value.trim();
  if (!title || !theme || !draft) return;
  const { words, list, label, spent } = draft;
  draft = null;
  const job = { id: crypto.randomUUID(), created: Date.now(), title, theme, words, scope: label, chapters: list, done: {}, failed: {}, usage: { input: 0, output: 0 }, reviewSpent: spent, error: '', limit: limitValue(), needsPick: limitValue() > 0 };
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
$('retry').onclick = () => { shown.failed = {}; shown.needsPick = shown.limit > 0; start(shown); };
$('delete').onclick = async () => {
  const job = shown;
  if (!job || run?.job === job || !confirm('Delete this search and its results?')) return;
  jobs = jobs.filter((j) => j !== job);
  await deleteJob(job.id);
  show('search');
};
$('pdf').onclick = async () => {
  const file = makePdf(shown, chapters, shown.scope, showAll);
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
  const cut = jobs.find((j) => j.running && (left(j) || j.needsPick));  // the app was closed mid-search
  if (cut) { showJob(cut); start(cut); } else show(getKey() ? 'search' : 'settings');
})();
