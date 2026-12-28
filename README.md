# Bible Search

A web app for iPad. Describe what you are looking for, and Claude Haiku 5.5 reads each of the 1,189 chapters of the Bible (American Standard Version) separately. Claude Sonnet 5.6 then compares everything found and keeps the strongest passages, grouped by kind. Results can be saved as a PDF.

## Install on an iPad

1. Open the GitHub Pages address in Safari.
2. Tap Share, then Add to Home Screen.
3. Open it from the Home Screen and enter a Claude API key in Settings. The key stays on the device and is sent only to Anthropic.

Do not put an API key in this repository.

## Develop

    npm install
    npm run build      # src/ -> docs/, which GitHub Pages serves
    npm test
    node test/e2e.mjs /tmp   # browser test with a simulated API; needs Playwright

`tools/make-bible.py` creates `docs/bible.json` from the public-domain ASV in scrollmapper/bible_databases.
