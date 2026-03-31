#!/usr/bin/env node
/**
 * detect-components.js — Detect repeated DOM patterns across pages
 *
 * Analyzes frozen page sections to find:
 *   - Cross-page components (header, footer, nav — appear on many pages)
 *   - Within-page components (cards, grid items — repeat on one page)
 *   - Shared widgets (appear on some pages)
 *
 * Usage: node detect-components.js <pages-json> <output-manifest.json>
 */

'use strict';

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const pagesJsonPath = process.argv[2];
const outputPath = process.argv[3];

if (!pagesJsonPath || !outputPath) {
  console.error('Usage: node detect-components.js <pages-json> <output-manifest.json>');
  process.exit(1);
}

// ─── Config ───────────────────────────────────────────────────────────────────

const BLOCK_TAGS = new Set(['section', 'div', 'article', 'nav', 'header', 'footer', 'aside', 'form', 'ul', 'table', 'main']);
const MIN_HEIGHT = 30;   // px — skip invisible/tiny elements
const MAX_HTML_CHARS = 8000; // truncate long sampleHTML

// ─── Fingerprint normalization ─────────────────────────────────────────────────

/**
 * Normalize class names: strip hex hashes, pure numbers, random suffixes.
 * e.g. elementor-element-abc123 → elementor-element-*
 *      wp-block-3           → wp-block-*
 */
function normalizeClass(cls) {
  // Remove class if it's ALL hex/digits (pure random IDs like "a1b2c3d4")
  if (/^[a-f0-9]{6,}$/i.test(cls)) return null;
  // Replace trailing hex or numeric segments
  return cls.replace(/-[a-f0-9]{5,}$/i, '-*')
            .replace(/-\d+$/,            '-*');
}

function normalizeClasses(classList) {
  const result = [];
  for (const cls of classList) {
    const n = normalizeClass(cls);
    if (n) result.push(n);
  }
  return result.sort();
}

function makeFingerprint(tag, classes, childTags) {
  const classStr = classes.length ? '.' + classes.join('.') : '';
  const childStr = childTags.length ? ' > [' + childTags.join(',') + ']' : '';
  return `${tag.toUpperCase()}${classStr}${childStr}`;
}

// Simple hash for text content comparison
function textHash(text) {
  const slice = (text || '').replace(/\s+/g, ' ').trim().slice(0, 100);
  return crypto.createHash('md5').update(slice).digest('hex').slice(0, 8);
}

// ─── DOM extraction (runs in Playwright page context) ─────────────────────────

const DOM_EXTRACTOR = () => {
  const BLOCK_TAGS = new Set(['section', 'div', 'article', 'nav', 'header', 'footer', 'aside', 'form', 'ul', 'table', 'main']);
  const MIN_HEIGHT = 30;

  function normalizeClass(cls) {
    if (/^[a-f0-9]{6,}$/i.test(cls)) return null;
    return cls.replace(/-[a-f0-9]{5,}$/i, '-*')
              .replace(/-\d+$/,            '-*');
  }

  function normalizeClasses(classList) {
    const result = [];
    for (const cls of classList) {
      const n = normalizeClass(cls);
      if (n) result.push(n);
    }
    return result.sort();
  }

  function textHash(text) {
    const slice = (text || '').replace(/\s+/g, ' ').trim().slice(0, 100);
    // Simple hash without crypto (browser context)
    let h = 0;
    for (let i = 0; i < slice.length; i++) {
      h = ((h << 5) - h + slice.charCodeAt(i)) >>> 0;
    }
    return h.toString(16);
  }

  function extractElement(el) {
    const tag = el.tagName.toLowerCase();
    if (!BLOCK_TAGS.has(tag)) return null;

    const rect = el.getBoundingClientRect();
    if (rect.height < MIN_HEIGHT) return null;

    // Normalized classes
    const rawClasses = Array.from(el.classList);
    const classes = normalizeClasses(rawClasses);

    // Direct children tag sequence (only block/meaningful tags)
    const childTags = Array.from(el.children).map(c => c.tagName.toUpperCase());

    // Build fingerprint string
    const classStr = classes.length ? '.' + classes.join('.') : '';
    const childStr = childTags.length ? ' > [' + childTags.join(',') + ']' : '';
    const fingerprint = `${tag.toUpperCase()}${classStr}${childStr}`;

    // Text content (first 100 chars)
    const textContent = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 200);
    const tHash = textHash(textContent);

    // Count images
    const imgCount = el.querySelectorAll('img').length;

    // Extract varying attributes for prop detection
    const attrs = {};
    const img = el.querySelector('img');
    if (img) {
      attrs.imgSrc = img.getAttribute('src') || '';
      attrs.imgAlt = img.getAttribute('alt') || '';
    }
    const a = el.querySelector('a');
    if (a) attrs.href = a.getAttribute('href') || '';

    // Outer HTML (truncated for large elements)
    let html = el.outerHTML || '';
    if (html.length > 8000) html = html.slice(0, 8000) + '<!-- truncated -->';

    return {
      fingerprint,
      tag,
      classes,
      rawClasses,
      childTags,
      rect: { x: Math.round(rect.x), y: Math.round(rect.y), width: Math.round(rect.width), height: Math.round(rect.height) },
      textContent: textContent.slice(0, 200),
      textHash: tHash,
      imgCount,
      attrs,
      html,
    };
  }

  // Walk the DOM tree
  const results = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);
  let node = walker.nextNode();
  while (node) {
    try {
      const extracted = extractElement(node);
      if (extracted) results.push(extracted);
    } catch (e) { /* skip */ }
    node = walker.nextNode();
  }

  return results;
};

