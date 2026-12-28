import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="100%" height="100%"><rect width="512" height="512" fill="#1f5a46"/>
<path d="M256 176c-36-26-84-32-136-28v186c52-4 100 2 136 28 36-26 84-32 136-28V148c-52-4-100 2-136 28z" fill="#f6f7f5"/>
<path d="M256 176v186" stroke="#1f5a46" stroke-width="10"/><g stroke="#1f5a46" stroke-width="11" stroke-linecap="round"><path d="M152 200q42 0 74 14M152 240q42 0 74 14M152 280q42 0 74 14"/></g>
<circle cx="326" cy="244" r="38" fill="#f6f7f5" stroke="#d99a2b" stroke-width="16"/><path d="M354 272l34 34" stroke="#d99a2b" stroke-width="20" stroke-linecap="round"/></svg>`;
const b = await chromium.launch();
for (const s of [180, 192, 512]) {
  const p = await b.newPage({ viewport: { width: s, height: s } });
  await p.setContent(`<style>body{margin:0}svg{display:block}</style>${svg}`);
  await p.screenshot({ path: `docs/icon-${s}.png` });
}
await b.close();
