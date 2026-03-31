#!/usr/bin/env node
/**
 * extract-dom.js — Extract clean HTML with inline computed styles from a page
 * 
 * Instead of describing the page and having an LLM rebuild it,
 * this extracts the ACTUAL DOM structure with computed styles inlined.
 * The builder's job becomes: clean up, swap URLs, add Tailwind — NOT reconstruct.
 *
 * Usage: node extract-dom.js <url> <output-dir>
 * 
 * Creates:
 *   <output-dir>/
 *     full-page.html      — Complete cleaned HTML with inline styles
 *     sections/            — Individual section HTML files
 *     images.json          — List of all images with URLs for downloading
 *     structure.json       — Section map with metadata
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const url = process.argv[2];
const outputDir = process.argv[3];

if (!url || !outputDir) {
  console.error('Usage: node extract-dom.js <url> <output-dir>');
  process.exit(1);
}

fs.mkdirSync(path.join(outputDir, 'sections'), { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);

  // Extract the full page DOM with computed styles inlined
  const result = await page.evaluate((sourceUrl) => {
    const IMPORTANT_PROPS = [
      'display', 'position', 'float', 'clear',
      'width', 'height', 'min-width', 'min-height', 'max-width', 'max-height',
      'margin', 'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
      'padding', 'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'background-color', 'background-image', 'background-size', 'background-position', 'background-repeat',
      'color', 'font-family', 'font-size', 'font-weight', 'font-style',
      'text-align', 'text-transform', 'text-decoration', 'letter-spacing', 'line-height',
      'border', 'border-radius', 'border-top', 'border-bottom', 'border-left', 'border-right',
      'box-shadow', 'opacity',
      'overflow', 'overflow-x', 'overflow-y',
      'flex-direction', 'flex-wrap', 'justify-content', 'align-items', 'gap',
      'grid-template-columns', 'grid-template-rows', 'grid-gap',
      'z-index', 'top', 'left', 'right', 'bottom',
    ];

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'SVG', 'PATH', 'IFRAME']);
    const INLINE_TAGS = new Set(['SPAN', 'STRONG', 'EM', 'A', 'B', 'I', 'U', 'BR', 'IMG']);

    // Defaults that browsers apply — skip these to reduce noise
    const DEFAULTS = {
      'display': ['block', 'inline', 'inline-block', 'list-item', 'flex'],
      'position': ['static'],
      'float': ['none'],
      'clear': ['none'],
      'opacity': ['1'],
      'overflow': ['visible'],
      'overflow-x': ['visible'],
      'overflow-y': ['visible'],
      'text-decoration': ['none'],
      'font-style': ['normal'],
      'letter-spacing': ['normal'],
      'border': ['0px none rgb(0, 0, 0)', '0px'],
      'border-top': ['0px none rgb(0, 0, 0)'],
      'border-bottom': ['0px none rgb(0, 0, 0)'],
      'border-left': ['0px none rgb(0, 0, 0)'],
      'border-right': ['0px none rgb(0, 0, 0)'],
      'box-shadow': ['none'],
      'z-index': ['auto'],
      'top': ['auto'],
      'left': ['auto'],
      'right': ['auto'],
      'bottom': ['auto'],
      'background-image': ['none'],
      'background-size': ['auto'],
      'background-position': ['0% 0%'],
      'background-repeat': ['repeat'],
      'text-transform': ['none'],
      'border-radius': ['0px'],
      'flex-direction': ['row'],
      'flex-wrap': ['nowrap'],
      'grid-template-columns': ['none'],
      'grid-template-rows': ['none'],
      'grid-gap': ['normal normal', 'normal'],
    };

    function isDefault(prop, value) {
      if (!value || value === '0px' || value === 'normal' || value === 'none') return true;
      if (prop.startsWith('margin') && value === '0px') return true;
      if (prop.startsWith('padding') && value === '0px') return true;
      if (prop === 'background-color' && (value === 'rgba(0, 0, 0, 0)' || value === 'transparent')) return true;
      if (prop === 'color' && value === 'rgb(0, 0, 0)') return true;
      if (DEFAULTS[prop] && DEFAULTS[prop].includes(value)) return true;
      return false;
    }

    function getStyleString(el) {
      const cs = getComputedStyle(el);
      const styles = [];
      
      for (const prop of IMPORTANT_PROPS) {
        const value = cs.getPropertyValue(prop);
        if (!isDefault(prop, value)) {
          // Skip shorthand if longhand is more specific
          if (prop === 'margin' && (cs.marginTop !== cs.marginBottom || cs.marginLeft !== cs.marginRight)) continue;
          if (prop === 'padding' && (cs.paddingTop !== cs.paddingBottom || cs.paddingLeft !== cs.paddingRight)) continue;
          if (prop === 'border' && value === '0px none rgb(0, 0, 0)') continue;
          styles.push(`${prop}: ${value}`);
        }
      }
      
      return styles.join('; ');
    }

    // Collect all images for downloading
    const allImages = [];
    
    function processElement(el, depth = 0) {
      if (depth > 20) return ''; // Safety limit
      
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return '';
      
      const rect = el.getBoundingClientRect();
      // Skip invisible elements
      if (rect.width === 0 && rect.height === 0 && !INLINE_TAGS.has(tag)) return '';
      // Skip off-screen elements (hidden slides etc)
      if (rect.left < -5000 || rect.top < -5000) return '';
      
      const indent = '  '.repeat(depth);
      let html = '';
      
      // Get meaningful attributes
      const attrs = [];
      
      // Tag-specific attributes
      if (tag === 'A' && el.href) {
        let href = el.getAttribute('href') || '';
        attrs.push(`href="${href}"`);
      }
      if (tag === 'IMG') {
        let src = el.getAttribute('src') || '';
        const dataSrc = el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || '';
        const actualSrc = dataSrc || src;
        
        // Track image for downloading
        if (actualSrc && !actualSrc.startsWith('data:')) {
          try {
            const fullUrl = new URL(actualSrc, sourceUrl).href;
            const filename = fullUrl.split('/').pop().split('?')[0];
            allImages.push({ url: fullUrl, filename, localPath: `images/${filename}` });
            attrs.push(`src="images/${filename}"`);
          } catch(e) {
            attrs.push(`src="${actualSrc}"`);
          }
        } else if (actualSrc.startsWith('data:') && actualSrc.length < 200) {
          attrs.push(`src="${actualSrc}"`);
        } else {
          attrs.push(`src="[inline-data]"`);
        }
        
        if (el.alt) attrs.push(`alt="${el.alt.replace(/"/g, '&quot;')}"`);
      }
      
      // Computed styles
      const styleStr = getStyleString(el);
      if (styleStr) attrs.push(`style="${styleStr}"`);
      
      // Build opening tag
      const attrStr = attrs.length > 0 ? ' ' + attrs.join(' ') : '';
      
      // Self-closing tags
      if (['IMG', 'BR', 'HR', 'INPUT'].includes(tag)) {
        return `${indent}<${tag.toLowerCase()}${attrStr} />\n`;
      }
      
      // Get children
      const children = [];
      let hasTextContent = false;
      
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent.trim();
          if (text) {
            children.push(text);
            hasTextContent = true;
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const childHtml = processElement(child, depth + 1);
          if (childHtml) children.push(childHtml);
        }
      }
      
      if (children.length === 0 && !hasTextContent) return '';
      
      // Simple inline content
      if (children.length === 1 && hasTextContent && children[0].length < 100) {
        return `${indent}<${tag.toLowerCase()}${attrStr}>${children[0]}</${tag.toLowerCase()}>\n`;
      }
      
      html += `${indent}<${tag.toLowerCase()}${attrStr}>\n`;
      for (const child of children) {
        if (typeof child === 'string' && !child.includes('<')) {
          html += `${indent}  ${child}\n`;
        } else {
          html += child;
        }
      }
      html += `${indent}</${tag.toLowerCase()}>\n`;
      
      return html;
    }

    // Process the body
    const bodyHtml = processElement(document.body, 0);
    
    // Also identify sections for individual extraction
    const sectionMap = [];
    const topSections = document.querySelectorAll('header, section, footer, [data-element_type="section"]');
    topSections.forEach((sec, i) => {
      const rect = sec.getBoundingClientRect();
      if (rect.height < 30) return;
      sectionMap.push({
        index: i,
        tag: sec.tagName,
        top: Math.round(rect.top + window.scrollY),
        height: Math.round(rect.height),
        bg: getComputedStyle(sec).backgroundColor,
        summary: sec.textContent.trim().replace(/\s+/g, ' ').substring(0, 100),
      });
    });

    return { bodyHtml, sectionMap, images: allImages };
  }, url);

  // Write full page HTML
  const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${result.sectionMap.length ? 'Clone' : 'Page'}</title>
  <link href="https://cdn.tailwindcss.com" rel="stylesheet" />
  <link href="https://fonts.googleapis.com/css2?family=Rubik:wght@300;400;500;600;700&family=Teko:wght@300;400;500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" />
</head>
<body>
${result.bodyHtml}
</body>
</html>`;

  fs.writeFileSync(path.join(outputDir, 'full-page.html'), fullHtml);
  console.log(`Full page HTML: ${(fullHtml.length / 1024).toFixed(0)}KB`);

  // Write images manifest
  // Deduplicate
  const uniqueImages = [];
  const seenUrls = new Set();
  for (const img of result.images) {
    if (!seenUrls.has(img.url)) {
      seenUrls.add(img.url);
      uniqueImages.push(img);
    }
  }
  fs.writeFileSync(path.join(outputDir, 'images.json'), JSON.stringify(uniqueImages, null, 2));
  console.log(`Images: ${uniqueImages.length} unique`);

  // Write section map
  fs.writeFileSync(path.join(outputDir, 'structure.json'), JSON.stringify(result.sectionMap, null, 2));
  console.log(`Sections: ${result.sectionMap.length}`);
  
  result.sectionMap.forEach(s => {
    console.log(`  [${s.index}] ${s.tag} h=${s.height}px "${s.summary.substring(0, 60)}..."`);
  });

  await browser.close();
})();