// ─── Prop detection ────────────────────────────────────────────────────────────

/**
 * Given a list of occurrence objects (each with attrs, textContent, etc.),
 * detect which fields vary across occurrences → those become props.
 */
function detectProps(occurrences) {
  if (occurrences.length < 2) return [];

  const props = [];
  const fields = [
    { key: 'imgSrc',  attrPath: 'attrs.imgSrc',  type: 'src',  name: 'image' },
    { key: 'imgAlt',  attrPath: 'attrs.imgAlt',  type: 'alt',  name: 'imageAlt' },
    { key: 'href',    attrPath: 'attrs.href',    type: 'href', name: 'link' },
  ];

  for (const field of fields) {
    const values = occurrences.map(o => {
      const parts = field.attrPath.split('.');
      let v = o;
      for (const p of parts) v = v?.[p];
      return v || '';
    });
    const unique = new Set(values.filter(Boolean));
    if (unique.size > 1) {
      props.push({ name: field.name, type: field.type, varies: true });
    }
  }

  // Text content variation
  const texts = occurrences.map(o => o.textContent || '');
  const uniqueTexts = new Set(texts.filter(Boolean));
  if (uniqueTexts.size > 1) {
    // Sub-classify as title, description, etc.
    // Simple heuristic: short = title, long = description
    const avgLen = texts.reduce((a, b) => a + b.length, 0) / texts.length;
    if (avgLen < 60) {
      props.push({ name: 'title', type: 'text', varies: true });
    } else {
      props.push({ name: 'content', type: 'text', varies: true });
    }
  }

  // Image count variation
  const imgCounts = occurrences.map(o => o.imgCount);
  const allSameImgCount = imgCounts.every(c => c === imgCounts[0]);
  if (!allSameImgCount && imgCounts.some(c => c > 0)) {
    // Already covered by imgSrc usually, skip
  }

  return props;
}

// ─── Name suggestion ───────────────────────────────────────────────────────────

/**
 * Suggest a component name from fingerprint / classes.
 */
function suggestName(fingerprint, classes, tag) {
  // Prefer meaningful class names (skip utility classes)
  // Skip generic utility class names and framework prefixes
  const SKIP = new Set(['container', 'wrapper', 'inner', 'content', 'row', 'col', 'column',
                        'flex', 'grid', 'block', 'item', 'section', 'wrap', 'box']);
  // Framework prefixes to skip (auto-generated, not meaningful for naming)
  const SKIP_PREFIXES = ['elementor', 'et_pb', 'wp-block', 'vc_', 'fl-', 'divi-',
                         'avada-', 'fusion-', 'bb-', 'ct-', 'oxygen-'];

  const candidates = classes.filter(c => {
    const base = c.replace(/-\*$/, '');
    return base.length > 2 && !SKIP.has(base) && 
           !SKIP_PREFIXES.some(prefix => base.startsWith(prefix));
  });

  if (candidates.length > 0) {
    // Pick shortest meaningful one
    const best = candidates.sort((a, b) => a.length - b.length)[0];
    return best.replace(/-\*$/, '');
  }

  // Fall back to tag name
  return tag;
}

