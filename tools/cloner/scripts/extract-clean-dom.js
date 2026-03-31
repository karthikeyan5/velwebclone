#!/usr/bin/env node
/**
 * extract-clean-dom.js — Extract a CLEAN, minimal HTML representation
 * 
 * Key improvements over extract-dom.js:
 * 1. Styles are inherited — only writes styles that DIFFER from parent
 * 2. Strips deeply nested wrapper divs that add no visual value
 * 3. Downloads lazy-loaded images by scrolling the page first
 * 4. Outputs clean HTML sized for LLM context (~20-40KB instead of 137KB)
 * 
 * Usage: node extract-clean-dom.js <url> <output-dir>
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const url = process.argv[2];
const outputDir = process.argv[3];

if (!url || !outputDir) {
  console.error('Usage: node extract-clean-dom.js <url> <output-dir>');
  process.exit(1);
}

fs.mkdirSync(path.join(outputDir, 'sections'), { recursive: true });

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  
  // Scroll to bottom to trigger all lazy-loading
  await page.evaluate(async () => {
    const delay = ms => new Promise(r => setTimeout(r, ms));
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await delay(200);
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(3000);

  const result = await page.evaluate((sourceUrl) => {
    const VISUAL_PROPS = [
      'background-color', 'background-image', 'background-size', 'background-position',
      'color', 'font-family', 'font-size', 'font-weight', 'text-transform', 
      'text-align', 'line-height', 'letter-spacing',
      'width', 'height', 'min-height', 'max-width',
      'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
      'border', 'border-radius', 'box-shadow',
      'display', 'flex-direction', 'justify-content', 'align-items', 'gap',
      'grid-template-columns',
      'position', 'top', 'left', 'right', 'bottom', 'z-index',
      'opacity', 'overflow',
    ];

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'SVG', 'PATH', 'IFRAME', 'CANVAS']);
    const SEMANTIC_TAGS = new Set(['HEADER', 'NAV', 'MAIN', 'SECTION', 'FOOTER', 'ARTICLE', 'ASIDE', 
      'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'P', 'UL', 'OL', 'LI', 'A', 'IMG', 'SPAN', 'STRONG', 'EM',
      'FIGURE', 'FIGCAPTION', 'BLOCKQUOTE', 'TABLE', 'TR', 'TD', 'TH', 'FORM', 'INPUT', 'BUTTON', 'LABEL']);

    function isDefaultValue(prop, value) {
      if (!value) return true;
      const defaults = {
        'background-color': ['rgba(0, 0, 0, 0)', 'transparent'],
        'background-image': ['none'],
        'background-size': ['auto'],
        'background-position': ['0% 0%'],
        'color': [],  // always include
        'text-transform': ['none'],
        'text-align': ['start', 'left'],
        'letter-spacing': ['normal', '0px'],
        'border': ['0px none rgb(0, 0, 0)', '0px none rgba(0, 0, 0, 0)', 'none', '0px'],
        'border-radius': ['0px'],
        'box-shadow': ['none'],
        'display': ['block', 'inline', 'inline-block', 'list-item'],
        'flex-direction': ['row'],
        'justify-content': ['normal', 'flex-start'],
        'align-items': ['normal', 'stretch'],
        'gap': ['normal', '0px'],
        'grid-template-columns': ['none'],
        'position': ['static'],
        'top': ['auto', '0px'],
        'left': ['auto', '0px'],
        'right': ['auto'],
        'bottom': ['auto'],
        'z-index': ['auto', '0'],
        'opacity': ['1'],
        'overflow': ['visible'],
        'min-height': ['0px', 'auto'],
        'max-width': ['none'],
      };
      if (prop.startsWith('margin') && (value === '0px' || value === '0')) return true;
      if (prop.startsWith('padding') && (value === '0px' || value === '0')) return true;
      return defaults[prop]?.includes(value) || false;
    }

    function getUniqueStyles(el, parentEl) {
      const cs = getComputedStyle(el);
      const parentCs = parentEl ? getComputedStyle(parentEl) : null;
      const styles = {};
      
      for (const prop of VISUAL_PROPS) {
        const value = cs.getPropertyValue(prop);
        if (isDefaultValue(prop, value)) continue;
        
        // Skip if same as parent (inherited)
        if (parentCs) {
          const parentValue = parentCs.getPropertyValue(prop);
          // These props are NOT inherited in CSS but we still compare
          const inherited = ['color', 'font-family', 'font-size', 'font-weight', 
            'text-transform', 'text-align', 'line-height', 'letter-spacing'].includes(prop);
          if (inherited && value === parentValue) continue;
        }
        
        // Simplify redundant values
        if (prop === 'width' && value === '1280px') continue; // viewport width = default
        if (prop === 'height' && parseFloat(value) > 3000) continue; // page-height elements
        
        styles[prop] = value;
      }
      
      return styles;
    }

    function styleObjToString(styles) {
      return Object.entries(styles)
        .map(([k, v]) => `${k}: ${v}`)
        .join('; ');
    }

    // Collect images
    const allImages = [];

    function processNode(el, parentEl, depth) {
      if (depth > 15) return '';
      
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return '';
      
      const rect = el.getBoundingClientRect();
      // Skip invisible/offscreen
      if (rect.width === 0 && rect.height === 0) return '';
      if (rect.left < -2000 || rect.top < -5000) return '';
      
      const indent = '  '.repeat(depth);
      
      // Get unique styles (diff from parent)
      const uniqueStyles = getUniqueStyles(el, parentEl);
      
      // Determine if this div is "meaningful" or just a wrapper
      const isDiv = tag === 'DIV';
      const hasOwnStyles = Object.keys(uniqueStyles).length > 0;
      const hasDirectText = Array.from(el.childNodes)
        .some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0);
      const isSemantic = SEMANTIC_TAGS.has(tag);
      
      // Skip pure wrapper divs (no styles, no text, just one child)
      // BUT be conservative — only skip if the child is also a div
      const elementChildren = Array.from(el.children).filter(c => !SKIP_TAGS.has(c.tagName));
      if (isDiv && !hasOwnStyles && !hasDirectText && elementChildren.length === 1 
          && elementChildren[0].tagName === 'DIV') {
        // Only collapse div→div wrappers, not div→section etc
        return processNode(elementChildren[0], parentEl, depth);
      }
      
      // Build attributes
      const attrs = [];
      const styleStr = styleObjToString(uniqueStyles);
      if (styleStr) attrs.push(`style="${styleStr}"`);
      
      if (tag === 'A') {
        let href = el.getAttribute('href') || '';
        // Convert absolute URLs to relative
        if (href.startsWith(sourceUrl)) {
          href = href.substring(sourceUrl.length);
          if (!href.startsWith('/')) href = '/' + href;
        }
        attrs.push(`href="${href}"`);
      }
      
      if (tag === 'IMG') {
        // Try multiple lazy-load patterns
        let src = el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || 
                  el.getAttribute('data-orig-src') || el.getAttribute('data-srcset')?.split(' ')[0] ||
                  el.currentSrc || el.getAttribute('src') || '';
        if (src && !src.startsWith('data:')) {
          try {
            const fullUrl = new URL(src, sourceUrl).href;
            const filename = decodeURIComponent(fullUrl.split('/').pop().split('?')[0]);
            allImages.push({ url: fullUrl, filename });
            attrs.push(`src="images/${filename}"`);
          } catch(e) {
            attrs.push(`src="${src}"`);
          }
        } else if (src.startsWith('data:') && src.length < 500) {
          // Small inline SVGs (arrows etc) - keep
          attrs.push(`src="${src}"`);
        }
        if (el.alt) attrs.push(`alt="${el.alt.replace(/"/g, '&quot;')}"`);
      }
      
      // Use semantic tag name, or div
      const outputTag = isSemantic ? tag.toLowerCase() : (isDiv ? 'div' : tag.toLowerCase());
      
      // Self-closing
      if (['IMG', 'BR', 'HR', 'INPUT'].includes(tag)) {
        const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
        return `${indent}<${outputTag}${attrStr} />\n`;
      }
      
      // Process children
      const childOutputs = [];
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent.trim();
          if (text) childOutputs.push({ type: 'text', content: text });
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const html = processNode(child, el, depth + 1);
          if (html) childOutputs.push({ type: 'html', content: html });
        }
      }
      
      if (childOutputs.length === 0) return '';
      
      // Compact for simple text-only elements
      if (childOutputs.length === 1 && childOutputs[0].type === 'text' && childOutputs[0].content.length < 120) {
        const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
        return `${indent}<${outputTag}${attrStr}>${childOutputs[0].content}</${outputTag}>\n`;
      }
      
      const attrStr = attrs.length ? ' ' + attrs.join(' ') : '';
      let html = `${indent}<${outputTag}${attrStr}>\n`;
      for (const child of childOutputs) {
        if (child.type === 'text') {
          html += `${indent}  ${child.content}\n`;
        } else {
          html += child.content;
        }
      }
      html += `${indent}</${outputTag}>\n`;
      return html;
    }

    const bodyHtml = processNode(document.body, null, 0);
    
    // Section metadata
    const sectionMap = [];
    document.querySelectorAll('header, section, footer').forEach((sec, i) => {
      const rect = sec.getBoundingClientRect();
      if (rect.height < 30) return;
      sectionMap.push({
        index: i,
        tag: sec.tagName,
        height: Math.round(rect.height),
        summary: sec.textContent.trim().replace(/\s+/g, ' ').substring(0, 80),
      });
    });

    return { bodyHtml, sectionMap, images: allImages };
  }, url);

  // Write output
  const fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Clone</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link href="https://fonts.googleapis.com/css2?family=Rubik:wght@300;400;500;600;700&family=Teko:wght@300;400;500;600;700&display=swap" rel="stylesheet" />
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.5.1/css/all.min.css" />
</head>
<body style="font-family: Rubik, sans-serif; font-size: 15px; color: rgb(91, 94, 99);">
${result.bodyHtml}
</body>
</html>`;

  fs.writeFileSync(path.join(outputDir, 'clean-dom.html'), fullHtml);
  
  // Deduplicate images
  const uniqueImages = [];
  const seen = new Set();
  for (const img of result.images) {
    if (!seen.has(img.url)) {
      seen.add(img.url);
      uniqueImages.push(img);
    }
  }
  fs.writeFileSync(path.join(outputDir, 'images.json'), JSON.stringify(uniqueImages, null, 2));
  fs.writeFileSync(path.join(outputDir, 'structure.json'), JSON.stringify(result.sectionMap, null, 2));

  const htmlSize = (fullHtml.length / 1024).toFixed(0);
  console.log(`Clean DOM: ${htmlSize}KB (${fullHtml.split('\n').length} lines)`);
  console.log(`Images: ${uniqueImages.length} unique`);
  console.log(`Sections: ${result.sectionMap.length}`);
  result.sectionMap.forEach(s => {
    console.log(`  [${s.index}] ${s.tag} h=${s.height}px "${s.summary.substring(0, 60)}"`);
  });

  await browser.close();
})();
