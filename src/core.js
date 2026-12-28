// Pure logic: no DOM, no network. Shared by the app and the tests.
export const MODEL = 'claude-haiku-5-5';
export const PRICE = { input: 0.10 / 1e6, output: 0.50 / 1e6 }; // USD per token

// The stronger model makes the two judgements that shape the whole search: the brief and the final choice.
export const REVIEW_MODEL = 'claude-sonnet-5-6';
const REVIEW_PRICE = { input: 2 / 1e6, output: 10 / 1e6 };
export const reviewCost = (u) => (u?.input_tokens || 0) * REVIEW_PRICE.input + (u?.output_tokens || 0) * REVIEW_PRICE.output;

export const SYSTEM = `You help a Bible reader find passages. You are given one chapter of the Bible (American Standard Version) and a description of what the reader is looking for. Report the passages in this chapter that genuinely match the description.

Most chapters contain no match, and an empty list is the normal, correct answer for them. Never force a match. A few right passages are worth more than many doubtful ones.

- When the reader is looking for an event or a statement, a passage matches only if the text of this chapter shows it, meeting every part of the description. Things merely hinted at do not count.
- When the reader is looking for guidance on a situation, a passage matches if it teaches, commands or clearly models something a person could act on in that situation, even if the situation is not named. General encouragement that would fit any topic does not count.
- When the reader is looking for parallels to something in their own life, the action itself must be the same kind of action. If the likeness needs explaining, or would fit almost any passage, it does not count.
- Loose thematic links and symbolic readings do not count unless the reader asks for them.
- Examples in the description show the kind of thing wanted. They are not a list to stick to, so look just as hard for instances that differ from them.
- Check who is acting. If the reader wants the example of godly people, a wrongdoer's act or an act the text condemns does not count.
- Use only what is written in this chapter. Do not rely on events told elsewhere.
- Give the tightest range of verses that contains the match. Report one continuous passage once, not verse by verse. Report separate instances separately.
- Describe each passage in one short, plain sentence that names who and what, such as "Jacob loves Rachel and serves seven years for her." Say what happens. Do not argue that it matches.`;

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

export const BRIEF_SYSTEM = `A Bible reader has described, often by speaking aloud, what they want to find in the Bible. Their words may ramble, repeat, change direction, or contain mistakes from voice transcription. Turn them into a clear brief. Another reader will be given one chapter at a time with only your brief, and must decide which passages match.

- brief: 1 to 5 plain sentences saying what to look for, and what does and does not count where that would be unclear. Keep every condition, limit and example the reader gave. Where they changed their mind, follow what they settled on. Fix obvious transcription mistakes, especially names. Do not add conditions they did not ask for, narrow the request, or name verses yourself. Describe the whole kind of thing they want first, then give their examples as examples only. If the request is broad, name several other kinds of instance that would also count, so that the search is not limited to the examples. If their words are already short and clear, keep them almost unchanged.
- The other reader is quick and literal, and will read the brief afresh with every chapter. Make the line between a match and a near miss plain enough to apply without guessing.
- title: a heading of at most 8 words, without a full stop.

Write in the language the reader used.`;

export const BRIEF_SCHEMA = {
  type: 'object',
  properties: { title: { type: 'string' }, brief: { type: 'string' } },
  required: ['title', 'brief'],
  additionalProperties: false,
};

export function buildBriefRequest(words) {
  return {
    model: REVIEW_MODEL,
    max_tokens: 8000,
    system: BRIEF_SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: BRIEF_SCHEMA } },
    messages: [{ role: 'user', content: `<reader_words>\n${words}\n</reader_words>` }],
  };
}

export function readBrief(res) {
  if (res.stop_reason !== 'end_turn') throw new ChapterError('unreadable');
  let d;
  try { d = JSON.parse(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('')); } catch { /* handled below */ }
  if (!d?.title?.trim() || !d?.brief?.trim()) throw new ChapterError('unreadable');
  return { title: d.title.trim(), brief: d.brief.trim() };
}

