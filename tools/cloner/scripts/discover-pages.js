#!/usr/bin/env node
/**
 * discover-pages.js — Discover all pages on a website via nav link crawling
 * Usage: node discover-pages.js <url> <output-json>
 */

const { chromium } = require('playwright');
const fs = require('fs');

const url = process.argv[2];
const outputPath = process.argv[3];

if (!url || !outputPath) {
  console.error('Usage: node discover-pages.js <url> <output-json>');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });

  const links = await page.evaluate((baseUrl) => {
    const origin = new URL(baseUrl).origin;
    const pages = new Map();
    pages.set('/', { url: baseUrl.replace(/\/$/, '') + '/', path: '/' });

    document.querySelectorAll('a[href]').forEach(a => {
      try {
        const u = new URL(a.href, baseUrl);
        if (u.origin === origin && !u.hash && !u.pathname.match(/\.(jpg|png|gif|pdf|css|js)$/i)) {
          const p = u.pathname.replace(/([^/])$/, '$1/');
          if (!pages.has(p)) {
            pages.set(p, { url: u.origin + p, path: p });
          }
        }
      } catch (e) {}
    });

    return Array.from(pages.values());
  }, url);

  const result = {
    pages: links,
    discoveredAt: new Date().toISOString(),
    sourceUrl: url,
  };

  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
  console.log(`Discovered ${links.length} pages → ${outputPath}`);

  await browser.close();
})();
