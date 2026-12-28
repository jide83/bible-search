// Pure logic: no DOM, no network. Shared by the app and the tests.
export const MODEL = 'claude-haiku-5-5';
export const PRICE = { input: 0.10 / 1e6, output: 0.50 / 1e6 }; // USD per token

export const SYSTEM = `You help a Bible reader find passages. You are given one chapter of the Bible (American Standard Version) and a description of what the reader is looking for. Report the passages in this chapter that genuinely match the description.

Most chapters contain no match, and an empty list is the normal, correct answer for them. Never force a match. A few right passages are worth more than many doubtful ones.

- A passage matches only if the text of this chapter itself shows what the reader described, meeting every part of the description. Loose thematic links, symbolic readings, and things merely implied do not count, unless the reader asks for them.
- Use only what is written in this chapter. Do not rely on events told elsewhere.
- Give the tightest range of verses that contains the match. Report one continuous passage once, not verse by verse. Report separate instances separately.
- Describe each passage in one short, plain sentence that names who and what, such as "Jacob loves Rachel and serves seven years for her."`;

export const SCHEMA = {
  type: 'object',
  properties: {
    matches: {
      type: 'array',
      items: {
        type: 'object',
        properties: {
          start_verse: { type: 'integer' },
          end_verse: { type: 'integer' },
          description: { type: 'string' },
        },
        required: ['start_verse', 'end_verse', 'description'],
        additionalProperties: false,
      },
    },
  },
  required: ['matches'],
  additionalProperties: false,
};

export function flatten(books) {
  return books.flatMap((b, bi) =>
    b.chapters.map((verses, ci) => ({ book: b.name, bi, chapter: ci + 1, verses })));
}

export function buildRequest(theme, ch) {
  const text = ch.verses.map((v, i) => (v ? `${i + 1} ${v}` : '')).filter(Boolean).join('\n');
  return {
    model: MODEL,
    max_tokens: 8000,
    system: SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: SCHEMA } },
    messages: [{
      role: 'user',
      content: `<chapter reference="${ch.book} ${ch.chapter}">\n${text}\n</chapter>\n\n` +
        `<looking_for>\n${theme}\n</looking_for>`,
    }],
  };
}

export class ChapterError extends Error {}

/** Turn an API response into checked matches; every reference must exist in the chapter. */
export function readResponse(res, ch) {
  if (res.stop_reason === 'refusal') throw new ChapterError('declined');
  if (res.stop_reason !== 'end_turn') throw new ChapterError('incomplete');
  const text = res.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  let data;
  try { data = JSON.parse(text); } catch { throw new ChapterError('unreadable'); }
  if (!Array.isArray(data?.matches)) throw new ChapterError('unreadable');
  const seen = new Set();
  const out = [];
  for (const m of data.matches) {
    const { start_verse: s, end_verse: e } = m;
    const ok = Number.isInteger(s) && Number.isInteger(e) && s >= 1 && e >= s && e <= ch.verses.length;
    if (!ok || typeof m.description !== 'string' || seen.has(`${s}-${e}`)) continue;
    seen.add(`${s}-${e}`);
    out.push({ s, e, d: m.description.trim() });
  }
  return out.sort((a, b) => a.s - b.s || a.e - b.e);
}

export function reference(ch, m) {
  const book = ch.book === 'Psalms' ? 'Psalm' : ch.book;
  return `${book} ${ch.chapter}:${m.s}${m.e > m.s ? `–${m.e}` : ''}`;
}

export function results(job, chapters) {
  return job.chapters.flatMap((i) => (job.done[i] || []).map((m) => ({ ch: chapters[i], m })));
}

export const cost = (u) => u.input * PRICE.input + u.output * PRICE.output;

/**
 * Work through every unfinished chapter, several at a time.
 * `call(request)` resolves to an API response. `classify(err)` returns
 * { kind: 'fatal'|'rate'|'network'|'chapter', message, wait }.
 * Returns 'finished', 'stopped' or { error }.
 */
export async function runJob({ job, chapters, call, classify, onProgress, signal, sleep, max = 16 }) {
  const queue = job.chapters.filter((i) => !job.done[i] && !job.failed[i]);
  const tries = {};
  let limit = max, active = 0, netFails = 0, rateFails = 0, streak = 0;
  let resumeAt = 0, error = null;

  async function one(i) {
    try {
      const res = await call(buildRequest(job.theme, chapters[i]));
      job.usage.input += res.usage?.input_tokens || 0;
      job.usage.output += res.usage?.output_tokens || 0;
      netFails = rateFails = 0;
      if (++streak % 40 === 0 && limit < max) limit++;
      job.done[i] = readResponse(res, chapters[i]);
    } catch (err) {
      if (signal.aborted) return;
      const c = err instanceof ChapterError ? { kind: 'chapter', message: err.message } : classify(err);
      streak = 0;
      if (c.kind === 'fatal') { error ||= c.message; return; }
      if (c.kind === 'rate' || c.kind === 'network') {
        queue.unshift(i);
        // Requests that were already in flight fail together; count them as one event.
        if (Date.now() >= resumeAt) {
          if (c.kind === 'rate') { limit = Math.max(1, Math.floor(limit / 2)); rateFails++; } else netFails++;
          const n = c.kind === 'rate' ? rateFails : netFails;
          if (n > 8) { error ||= c.message; return; }
          resumeAt = Date.now() + (c.wait || Math.min(60, 2 ** n) * 1000);
        }
        return;
      }
      tries[i] = (tries[i] || 0) + 1;
      if (tries[i] < 3 && c.message !== 'declined') queue.push(i);
      else job.failed[i] = c.message;
    } finally {
      active--;
      onProgress(i);
    }
  }

  const running = new Set();
  while (!signal.aborted && !error && (queue.length || running.size)) {
    const pause = resumeAt - Date.now();
    if (pause > 0) { await sleep(Math.min(pause, 500)); continue; }
    while (queue.length && active < limit && !signal.aborted) {
      active++;
      const p = one(queue.shift()).finally(() => running.delete(p));
      running.add(p);
    }
    if (running.size) await Promise.race(running);
  }
  await Promise.allSettled(running);
  if (error) return { error };
  return signal.aborted ? 'stopped' : 'finished';
}
