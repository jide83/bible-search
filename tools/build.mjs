import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
await build({
  entryPoints: ['src/app.js'], bundle: true, minify: true, format: 'iife', target: 'safari16', outfile: 'docs/app.js', legalComments: 'linked',
  // jsPDF's optional HTML/SVG helpers are never used here.
  plugins: [{ name: 'stub', setup(b) {
    b.onResolve({ filter: /^(html2canvas|dompurify|canvg)$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, () => ({ contents: 'export default null' }));
  } }],
});
for (const f of ['index.html', 'style.css', 'manifest.webmanifest']) copyFileSync(`src/${f}`, `docs/${f}`);
const h = createHash('sha256');
for (const f of ['index.html', 'style.css', 'manifest.webmanifest', 'app.js', 'bible.json', 'icon-512.png']) h.update(readFileSync(`docs/${f}`));
writeFileSync('docs/sw.js', readFileSync('src/sw.js', 'utf8').replace('-BUILD', `-${h.digest('hex').slice(0, 12)}`));
