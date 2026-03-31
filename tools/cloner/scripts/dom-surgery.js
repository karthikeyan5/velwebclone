#!/usr/bin/env node
/**
 * dom-surgery.js — Extract a clean, self-contained HTML page from a live URL
 * 
 * This is the core of the "DOM Surgery" approach:
 * Instead of: freeze → extract → describe → LLM rebuilds from scratch
 * We do:      live page → computed DOM with inline styles → inject components → done
 * 
 * The browser renders the page, we read the COMPUTED styles (what actually displays),
 * strip vendor bloat, collapse wrapper divs, map images to local files, and output
 * clean HTML that's pixel-accurate to the original.
 * 
 * Usage: node dom-surgery.js <url> <output.html> [--images-dir <path>] [--components]
 * 
 * Options:
 *   --images-dir <path>   Directory of pre-downloaded images (maps URLs → local paths)
 *   --components          Inject component placeholders for header/footer
 *   --data-root <path>    Set data-root attribute (default "../")
 *   --title <text>        Override page title
 *   --breadcrumb <text>   Override breadcrumb text
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

// Parse args
const args = process.argv.slice(2);
const url = args[0];
const outputPath = args[1];

function getArg(flag) {
  const idx = args.indexOf(flag);
  return idx >= 0 ? args[idx + 1] : null;
}
const hasFlag = (flag) => args.includes(flag);

const imagesDir = getArg('--images-dir');
const injectComponents = hasFlag('--components');
const dataRoot = getArg('--data-root') || '../';
const titleOverride = getArg('--title');
const breadcrumbOverride = getArg('--breadcrumb');

if (!url || !outputPath) {
  console.error('Usage: node dom-surgery.js <url> <output.html> [--images-dir <path>] [--components] [--data-root <path>]');
  process.exit(1);
}

// Build a lookup of available local images
let localImages = {};
if (imagesDir && fs.existsSync(imagesDir)) {
  const files = fs.readdirSync(imagesDir).filter(f => /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(f));
  for (const f of files) {
    // Map by filename (last path segment)
    localImages[f.toLowerCase()] = f;
  }
  console.log(`Image manifest: ${files.length} local images`);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  
  console.log(`Loading ${url}...`);
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  
  // Scroll to trigger lazy-loading
  await page.evaluate(async () => {
    const delay = ms => new Promise(r => setTimeout(r, ms));
    for (let y = 0; y < document.body.scrollHeight; y += 500) {
      window.scrollTo(0, y);
      await delay(150);
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(2000);

  // Extract the page title
  const pageTitle = titleOverride || await page.title();

  const result = await page.evaluate((sourceUrl) => {
    // CSS properties we care about
    const VISUAL_PROPS = [
      'background-color', 'background-image', 'background-size', 'background-position',
      'background-repeat',
      'color', 'font-family', 'font-size', 'font-weight', 'font-style',
      'text-transform', 'text-decoration', 'text-align', 'line-height', 'letter-spacing',
      'white-space', 'word-spacing',
      'width', 'height', 'min-height', 'max-width', 'min-width',
      'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
      'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
      'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
      'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
      'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
      'border-radius', 'border-top-left-radius', 'border-top-right-radius',
      'border-bottom-left-radius', 'border-bottom-right-radius',
      'box-shadow',
      'display', 'flex-direction', 'flex-wrap', 'justify-content', 'align-items',
      'align-self', 'flex-grow', 'flex-shrink', 'flex-basis',
      'gap', 'row-gap', 'column-gap',
      'grid-template-columns', 'grid-template-rows', 'grid-column', 'grid-row',
      'position', 'top', 'left', 'right', 'bottom', 'z-index',
      'opacity', 'overflow', 'overflow-x', 'overflow-y',
      'transform', 'visibility',
      'list-style-type', 'list-style-position',
      'cursor',
      'object-fit', 'object-position',
      'vertical-align',
    ];

    const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'IFRAME', 'CANVAS',
      'TEMPLATE', 'DIALOG', 'SLOT']);
    const INLINE_TAGS = new Set(['SPAN', 'STRONG', 'EM', 'B', 'I', 'U', 'A', 'SMALL', 'SUB', 'SUP',
      'MARK', 'DEL', 'INS', 'ABBR', 'CODE', 'KBD', 'SAMP', 'VAR', 'CITE', 'Q', 'TIME', 'BDI', 'BDO']);

    function isDefaultValue(prop, value, tag) {
      if (!value || value === 'initial' || value === 'inherit') return true;
      const defaults = {
        'background-color': ['rgba(0, 0, 0, 0)', 'transparent'],
        'background-image': ['none'],
        'background-size': ['auto', 'auto auto'],
        'background-position': ['0% 0%'],
        'background-repeat': ['repeat'],
        'color': [], // always include — critical for accuracy
        'font-style': ['normal'],
        'text-transform': ['none'],
        'text-decoration': ['none', 'none solid rgb(0, 0, 0)'],
        'text-align': ['start'],
        'line-height': ['normal'],
        'letter-spacing': ['normal', '0px'],
        'white-space': ['normal'],
        'word-spacing': ['0px', 'normal'],
        'border-top-width': ['0px'], 'border-right-width': ['0px'],
        'border-bottom-width': ['0px'], 'border-left-width': ['0px'],
        'border-top-style': ['none'], 'border-right-style': ['none'],
        'border-bottom-style': ['none'], 'border-left-style': ['none'],
        'border-radius': ['0px'],
        'border-top-left-radius': ['0px'], 'border-top-right-radius': ['0px'],
        'border-bottom-left-radius': ['0px'], 'border-bottom-right-radius': ['0px'],
        'box-shadow': ['none'],
        'display': tag === 'SPAN' ? ['inline'] : tag === 'LI' ? ['list-item'] : ['block'],
        'flex-direction': ['row'],
        'flex-wrap': ['nowrap'],
        'justify-content': ['normal', 'flex-start', 'start'],
        'align-items': ['normal', 'stretch'],
        'align-self': ['auto'],
        'flex-grow': ['0'], 'flex-shrink': ['1'], 'flex-basis': ['auto'],
        'gap': ['normal', '0px'],
        'row-gap': ['normal', '0px'], 'column-gap': ['normal', '0px'],
        'grid-template-columns': ['none'], 'grid-template-rows': ['none'],
        'grid-column': ['auto', 'auto / auto'], 'grid-row': ['auto', 'auto / auto'],
        'position': ['static'],
        'top': ['auto', '0px'], 'left': ['auto', '0px'],
        'right': ['auto'], 'bottom': ['auto'],
        'z-index': ['auto', '0'],
        'opacity': ['1'],
        'overflow': ['visible'], 'overflow-x': ['visible'], 'overflow-y': ['visible'],
        'transform': ['none'],
        'visibility': ['visible'],
        'list-style-type': tag === 'LI' ? ['disc'] : ['none'],
        'list-style-position': ['outside'],
        'cursor': ['auto'],
        'object-fit': ['fill'], 'object-position': ['50% 50%'],
        'vertical-align': ['baseline'],
        'min-height': ['0px', 'auto'],
        'max-width': ['none'],
        'min-width': ['0px', 'auto'],
      };
      if (prop.startsWith('margin') && (value === '0px' || value === '0')) return true;
      if (prop.startsWith('padding') && (value === '0px' || value === '0')) return true;
      return defaults[prop]?.includes(value) || false;
    }

    // Compact shorthand for border properties
    function compactBorders(styles) {
      const sides = ['top', 'right', 'bottom', 'left'];
      const widths = sides.map(s => styles[`border-${s}-width`]).filter(Boolean);
      const styleVals = sides.map(s => styles[`border-${s}-style`]).filter(Boolean);
      const colors = sides.map(s => styles[`border-${s}-color`]).filter(Boolean);
      
      if (widths.length === 4 && new Set(widths).size === 1 &&
          styleVals.length === 4 && new Set(styleVals).size === 1 &&
          colors.length === 4 && new Set(colors).size === 1) {
        // All sides identical — use shorthand
        sides.forEach(s => {
          delete styles[`border-${s}-width`];
          delete styles[`border-${s}-style`];
          delete styles[`border-${s}-color`];
        });
        styles['border'] = `${widths[0]} ${styleVals[0]} ${colors[0]}`;
      }
      
      // Compact border-radius
      const radiusProps = ['border-top-left-radius', 'border-top-right-radius',
        'border-bottom-right-radius', 'border-bottom-left-radius'];
      const radii = radiusProps.map(p => styles[p]).filter(Boolean);
      if (radii.length === 4 && new Set(radii).size === 1) {
        radiusProps.forEach(p => delete styles[p]);
        styles['border-radius'] = radii[0];
      }
      
      return styles;
    }

    // Compact shorthand for padding/margin
    function compactSpacing(styles) {
      for (const prop of ['padding', 'margin']) {
        const t = styles[`${prop}-top`], r = styles[`${prop}-right`],
              b = styles[`${prop}-bottom`], l = styles[`${prop}-left`];
        if (t && r && b && l) {
          delete styles[`${prop}-top`]; delete styles[`${prop}-right`];
          delete styles[`${prop}-bottom`]; delete styles[`${prop}-left`];
          if (t === r && r === b && b === l) styles[prop] = t;
          else if (t === b && r === l) styles[prop] = `${t} ${r}`;
          else styles[prop] = `${t} ${r} ${b} ${l}`;
        }
      }
      return styles;
    }

    function getUniqueStyles(el, parentEl) {
      const cs = getComputedStyle(el);
      const parentCs = parentEl ? getComputedStyle(parentEl) : null;
      const tag = el.tagName;
      let styles = {};
      
      // Detect percentage-based widths by comparing to parent
      if (parentEl) {
        const elW = el.getBoundingClientRect().width;
        const parentW = parentEl.getBoundingClientRect().width;
        if (elW > 0 && parentW > 0 && elW < parentW * 0.95) {
          const pct = (elW / parentW) * 100;
          // Check for common percentage patterns (25%, 33%, 50%, etc.)
          const commonPcts = [20, 25, 33.33, 40, 50, 60, 66.67, 75, 80];
          const closest = commonPcts.find(p => Math.abs(pct - p) < 2);
          if (closest) {
            styles['width'] = closest + '%';
          }
        }
      }
      
      for (const prop of VISUAL_PROPS) {
        // Skip width if we already detected a percentage width
        if (prop === 'width' && styles['width']) continue;
        
        const value = cs.getPropertyValue(prop);
        if (isDefaultValue(prop, value, tag)) continue;
        
        // Skip inherited properties that match parent
        const inherited = ['color', 'font-family', 'font-size', 'font-weight', 'font-style',
          'text-transform', 'text-align', 'line-height', 'letter-spacing', 'white-space',
          'word-spacing', 'list-style-type', 'list-style-position', 'cursor', 'visibility'];
        if (parentCs && inherited.includes(prop)) {
          if (value === parentCs.getPropertyValue(prop)) continue;
        }
        
        // Skip viewport-width elements  
        if (prop === 'width' && (value === '1280px' || value === '100%')) continue;
        
        styles[prop] = value;
      }
      
      styles = compactBorders(styles);
      styles = compactSpacing(styles);
      
      // Remove border colors if there's no visible border
      const hasBorder = styles['border'] || 
        styles['border-top-width'] || styles['border-right-width'] || 
        styles['border-bottom-width'] || styles['border-left-width'];
      if (!hasBorder) {
        delete styles['border-top-color']; delete styles['border-right-color'];
        delete styles['border-bottom-color']; delete styles['border-left-color'];
      }
      
      // Remove redundant position: relative with right:0/bottom:0
      // These are computed defaults for position:relative elements — they add no value
      if (styles['position'] === 'relative') {
        if (styles['right'] === '0px') delete styles['right'];
        if (styles['bottom'] === '0px') delete styles['bottom'];
        if (styles['top'] === '0px') delete styles['top'];
        if (styles['left'] === '0px') delete styles['left'];
        // If position:relative has no offsets, it's meaningless — remove it
        if (!styles['top'] && !styles['left'] && !styles['right'] && !styles['bottom'] && !styles['z-index']) {
          delete styles['position'];
        }
      }
      
      // Remove redundant height on containers
      if (styles['height']) {
        const h = parseFloat(styles['height']);
        // Large heights are usually just the element stretching to content — don't fix them
        if (h > 2000 && (tag === 'DIV' || tag === 'MAIN' || tag === 'ARTICLE')) {
          delete styles['height'];
        }
      }
      
      // Handle widths intelligently
      if (styles['width']) {
        const w = parseFloat(styles['width']);
        if (styles['width'].includes('%')) {
          // Percentage widths from our detection — keep as-is
        } else if (w >= 1150 && w <= 1280) {
          // Full-width containers — make responsive and center
          styles['max-width'] = styles['width'];
          styles['width'] = '100%';
          // Convert fixed left/right margins to auto centering
          if (styles['margin-left'] && styles['margin-right']) {
            styles['margin-left'] = 'auto';
            styles['margin-right'] = 'auto';
          }
        }
      }
      
      // Fix layout patterns that rely on CSS classes we're stripping
      if (tag === 'DIV' || tag === 'SECTION') {
        const children = Array.from(el.children).filter(c => {
          const r = c.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        });
        
        if (children.length >= 2) {
          const childStyles = children.map(c => getComputedStyle(c));
          
          // Pattern 1: inline-block children (gallery/card grids)
          if (children.length >= 3) {
            const allInlineBlock = childStyles.every(cs => cs.display === 'inline-block');
            if (allInlineBlock) {
              styles['display'] = 'flex';
              styles['flex-wrap'] = 'wrap';
            }
          }
          
          // Pattern 2: column layout (children widths add up to ~100% of parent)
          if (children.length >= 2 && children.length <= 4) {
            const parentW = el.getBoundingClientRect().width;
            if (parentW > 0) {
              const childWidths = children.map(c => c.getBoundingClientRect().width);
              const totalWidth = childWidths.reduce((a, b) => a + b, 0);
              const ratio = totalWidth / parentW;
              
              // If children fill ~95-110% of parent width, they're meant to be side by side
              if (ratio > 0.9 && ratio < 1.15) {
                // Check if children are currently stacked (different Y) but should be side by side
                const childRects = children.map(c => c.getBoundingClientRect());
                const allSameY = childRects.every(r => Math.abs(r.y - childRects[0].y) < 20);
                const allDifferentY = childRects.every((r, i) => i === 0 || r.y > childRects[i-1].y + 10);
                
                // If they're at same Y on original = they should be flex row
                if (allSameY || (!allDifferentY && ratio > 0.95)) {
                  styles['display'] = 'flex';
                }
              }
            }
          }
        }
      }
      
      // Remove cursor:pointer on non-interactive elements
      if (styles['cursor'] === 'pointer' && !['A', 'BUTTON', 'INPUT', 'SELECT', 'LABEL'].includes(tag)) {
        delete styles['cursor'];
      }
      
      return styles;
    }

    function styleToString(styles) {
      return Object.entries(styles)
        .map(([k, v]) => `${k}:${String(v).replace(/"/g, "'")}`)
        .join(';');
    }

    // Track images for mapping
    const imageRefs = [];

    // Detect header/footer boundaries using VISUAL cues
    let headerEndY = 0;
    let footerStartY = Infinity;
    
    // Strategy: Find the navigation bar and use its bottom as header end
    // The header includes: topbar + logo bar + nav menu + breadcrumb
    // But NOT the hero/slider section
    
    // Find all nav-like elements and use the lowest one's bottom
    const navCandidates = [
      ...document.querySelectorAll('nav'),
      ...document.querySelectorAll('[role="navigation"]'),
    ];
    
    for (const nav of navCandidates) {
      const r = nav.getBoundingClientRect();
      if (r.height > 0 && r.bottom > headerEndY && r.bottom < 300) {
        headerEndY = r.bottom;
      }
    }
    
    // If no nav found, try header element but cap at 200px
    if (headerEndY === 0) {
      const headerEl = document.querySelector('header') || document.querySelector('.site-header');
      if (headerEl) {
        headerEndY = Math.min(headerEl.getBoundingClientRect().bottom, 200);
      }
    }
    
    // Breadcrumb/title bar — include if it's right after nav (within 100px)
    const breadcrumbBars = document.querySelectorAll('[class*="breadcrumb"], [class*="title-bar"], [class*="page-title"]');
    for (const bar of breadcrumbBars) {
      const r = bar.getBoundingClientRect();
      if (r.top <= headerEndY + 20 && r.bottom < 400) {
        headerEndY = Math.max(headerEndY, r.bottom);
      }
    }
    
    // Find the footer
    const footerEl = document.querySelector('footer') || document.querySelector('[id*="footer"]') ||
      document.querySelector('.site-footer');
    if (footerEl) {
      footerStartY = footerEl.getBoundingClientRect().top;
    }

    // Process main content (between header and footer)
    function processNode(el, parentEl, depth) {
      if (depth > 20) return '';
      
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return '';
      
      // Skip SVG elements inside SVG (but allow top-level SVG with src)
      if (tag === 'SVG' || tag === 'PATH' || tag === 'G' || tag === 'DEFS' || 
          tag === 'CLIPPATH' || tag === 'CIRCLE' || tag === 'RECT' || tag === 'POLYGON' ||
          tag === 'LINE' || tag === 'POLYLINE' || tag === 'ELLIPSE' || tag === 'USE') return '';

      const rect = el.getBoundingClientRect();
      
      // Skip invisible elements
      if (rect.width === 0 && rect.height === 0) return '';
      const cs = getComputedStyle(el);
      if (cs.display === 'none' || cs.visibility === 'hidden') return '';
      
      // Skip elements far off-screen, BUT be smart about carousels
      // Carousel slides are often positioned at x=-100000 or similar
      // We want to keep the PARENT container and mark hidden slides
      if (rect.left < -5000 && tag === 'IMG') {
        // This is likely a hidden carousel slide — skip it
        // The visible slide will be captured normally
        return '';
      }
      if (rect.top < -5000) return '';
      
      const indent = '  '.repeat(depth);
      const uniqueStyles = getUniqueStyles(el, parentEl);
      
      // Determine tag to use
      const isDiv = tag === 'DIV';
      const hasOwnStyles = Object.keys(uniqueStyles).length > 0;
      const hasDirectText = Array.from(el.childNodes)
        .some(n => n.nodeType === Node.TEXT_NODE && n.textContent.trim().length > 0);
      
      // Collapse wrapper divs that add no meaningful visual value
      const visibleChildren = Array.from(el.children)
        .filter(c => !SKIP_TAGS.has(c.tagName) && c.tagName !== 'SVG');
      
      // Check if styles are "structural only" (no visual impact)
      const structuralOnlyProps = new Set(['height', 'width', 'min-height', 'max-width', 'min-width',
        'position', 'right', 'bottom', 'top', 'left', 'z-index']);
      const visuallyMeaningful = Object.keys(uniqueStyles).some(k => !structuralOnlyProps.has(k));
      
      // Collapse wrapper elements that don't contribute visually
      if (!visuallyMeaningful && !hasDirectText && visibleChildren.length === 1 && 
          ['DIV', 'MAIN', 'ARTICLE', 'SECTION'].includes(tag) &&
          ['DIV', 'MAIN', 'ARTICLE', 'SECTION'].includes(visibleChildren[0].tagName)) {
        return processNode(visibleChildren[0], parentEl, depth);
      }
      
      // Also collapse if styles are ONLY width/max-width (no padding/margin)
      if (!hasDirectText && visibleChildren.length === 1 && isDiv) {
        const keys = Object.keys(uniqueStyles);
        const hasPaddingOrMargin = keys.some(k => k.startsWith('padding') || k.startsWith('margin'));
        const onlyDimensional = !hasPaddingOrMargin && keys.every(k => 
          ['width', 'max-width', 'min-width', 'height', 'min-height'].includes(k));
        if (onlyDimensional && ['DIV', 'MAIN', 'ARTICLE', 'SECTION'].includes(visibleChildren[0].tagName)) {
          return processNode(visibleChildren[0], parentEl, depth);
        }
      }
      
      // Build tag
      const outputTag = tag.toLowerCase();
      const attrs = [];
      
      // Style attribute
      const styleStr = styleToString(uniqueStyles);
      if (styleStr) attrs.push(`style="${styleStr}"`);
      
      // Special attributes
      if (tag === 'A') {
        let href = el.getAttribute('href') || '#';
        if (href.startsWith(sourceUrl)) {
          href = href.substring(sourceUrl.length);
          if (!href.startsWith('/')) href = '/' + href;
        }
        attrs.push(`href="${href.replace(/"/g, '&quot;')}"`);
        if (el.target === '_blank') attrs.push('target="_blank"');
      }
      
      if (tag === 'IMG') {
        let src = el.currentSrc || el.getAttribute('src') || 
                  el.getAttribute('data-src') || el.getAttribute('data-lazy-src') || '';
        // Extract filename for local mapping
        if (src && !src.startsWith('data:')) {
          try {
            const filename = decodeURIComponent(new URL(src, sourceUrl).pathname.split('/').pop());
            imageRefs.push({ url: src, filename });
            attrs.push(`src="IMGREF:${filename}"`);
          } catch(e) {
            attrs.push(`src="${src}"`);
          }
        }
        const alt = el.getAttribute('alt') || '';
        attrs.push(`alt="${alt.replace(/"/g, '&quot;')}"`);
        if (uniqueStyles.width) attrs.push(`width="${parseInt(uniqueStyles.width)}"`);
        if (uniqueStyles.height) attrs.push(`height="${parseInt(uniqueStyles.height)}"`);
      }
      
      if (tag === 'INPUT') {
        const type = el.getAttribute('type') || 'text';
        attrs.push(`type="${type}"`);
        if (el.placeholder) attrs.push(`placeholder="${el.placeholder.replace(/"/g, '&quot;')}"`);
        if (el.name) attrs.push(`name="${el.name}"`);
      }
      
      if (tag === 'FORM') {
        attrs.push('action="#"');
        if (el.method) attrs.push(`method="${el.method}"`);
      }
      
      if (tag === 'BUTTON' || tag === 'TEXTAREA' || tag === 'SELECT') {
        if (el.name) attrs.push(`name="${el.name}"`);
      }
      
      // Self-closing tags
      if (['IMG', 'BR', 'HR', 'INPUT'].includes(tag)) {
        return `${indent}<${outputTag} ${attrs.join(' ')} />\n`;
      }
      
      // Process children
      const children = [];
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE) {
          const text = child.textContent;
          const trimmed = text.trim();
          if (trimmed) {
            // Preserve some whitespace context
            children.push({ type: 'text', content: trimmed });
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          const html = processNode(child, el, depth + 1);
          if (html) children.push({ type: 'html', content: html });
        }
      }
      
      if (children.length === 0 && !hasDirectText) return '';
      
      // Compact single text child
      if (children.length === 1 && children[0].type === 'text' && children[0].content.length < 200) {
        return `${indent}<${outputTag}${attrs.length ? ' ' + attrs.join(' ') : ''}>${children[0].content}</${outputTag}>\n`;
      }
      
      let html = `${indent}<${outputTag}${attrs.length ? ' ' + attrs.join(' ') : ''}>\n`;
      for (const child of children) {
        if (child.type === 'text') {
          html += `${indent}  ${child.content}\n`;
        } else {
          html += child.content;
        }
      }
      html += `${indent}</${outputTag}>\n`;
      return html;
    }

    // Find the main content area (between header and footer)
    const body = document.body;
    const contentNodes = [];
    
    function walkForContent(el) {
      const rect = el.getBoundingClientRect();
      // Skip if entirely in header or footer zone
      if (rect.bottom <= headerEndY) return;
      if (rect.top >= footerStartY) return;
      
      // If element spans header→content, walk its children
      if (rect.top < headerEndY && rect.bottom > headerEndY) {
        for (const child of el.children) walkForContent(child);
        return;
      }
      // If element spans content→footer, walk its children
      if (rect.top < footerStartY && rect.bottom > footerStartY) {
        for (const child of el.children) walkForContent(child);
        return;
      }
      
      // This element is entirely in the content zone
      contentNodes.push(el);
    }
    
    // Walk body's direct children
    for (const child of body.children) {
      if (child.tagName && !SKIP_TAGS.has(child.tagName)) {
        walkForContent(child);
      }
    }
    
    // Process each content node
    let contentHtml = '';
    for (const node of contentNodes) {
      contentHtml += processNode(node, body, 1);
    }
    
    // Get body styles
    const bodyCs = getComputedStyle(body);
    const bodyStyles = {
      fontFamily: bodyCs.fontFamily,
      fontSize: bodyCs.fontSize,
      color: bodyCs.color,
      backgroundColor: bodyCs.backgroundColor,
    };

    return { contentHtml, bodyStyles, imageRefs, headerEndY, footerStartY, 
             pageTitle: document.title };
  }, url);

  await browser.close();

  // Map image references to local files
  let html = result.contentHtml;
  const imgRoot = `${dataRoot}images/`;
  
  // Replace IMGREF: placeholders with actual paths
  html = html.replace(/IMGREF:([^"]+)/g, (match, filename) => {
    const lower = filename.toLowerCase();
    if (localImages[lower]) {
      return `${imgRoot}${localImages[lower]}`;
    }
    // Try fuzzy match (without size suffix)
    const base = lower.replace(/-\d+x\d+\./, '.');
    if (localImages[base]) {
      return `${imgRoot}${localImages[base]}`;
    }
    // Keep original filename
    return `${imgRoot}${filename}`;
  });

  // Build the full page
  const breadcrumb = breadcrumbOverride || pageTitle;
  
  let fullHtml;
  if (injectComponents) {
    fullHtml = `<!DOCTYPE html>
<html lang="en" data-root="${dataRoot}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${pageTitle}</title>
  <link rel="stylesheet" href="${dataRoot}components/base.css">
  <link href="https://cdn.jsdelivr.net/npm/tailwindcss@2.2.19/dist/tailwind.min.css" rel="stylesheet">
  <link href="https://fonts.googleapis.com/css2?family=Rubik:wght@300;400;500;600;700&family=Poppins:wght@300;400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body { font-family: ${result.bodyStyles.fontFamily}; font-size: ${result.bodyStyles.fontSize}; color: ${result.bodyStyles.color}; }
  </style>
</head>
<body>
  <div data-component="header" data-title="${pageTitle}" data-breadcrumb="${breadcrumb}"></div>
${html}
  <div data-component="footer"></div>
  <script src="${dataRoot}components/loader.js"></script>
</body>
</html>`;
  } else {
    fullHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${pageTitle}</title>
  <link href="https://fonts.googleapis.com/css2?family=Rubik:wght@300;400;500;600;700&family=Poppins:wght@300;400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body { font-family: ${result.bodyStyles.fontFamily}; font-size: ${result.bodyStyles.fontSize}; color: ${result.bodyStyles.color}; }
  </style>
</head>
<body>
${html}
</body>
</html>`;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, fullHtml);
  
  const sizeKB = (fullHtml.length / 1024).toFixed(1);
  const lines = fullHtml.split('\n').length;
  console.log(`\nDOM Surgery complete:`);
  console.log(`  Output: ${outputPath}`);
  console.log(`  Size: ${sizeKB}KB (${lines} lines)`);
  console.log(`  Images referenced: ${result.imageRefs.length}`);
  console.log(`  Content zone: ${Math.round(result.headerEndY)}px → ${Math.round(result.footerStartY)}px`);
  console.log(`  Components: ${injectComponents ? 'injected' : 'none'}`);
})();