// ─── Main ──────────────────────────────────────────────────────────────────────

(async () => {
  console.log('🔍 detect-components.js starting...');

  // Load pages.json
  const pagesData = JSON.parse(fs.readFileSync(pagesJsonPath, 'utf-8'));
  const pages = pagesData.pages || [];
  const totalPages = pages.length;
  console.log(`📄 ${totalPages} pages to analyze`);

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });

  // ── Phase 1: Extract DOM fingerprints from each page ──────────────────────

  // allPageFingerprints[pageIdx] = { url, path, elements: [...] }
  const allPageData = [];

  for (let i = 0; i < pages.length; i++) {
    const { url, path: pagePath } = pages[i];
    console.log(`  [${i + 1}/${totalPages}] Loading ${url}`);

    try {
      const ctx = await browser.newContext();
      const page = await ctx.newPage();
      await page.setViewportSize({ width: 1280, height: 900 });
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
      await page.waitForTimeout(2000);

      const elements = await page.evaluate(DOM_EXTRACTOR);
      allPageData.push({ url, path: pagePath, elements });
      console.log(`     → ${elements.length} block elements extracted`);
      await ctx.close();
    } catch (err) {
      console.error(`     ⚠ Failed to load ${url}: ${err.message}`);
      allPageData.push({ url, path: pagePath, elements: [] });
    }
  }

  await browser.close();

  // ── Phase 2: Group fingerprints across pages ───────────────────────────────

  // crossPageMap[fingerprint] = { pages: Set<pageIdx>, occurrences: [{pageIdx, element}] }
  const crossPageMap = new Map();

  for (let pi = 0; pi < allPageData.length; pi++) {
    const { elements } = allPageData[pi];
    // Track fingerprints already seen on THIS page (for cross-page, one per page)
    const seenOnPage = new Set();

    for (const el of elements) {
      if (!crossPageMap.has(el.fingerprint)) {
        crossPageMap.set(el.fingerprint, { pages: new Set(), occurrences: [] });
      }
      const entry = crossPageMap.get(el.fingerprint);
      entry.occurrences.push({ pageIdx: pi, element: el });
      seenOnPage.add(el.fingerprint);
    }
    // Count distinct pages
    for (const fp of seenOnPage) {
      crossPageMap.get(fp).pages.add(pi);
    }
  }

  // ── Phase 3: Find within-page patterns ────────────────────────────────────

  // withinPageMap[fingerprint] = { pageIdx: count }
  // Only for fingerprints appearing 2+ times on a SINGLE page
  const withinPageCounts = new Map(); // fingerprint → Map<pageIdx, count>

  for (let pi = 0; pi < allPageData.length; pi++) {
    const { elements } = allPageData[pi];
    const pageFpCount = new Map();
    for (const el of elements) {
      pageFpCount.set(el.fingerprint, (pageFpCount.get(el.fingerprint) || 0) + 1);
    }
    for (const [fp, count] of pageFpCount.entries()) {
      if (count >= 2) {
        if (!withinPageCounts.has(fp)) withinPageCounts.set(fp, new Map());
        withinPageCounts.get(fp).set(pi, count);
      }
    }
  }

  // ── Phase 4: Rank and classify ────────────────────────────────────────────

  const components = [];
  const processed = new Set();

  for (const [fp, crossData] of crossPageMap.entries()) {
    if (processed.has(fp)) continue;
    processed.add(fp);

    const pagesAppeared = crossData.pages.size;
    const allOccurrences = crossData.occurrences;

    // Within-page max count
    let maxWithinPage = 1;
    let withinPageTotal = 0;
    let withinPageMap = {};
    if (withinPageCounts.has(fp)) {
      const wpMap = withinPageCounts.get(fp);
      for (const [pidx, cnt] of wpMap.entries()) {
        if (cnt > maxWithinPage) maxWithinPage = cnt;
        withinPageTotal += cnt;
        withinPageMap[allPageData[pidx].path] = cnt;
      }
    }

    const totalOccurrences = allOccurrences.length;

    // Classification
    let classification;
    const crossPageRatio = pagesAppeared / totalPages;

    if (crossPageRatio >= 0.5) {
      classification = 'cross-page-component';
    } else if (maxWithinPage >= 3) {
      classification = 'within-page-component';
    } else if (pagesAppeared >= 2) {
      classification = 'shared-widget';
    } else if (maxWithinPage >= 2) {
      classification = 'within-page-component';
    } else {
      classification = 'one-off';
    }

    // Skip genuine one-offs with single occurrence unless cross-page
    if (classification === 'one-off' && totalOccurrences === 1) continue;

    // Get representative element (from page with most content)
    // For cross-page: pick the occurrence from the page with most elements
    let canonicalEl = allOccurrences[0]?.element;
    if (classification === 'cross-page-component') {
      let bestPageCount = 0;
      for (const occ of allOccurrences) {
        const pageElementCount = allPageData[occ.pageIdx].elements.length;
        if (pageElementCount > bestPageCount) {
          bestPageCount = pageElementCount;
          canonicalEl = occ.element;
        }
      }
    }

    if (!canonicalEl) continue;

    // Detect props from occurrences
    const props = detectProps(allOccurrences.map(o => o.element));

    // Suggest name
    const name = suggestName(fp, canonicalEl.classes, canonicalEl.tag);

    // Pages list
    const pagesList = [...crossData.pages].map(pi => allPageData[pi].path);

    const component = {
      fingerprint: fp,
      frequency: {
        crossPage: pagesAppeared,
        withinPage: maxWithinPage,
        totalOccurrences,
      },
      classification,
      suggestedName: name,
      props,
      sampleHTML: canonicalEl.html,
      pages: pagesList,
    };

    // For within-page components, add all prop values
    if (classification === 'within-page-component' && allOccurrences.length > 1) {
      component.propValues = allOccurrences.slice(0, 5).map(occ => ({
        page: allPageData[occ.pageIdx].path,
        text: occ.element.textContent?.slice(0, 80),
        imgSrc: occ.element.attrs?.imgSrc,
        href: occ.element.attrs?.href,
      }));
    }

    components.push(component);
  }

  // Sort by totalOccurrences descending
  components.sort((a, b) => b.frequency.totalOccurrences - a.frequency.totalOccurrences);

  // ── Phase 5: Output manifest ───────────────────────────────────────────────

  // Separate into groups for summary
  const crossPageComponents = components.filter(c => c.classification === 'cross-page-component');
  const withinPageComponents = components.filter(c => c.classification === 'within-page-component');
  const sharedWidgets = components.filter(c => c.classification === 'shared-widget');
  const oneOffs = components.filter(c => c.classification === 'one-off');

  const manifest = {
    meta: {
      generatedAt: new Date().toISOString(),
      pagesAnalyzed: totalPages,
      totalComponentsDetected: components.length,
    },
    summary: {
      crossPageComponents: crossPageComponents.length,
      withinPageComponents: withinPageComponents.length,
      sharedWidgets: sharedWidgets.length,
      oneOffs: oneOffs.length,
    },
    // Main components (exclude one-offs from top-level)
    components: components.filter(c => c.classification !== 'one-off'),
    // Include one-offs separately for reference
    oneOffs: oneOffs.slice(0, 20),
  };

  fs.writeFileSync(outputPath, JSON.stringify(manifest, null, 2));

  console.log('\n✅ Component detection complete!');
  console.log(`   Components detected: ${manifest.components.length}`);
  console.log(`   Cross-page: ${crossPageComponents.length}`);
  console.log(`   Within-page: ${withinPageComponents.length}`);
  console.log(`   Shared widgets: ${sharedWidgets.length}`);
  console.log(`   Output: ${outputPath}`);
  console.log('\nTop 10 components:');
  for (const c of manifest.components.slice(0, 10)) {
    console.log(`   ${c.suggestedName}: ${c.frequency.totalOccurrences}x (${c.classification})`);
    for (const p of (c.props || [])) {
      console.log(`     - ${p.name} (${p.type})`);
    }
  }
})().catch(err => {
  console.error('Fatal error:', err);
  process.exit(1);
});
