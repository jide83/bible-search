import { jsPDF } from 'jspdf';
import { reference, results } from './core.js';

// The built-in PDF fonts cover Western European characters only.
const CP1252 = /[^\x20-\x7e\xa0-\xff–—‘’“”•…]/g;
const safe = (s) => s.normalize('NFC')
  .replace(CP1252, (c) => c.normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(CP1252, ''))
  .replace(/\s+/g, ' ');

export function makePdf(job, chapters, scope) {
  const doc = new jsPDF({ unit: 'pt', format: 'a4' });
  const W = doc.internal.pageSize.getWidth(), H = doc.internal.pageSize.getHeight();
  const M = 60, width = W - 2 * M;
  let y = M;
  const need = (h) => { if (y + h > H - M) { doc.addPage(); y = M; } };
  const write = (text, { font = 'times', style = 'normal', size = 11, color = 30, lead = 1.4, after = 0, keep = 0 }) => {
    const set = () => { doc.setFont(font, style); doc.setFontSize(size); doc.setTextColor(color); };
    set();
    const lines = doc.splitTextToSize(safe(text), width);
    need(Math.min(lines.length, 2) * size * lead + keep);
    for (const line of lines) { need(size * lead); y += size * lead; doc.text(line, M, y - size * 0.35); }
    y += after;
  };

  const found = results(job, chapters);
  const missed = Object.keys(job.failed).length;
  const checked = Object.keys(job.done).length;
  write(job.title, { style: 'bold', size: 19, lead: 1.25, after: 8 });
  if (job.theme !== job.title) write(job.theme, { style: 'italic', size: 11, color: 60, after: 6 });
  const date = new Date(job.created).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
  write(`${found.length} ${found.length === 1 ? 'passage' : 'passages'} · ${scope} · ${date} · American Standard Version`,
    { font: 'helvetica', size: 9, color: 100, after: 4 });
  if (checked < job.chapters.length) {
    write(`${checked} of ${job.chapters.length} chapters were checked` + (missed ? `; ${missed} could not be read by the AI.` : '.'),
      { font: 'helvetica', size: 9, color: 100, after: 4 });
  }
  y += 14;
  if (!found.length) write('No passages matched this description.', {});
  for (const { ch, m } of found) {
    write(reference(ch, m), { font: 'helvetica', style: 'bold', size: 11.5, after: 1, keep: 45 });
    write(m.d, { font: 'helvetica', size: 10, color: 60, after: 4, keep: 28 });
    const text = ch.verses.slice(m.s - 1, m.e).map((v, i) => v && (m.e > m.s ? `[${m.s + i}] ${v}` : v)).filter(Boolean).join(' ');
    write(text, { size: 11, after: 18 });
  }
  const pages = doc.getNumberOfPages();
  for (let p = 1; p <= pages; p++) {
    doc.setPage(p);
    doc.setFont('helvetica', 'normal'); doc.setFontSize(8); doc.setTextColor(130);
    doc.text(`${p} / ${pages}`, W / 2, H - 30, { align: 'center' });
  }
  const slug = safe(job.title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'search';
  return new File([doc.output('blob')], `bible-${slug}.pdf`, { type: 'application/pdf' });
}
