#!/usr/bin/env node
/**
 * extract-used-css.js — Extract only the CSS rules actually used on a page
 * 
 * Playwright loads the page, collects all stylesheets, then checks which
 * CSS rules match elements on the page. Outputs only the used rules.
 * 
 * This gives us the EXACT CSS that makes the page look right, without
 * the 700KB+ of unused theme CSS.
 *
 * Usage: node extract-used-css.js <url> <output.css>
 */

const { chromium } = require('playwright');
const fs = require('fs');

const url = process.argv[2];
const outputPath = process.argv[3];

if (!url || !outputPath) {
  console.error('Usage: node extract-used-css.js <url> <output.css>');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  
  // Collect all CSS from network
  const cssTexts = [];
  page.on('response', async response => {
    const ctype = response.headers()['content-type'] || '';
    if (ctype.includes('text/css') || response.url().endsWith('.css')) {
      try {
        const text = await response.text();
        cssTexts.push({ url: response.url(), text });
      } catch(e) {}
    }
  });
  
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);

  // Also get inline <style> blocks
  const inlineStyles = await page.evaluate(() => {
    const styles = [];
    document.querySelectorAll('style').forEach(s => {
      if (s.textContent.trim().length > 10) {
        styles.push(s.textContent);
      }
    });
    return styles;
  });
  
  inlineStyles.forEach((text, i) => {
    cssTexts.push({ url: `inline-style-${i}`, text });
  });

  console.log(`Collected ${cssTexts.length} stylesheets`);

  // Use Chrome's Coverage API to find used CSS
  const usedCSS = await page.evaluate((allCSS) => {
    const used = [];
    
    for (const { text } of allCSS) {
      // Parse rules simply — split by } and check selectors
      const rules = [];
      let current = '';
      let depth = 0;
      
      for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        current += ch;
        if (ch === '{') depth++;
        if (ch === '}') {
          depth--;
          if (depth <= 0) {
            rules.push(current.trim());
            current = '';
            depth = 0;
          }
        }
      }
      
      for (const rule of rules) {
        // Skip @import, @charset, @font-face (keep @media and @keyframes)
        if (rule.startsWith('@import') || rule.startsWith('@charset')) continue;
        if (rule.startsWith('@font-face')) continue;
        
        // Keep @media and @keyframes blocks entirely
        if (rule.startsWith('@media') || rule.startsWith('@keyframes') || rule.startsWith('@-webkit-keyframes')) {
          used.push(rule);
          continue;
        }
        
        // Extract selector from rule
        const braceIdx = rule.indexOf('{');
        if (braceIdx < 0) continue;
        
        const selector = rule.substring(0, braceIdx).trim();
        if (!selector) continue;
        
        // Skip pseudo-element and complex selectors that might error
        try {
          // Test each comma-separated selector
          const parts = selector.split(',');
          let anyMatch = false;
          
          for (const part of parts) {
            const clean = part.trim()
              .replace(/::before|::after|::placeholder|::selection|:hover|:focus|:active|:visited|:first-child|:last-child|:nth-child\([^)]+\)|:not\([^)]+\)/g, '')
              .trim();
            
            if (!clean || clean === '*') { anyMatch = true; break; }
            
            try {
              if (document.querySelector(clean)) {
                anyMatch = true;
                break;
              }
            } catch(e) {
              // Invalid selector — skip
            }
          }
          
          if (anyMatch) {
            used.push(rule);
          }
        } catch(e) {}
      }
    }
    
    return used;
  }, cssTexts);

  // Rewrite URLs in CSS to use local paths
  let css = usedCSS.join('\n\n');
  
  // Replace ANY remote image URLs with local paths (extract filename from URL)
  css = css.replace(/url\(['"]?https?:\/\/[^'")\s]+\/([^'")\s/]+)['"]?\)/g, 
    'url("images/$1")');

  fs.writeFileSync(outputPath, css);
  
  const sizeKB = (css.length / 1024).toFixed(0);
  console.log(`Used CSS: ${sizeKB}KB (${usedCSS.length} rules)`);
  
  await browser.close();
})();