// ---------- Final review: compare everything found and keep the strongest ----------

export const REVIEW_SYSTEM = `A Bible reader asked for passages of a certain kind. Assistants who each saw only one chapter have suggested candidates. They could not compare chapters, so the list contains weak matches, strained comparisons and repeats. Choose the final list the reader will study.

- Keep only passages that plainly are what the reader asked for. Judge from the passage itself, not from how the suggestion words it.
- Follow the reader's extra instructions, if there are any, over everything else, and apply the reasoning behind them to similar passages.
- The limit is a maximum, not a target. Return fewer if fewer are strong.
- When the same event appears more than once, in parallel books or as several candidates from one story, keep the one that shows it best. Two different actions within one story may both stay.
- Prefer a varied list. Do not let one kind of match crowd out others that are just as strong.
- List the picks from strongest to weakest.

For each pick give:
- id: the candidate's number.
- group: a short heading for the kind of match, in terms useful to the reader. Use about 4 to 8 headings in all, worded identically each time.
- description: one or two short, plain sentences saying what happens and what it shows for the reader's purpose.

Write in the language of the request.`;

export const REVIEW_SCHEMA = {
  type: 'object',
  properties: {
    picks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { id: { type: 'integer' }, group: { type: 'string' }, description: { type: 'string' } },
        required: ['id', 'group', 'description'],
        additionalProperties: false,
      },
    },
  },
  required: ['picks'],
  additionalProperties: false,
};

export function buildReviewRequest(job, found) {
  const list = found.map(({ ch, m }, i) => `${i + 1}. ${reference(ch, m)}: ${m.d}`).join('\n');
  return {
    model: REVIEW_MODEL,
    max_tokens: 40000,
    system: REVIEW_SYSTEM,
    output_config: { effort: 'medium', format: { type: 'json_schema', schema: REVIEW_SCHEMA } },
    messages: [{
      role: 'user',
      content: `<candidates>\n${list}\n</candidates>\n\n<request>\n${job.theme}\n</request>\n\n` +
        (job.notes ? `<extra_instructions>\n${job.notes}\n</extra_instructions>\n\n` : '') +
        `Choose at most ${job.limit} passages.`,
    }],
  };
}

/** The limit, the numbering and repeats are enforced here, not left to the model. */
export function readReview(res, found, limit) {
  if (res.stop_reason !== 'end_turn') throw new ChapterError('unreadable');
  let data;
  try { data = JSON.parse(res.content.filter((b) => b.type === 'text').map((b) => b.text).join('')); } catch { /* handled below */ }
  if (!Array.isArray(data?.picks)) throw new ChapterError('unreadable');
  const seen = new Set();
  const picks = [];
  for (const p of data.picks) {
    if (!found[p.id - 1] || seen.has(p.id) || picks.length >= limit) continue;
    seen.add(p.id);
    picks.push({ n: p.id - 1, g: String(p.group || '').trim() || 'Other', d: String(p.description || '').trim() });
  }
  const order = [...new Set(picks.map((p) => p.g))];
  return picks
    .sort((a, b) => order.indexOf(a.g) - order.indexOf(b.g) || a.n - b.n)
    .map(({ n, g, d }) => ({ i: found[n].i, s: found[n].m.s, e: found[n].m.e, d: d || found[n].m.d, g }));
}

/** What to show or print: the chosen list if there is one, else everything found. */
export function shownResults(job, chapters, all) {
  if (!job.picks || all) return results(job, chapters);
  return job.picks.map((m) => ({ i: m.i, ch: chapters[m.i], m, group: m.g }));
}

export const shortTitle = (words) => (words.length <= 70 ? words : `${words.slice(0, 67).replace(/\s+\S*$/, '')}…`);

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
  return job.chapters.flatMap((i) => (job.done[i] || []).map((m) => ({ i, ch: chapters[i], m })));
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
