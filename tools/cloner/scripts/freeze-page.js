#!/usr/bin/env node
/**
 * freeze-page.js — Playwright-based page freezer (replaces SingleFile)
 *
 * Usage: node freeze-page.js <url> <output-html> <images-dir>
 *
 * Downloads all images as separate files (preserving original names),
 * rewrites the HTML to reference local paths, and saves the result.
 * Unlike SingleFile, images remain as individual files — not base64 blobs.
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const https = require('https');
const http = require('http');
const { URL } = require('url');

const pageUrl   = process.argv[2];
const outputHtml = process.argv[3];
const imagesDir  = process.argv[4];

if (!pageUrl || !outputHtml || !imagesDir) {
  console.error('Usage: node freeze-page.js <url> <output-html> <images-dir>');
  process.exit(1);
}

// ---- helpers ----

function mimeToExt(mime) {
  const map = {
    'image/jpeg': 'jpg',
    'image/jpg':  'jpg',
    'image/png':  'png',
    'image/gif':  'gif',
    'image/webp': 'webp',
    'image/svg+xml': 'svg',
    'image/avif': 'avif',
    'image/bmp':  'bmp',
    'image/tiff': 'tiff',
    'image/ico':  'ico',
    'image/x-icon': 'ico',
  };
  return map[mime.toLowerCase()] || 'img';
}

/**
 * Download a URL to a Buffer. Returns null on error.
 */
function downloadBuffer(rawUrl) {
  return new Promise((resolve) => {
    let parsed;
    try { parsed = new URL(rawUrl); } catch { return resolve(null); }

    const mod = parsed.protocol === 'https:' ? https : http;
    // Use a real browser UA — Google Fonts returns empty CSS for bot-like UAs
    const options = { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36' } };

    const req = mod.get(rawUrl, options, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        return resolve(downloadBuffer(res.headers.location));
      }
      if (res.statusCode !== 200) return resolve(null);

      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => resolve(Buffer.concat(chunks)));
      res.on('error', () => resolve(null));
    });
    req.on('error', () => resolve(null));
    req.setTimeout(15000, () => { req.destroy(); resolve(null); });
  });
}

/**
 * Decode a base64 data-URI → Buffer + ext. Returns null on error.
 */
function decodeDataUri(dataUri) {
  const m = dataUri.match(/^data:(image\/[^;]+);base64,(.+)$/i);
  if (!m) return null;
  const ext = mimeToExt(m[1]);
  const buf = Buffer.from(m[2], 'base64');
  return { buf, ext };
}

/**
 * Decide a safe filename for a remote URL, avoiding collisions.
 */
function safeFilename(rawUrl, usedNames) {
  let base;
  try {
    const u = new URL(rawUrl);
    base = decodeURIComponent(u.pathname.split('/').pop().split('?')[0]) || 'image';
  } catch {
    base = 'image';
  }
  // strip query strings that may have leaked in
  base = base.split('?')[0];
  // ensure it has an extension-ish look; if not, keep as-is
  if (!base) base = 'image';

  let name = base;
  let counter = 2;
  while (usedNames.has(name)) {
    const dot = base.lastIndexOf('.');
    if (dot > 0) {
      name = base.slice(0, dot) + `-${counter}` + base.slice(dot);
    } else {
      name = `${base}-${counter}`;
    }
    counter++;
  }
  usedNames.add(name);
  return name;
}

/**
 * Save a Buffer to imagesDir with the given filename.
 */
function saveImage(filename, buf) {
  fs.writeFileSync(path.join(imagesDir, filename), buf);
}

/**
 * Parse srcset attribute → array of URLs.
 */
function parseSrcset(srcset) {
  return srcset
    .split(',')
    .map(s => s.trim().split(/\s+/)[0])
    .filter(Boolean);
}

// ---- main ----

(async () => {
  fs.mkdirSync(imagesDir, { recursive: true });

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });

  console.log(`  🌐 Navigating to ${pageUrl} ...`);
  try {
    await page.goto(pageUrl, { waitUntil: 'networkidle', timeout: 60000 });
  } catch (e) {
    if (e.message && e.message.includes('Timeout')) {
      console.log(`  ⚠️  networkidle timeout — retrying with domcontentloaded`);
      await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      // Give extra time for assets to load after DOM is ready
      await page.waitForTimeout(5000);
    } else {
      throw e;
    }
  }

  // Scroll to trigger lazy-loaded images
  const pageHeight = await page.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < pageHeight; y += 300) {
    await page.evaluate(y => window.scrollTo(0, y), y);
    await page.waitForTimeout(200);
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.waitForTimeout(2000);

  // Collect all image info from the DOM
  const imageData = await page.evaluate(() => {
    const results = [];

    function addEntry(type, value, elementId) {
      results.push({ type, value, elementId });
    }

    // <img src> — URL and data: URIs
    document.querySelectorAll('img').forEach((img, idx) => {
      const r = img.getBoundingClientRect();
      if (r.width <= 20 || r.height <= 20) return;

      if (img.src) {
        addEntry(img.src.startsWith('data:') ? 'img-data' : 'img-url', img.src, `img:${idx}`);
      }
      // srcset — resolve relative URLs to absolute
      if (img.srcset) {
        img.srcset.split(',').forEach(s => {
          const url = s.trim().split(/\s+/)[0];
          if (url && !url.startsWith('data:')) {
            try { addEntry('img-url', new URL(url, location.href).href, `img:${idx}:srcset`); }
            catch { addEntry('img-url', url, `img:${idx}:srcset`); }
          }
        });
      }
    });

    // <source> inside <picture> — resolve relative URLs to absolute
    document.querySelectorAll('picture source').forEach((src, idx) => {
      if (src.srcset) {
        src.srcset.split(',').forEach(s => {
          const url = s.trim().split(/\s+/)[0];
          if (url && !url.startsWith('data:')) {
            try { addEntry('img-url', new URL(url, location.href).href, `source:${idx}`); }
            catch { addEntry('img-url', url, `source:${idx}`); }
          }
        });
      }
    });

    // inline style background-image
    document.querySelectorAll('[style]').forEach((el, idx) => {
      const bg = el.style.backgroundImage;
      if (!bg) return;
      const m = bg.match(/url\(['"]?([^'")\s]+)['"]?\)/i);
      if (!m) return;
      const val = m[1];
      addEntry(val.startsWith('data:') ? 'bg-data' : 'bg-url', val, `bg:${idx}`);
    });

    // <style> block url() references
    document.querySelectorAll('style').forEach((styleEl, idx) => {
      const text = styleEl.textContent || '';
      const re = /url\(['"]?([^'")\s]+)['"]?\)/gi;
      let m;
      while ((m = re.exec(text)) !== null) {
        const val = m[1];
        if (val.startsWith('data:')) {
          addEntry('css-data', val, `style:${idx}`);
        } else if (val.startsWith('http') || val.startsWith('//')) {
          addEntry('css-url', val, `style:${idx}`);
        } else if (!val.startsWith('#') && !val.startsWith('javascript:')) {
          // Relative URL — resolve against page origin
          try {
            const resolved = new URL(val, location.href).href;
            addEntry('css-url', resolved, `style:${idx}`);
          } catch {}
        }
      }
    });

    return results;
  });

  await browser.close();

  // Deduplicate by value
  const seen = new Set();
  const unique = imageData.filter(e => {
    if (seen.has(e.value)) return false;
    seen.add(e.value);
    return true;
  });

  // Build map: original value → local filename
  const usedNames = new Set();
  // Pre-populate usedNames from existing manifest (prevents filename collisions across pages)
  const existingManifestPath = path.join(path.dirname(outputHtml), 'assets', 'manifest.json');
  if (fs.existsSync(existingManifestPath)) {
    try {
      const existing = JSON.parse(fs.readFileSync(existingManifestPath, 'utf8'));
      for (const localPath of Object.values(existing)) {
        // Extract filename from paths like "assets/css.css" or "images/photo.jpg"
        const fname = path.basename(localPath);
        usedNames.add(fname);
      }
    } catch {}
  }
  const remapTable = new Map(); // original value → 'images/filename'

  let downloaded = 0;
  let extracted  = 0;

  for (const entry of unique) {
    const isData = entry.type.endsWith('-data');

    if (isData) {
      const decoded = decodeDataUri(entry.value);
      if (!decoded) { console.warn(`  ⚠️  Could not decode data URI (${entry.elementId})`); continue; }
      const hash = crypto.createHash('md5').update(decoded.buf).digest('hex').slice(0, 8);
      const filename = `${hash}.${decoded.ext}`;
      if (!usedNames.has(filename)) {
        usedNames.add(filename);
        saveImage(filename, decoded.buf);
        extracted++;
      }
      remapTable.set(entry.value, `images/${filename}`);
    } else {
      // URL-based image — resolve relative/protocol-relative URLs
      let rawUrl = entry.value;
      if (rawUrl.startsWith('//')) rawUrl = 'https:' + rawUrl;
      else if (rawUrl.startsWith('/') || (!rawUrl.startsWith('http') && !rawUrl.startsWith('data:'))) {
        try { rawUrl = new URL(rawUrl, pageUrl).href; } catch {}
      }

      const filename = safeFilename(rawUrl, usedNames);
      const buf = await downloadBuffer(rawUrl);
      if (!buf) {
        console.warn(`  ⚠️  Download failed: ${rawUrl}`);
        continue;
      }
      saveImage(filename, buf);
      remapTable.set(entry.value, `images/${filename}`);
      downloaded++;
    }
  }

  // Re-read HTML for rewriting (get original page HTML)
  // We re-launch quickly just to grab content — or reuse what we have
  const browser2 = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });
  const page2 = await browser2.newPage();
  await page2.setViewportSize({ width: 1280, height: 900 });
  try {
    await page2.goto(pageUrl, { waitUntil: 'networkidle', timeout: 60000 });
  } catch (e) {
    if (e.message && e.message.includes('Timeout')) {
      console.log(`  ⚠️  networkidle timeout on rewrite pass — retrying with domcontentloaded`);
      await page2.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page2.waitForTimeout(5000);
    } else {
      throw e;
    }
  }
  await page2.waitForTimeout(2000);
  
  // Remove third-party chat widgets (WhatsApp/joinchat, tawk.to, crisp, etc.)
  // These are interactive overlays that shouldn't be in a frozen clone
  await page2.evaluate(() => {
    const selectors = [
      '.joinchat', '#joinchat', '[class*="joinchat"]',
      '#tawk-to-widget', '[class*="tawk"]',
      '#crisp-chatbox', '[class*="crisp"]',
      '.fb-customerchat',
      '[class*="livechat"]', '#livechat-widget',
    ];
    for (const sel of selectors) {
      document.querySelectorAll(sel).forEach(el => el.remove());
    }
    document.querySelectorAll('link[id*="joinchat"], style[id*="joinchat"], script[id*="joinchat"]').forEach(el => el.remove());
    
    // Fix slider: Slick JS sets inline pixel widths during init that may be wrong.
    // Simple fix: resize listener + initial correction after load.
    const slickFix = document.createElement('script');
    slickFix.id = 'velclone-slider-fix';
    slickFix.textContent = `
      (function() {
        function fixSlick() {
          var list = document.querySelector('.slick-list');
          if (!list) return;
          var w = list.offsetWidth;
          if (w <= 0) return;
          document.querySelectorAll('.slick-slide').forEach(function(s) {
            s.style.setProperty('width', w + 'px', 'important');
          });
          var track = document.querySelector('.slick-track');
          if (track) {
            var slides = document.querySelectorAll('.slick-slide');
            track.style.width = (w * slides.length) + 'px';
          }
        }
        window.addEventListener('load', function() { setTimeout(fixSlick, 500); });
        window.addEventListener('resize', fixSlick);
      })();
    `;
    document.head.appendChild(slickFix);
  });
  
  // Scroll page2 to trigger scroll-based animations (Webflow IX2, GSAP, AOS, etc.)
  const p2Height = await page2.evaluate(() => document.body.scrollHeight);
  for (let y = 0; y < p2Height; y += 300) {
    await page2.evaluate(y => window.scrollTo(0, y), y);
    await page2.waitForTimeout(100);
  }
  await page2.evaluate(() => window.scrollTo(0, 0));
  await page2.waitForTimeout(2000);

  // Force-reveal elements hidden by scroll-triggered animation initial states
  // This handles Webflow IX2, AOS, GSAP ScrollTrigger, etc.
  const revealedCount = await page2.evaluate(() => {
    let count = 0;
    // Webflow IX2: elements with data-w-id that are hidden
    document.querySelectorAll('[data-w-id]').forEach(el => {
      const style = el.style;
      if (style.opacity === '0' || parseFloat(style.opacity) < 0.1) {
        style.opacity = '1';
        count++;
      }
      if (style.display === 'none') {
        style.display = '';
        count++;
      }
      // Reset wild transforms (elements pushed offscreen)
      if (style.transform && (style.transform.includes('50vw') || style.transform.includes('50vh') || 
          style.transform.includes('-50') || style.transform.includes('100vw'))) {
        style.transform = 'none';
        count++;
      }
    });
    // AOS (Animate On Scroll): reveal [data-aos] elements
    document.querySelectorAll('[data-aos]').forEach(el => {
      el.classList.add('aos-animate');
      if (el.style.opacity === '0') { el.style.opacity = '1'; count++; }
    });
    // Generic: reveal elements with will-change: opacity that are hidden
    document.querySelectorAll('[style*="will-change"]').forEach(el => {
      if (el.style.opacity === '0' || parseFloat(el.style.opacity) < 0.1) {
        el.style.opacity = '1';
        count++;
      }
    });
    return count;
  });
  if (revealedCount > 0) {
    console.log(`  👁️  Revealed ${revealedCount} animation-hidden elements`);
  }

  let html = await page2.content();
  await browser2.close();

  // ── Strip inline JS-set heights (mobile layout fix) ──
  // Remove style="height: XXXpx" attributes that were set by JavaScript during page load.
  // These fixed pixel heights often break responsive behavior on mobile viewports.
  // Keep width, padding, margin, etc. — just remove height constraints.
  html = html.replace(/\sstyle=["']([^"']*?)["']/gi, (match, styleContent) => {
    // Remove height properties but keep everything else
    const cleanedStyle = styleContent
      .replace(/\s*height\s*:\s*[^;]+;?/gi, '')  // Remove height: XXXpx
      .replace(/\s*min-height\s*:\s*[^;]+;?/gi, '')  // Remove min-height: XXXpx  
      .replace(/\s*max-height\s*:\s*[^;]+;?/gi, '')  // Remove max-height: XXXpx
      .replace(/^\s*;\s*/, '')  // Remove leading semicolon
      .replace(/\s*;\s*$/, '')  // Remove trailing semicolon
      .replace(/\s*;\s*;+/g, ';')  // Clean up double semicolons
      .trim();
    
    // If no styles remain, remove the entire style attribute
    if (!cleanedStyle) {
      return '';
    }
    
    return ` style="${cleanedStyle}"`;
  });

  console.log('  📱 Stripped inline height styles for mobile responsiveness');

  // ── Download external CSS files (site-level, deduplicated) ──
  const assetsDir = path.join(path.dirname(outputHtml), 'assets');
  fs.mkdirSync(assetsDir, { recursive: true });
  
  // Track which CSS files we've already downloaded (across pages)
  const assetManifestPath = path.join(assetsDir, 'manifest.json');
  const assetManifest = fs.existsSync(assetManifestPath)
    ? JSON.parse(fs.readFileSync(assetManifestPath, 'utf8'))
    : {};
  
  // Find ALL <link> tags with stylesheet href — collect first, then process
  const allLinkRegex = /<link\b[^>]*>/gi;
  let linkMatch;
  let cssCount = 0;
  const cssLinks = [];

  while ((linkMatch = allLinkRegex.exec(html)) !== null) {
    const tag = linkMatch[0];
    if (!/rel=["']stylesheet["']/i.test(tag) && !/\.css/i.test(tag)) continue;
    const hrefMatch = /\bhref=["']([^"']+)["']/i.exec(tag);
    if (hrefMatch) cssLinks.push(hrefMatch[1]);
  }

  // Also find Google Fonts links (URL doesn't end in .css but serves CSS)
  const allHrefRegex = /<link\b[^>]*>/gi;
  let hrefScan;
  while ((hrefScan = allHrefRegex.exec(html)) !== null) {
    const tag = hrefScan[0];
    const hm = /\bhref=["']([^"']+)["']/i.exec(tag);
    if (!hm) continue;
    const href = hm[1];
    if (href.includes('fonts.googleapis.com') && !cssLinks.includes(href) && href.includes('?')) {
      // Only include Google Fonts links with query params (actual CSS), skip preconnect links
      cssLinks.push(href);
    }
  }

  for (const originalHref of cssLinks) {
    let cssUrl = originalHref.replace(/&amp;/g, '&');  // Decode HTML entities
    if (!cssUrl || cssUrl.startsWith('data:')) continue;
    // Resolve relative URLs against the page URL
    try {
      cssUrl = new URL(cssUrl, pageUrl).href;
    } catch { continue; }
    if (!cssUrl.startsWith('http')) continue;
    
    // Normalize for manifest key — keep query string for Google Fonts (different families = different CSS)
    const isGoogleFonts = cssUrl.includes('fonts.googleapis.com');
    const cssUrlClean = isGoogleFonts ? cssUrl : cssUrl.split('?')[0];
    
    // Skip if already downloaded
    if (assetManifest[cssUrlClean]) {
      const localPath = assetManifest[cssUrlClean];
      html = html.split(originalHref).join(localPath);
      continue;
    }

    // Generate a clean filename from URL path
    const urlPath = new URL(cssUrl).pathname;
    const baseName = path.basename(urlPath, '.css').replace(/[^a-zA-Z0-9_-]/g, '_');
    let cssFilename = baseName + '.css';
    let counter = 2;
    while (usedNames.has(cssFilename)) {
      cssFilename = `${baseName}-${counter}.css`;
      counter++;
    }
    usedNames.add(cssFilename);
    
    const cssBuf = await downloadBuffer(cssUrl);
    if (cssBuf) {
      let cssContent = cssBuf.toString('utf8');
      
      // Download font/image assets referenced in CSS via url()
      const cssUrlRe = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi;
      const assetReplacements = new Map();
      let cssUrlMatch;
      while ((cssUrlMatch = cssUrlRe.exec(cssContent)) !== null) {
        let assetUrl = cssUrlMatch[1];
        if (assetUrl.startsWith('data:') || assetUrl.startsWith('#')) continue;
        if (assetReplacements.has(assetUrl)) continue;
        try {
          const resolved = new URL(assetUrl, cssUrl).href;
          const resolvedClean = resolved.split('?')[0].split('#')[0];
          if (assetManifest[resolvedClean]) {
            assetReplacements.set(assetUrl, `../${assetManifest[resolvedClean]}`);
            continue;
          }
          const assetFilename = safeFilename(resolved, usedNames);
          const assetBuf = await downloadBuffer(resolved);
          if (assetBuf) {
            saveImage(assetFilename, assetBuf);
            assetReplacements.set(assetUrl, `../images/${assetFilename}`);
            assetManifest[resolvedClean] = `images/${assetFilename}`;
            downloaded++;
          }
        } catch (e) { /* skip malformed URLs */ }
      }
      
      // Apply replacements to CSS content
      for (const [orig, repl] of assetReplacements) {
        cssContent = cssContent.split(orig).join(repl);
      }
      
      fs.writeFileSync(path.join(assetsDir, cssFilename), cssContent, 'utf8');
      const localRef = `assets/${cssFilename}`;
      assetManifest[cssUrlClean] = localRef;
      html = html.split(originalHref).join(localRef);
      cssCount++;
    } else {
      console.warn(`  ⚠️  CSS download failed: ${cssUrl.substring(0, 80)}`);
    }
  }
  
  // ── Download external JS files ──
  const jsLinks = [];
  const jsLinkRegex = /<script\b[^>]*>/gi;
  let jsMatch;
  while ((jsMatch = jsLinkRegex.exec(html)) !== null) {
    const srcMatch = /\bsrc=["']([^"']+)["']/i.exec(jsMatch[0]);
    if (srcMatch) jsLinks.push(srcMatch[1]);
  }
  
  let jsCount = 0;
  for (const originalSrc of jsLinks) {
    let jsUrl = originalSrc;
    if (!jsUrl || jsUrl.startsWith('data:')) continue;
    // Resolve relative URLs against the page URL
    try {
      jsUrl = new URL(jsUrl, pageUrl).href;
    } catch { continue; }
    if (!jsUrl.startsWith('http')) continue;
    
    const jsUrlClean = jsUrl.split('?')[0];
    
    if (assetManifest[jsUrlClean]) {
      html = html.split(originalSrc).join(assetManifest[jsUrlClean]);
      continue;
    }
    
    const urlPath = new URL(jsUrl).pathname;
    const baseName = path.basename(urlPath).replace(/[^a-zA-Z0-9_.-]/g, '_') || 'script.js';
    let jsFilename = baseName.endsWith('.js') ? baseName : baseName + '.js';
    let counter = 2;
    while (usedNames.has(jsFilename)) {
      const dot = jsFilename.lastIndexOf('.js');
      jsFilename = jsFilename.slice(0, dot) + `-${counter}.js`;
      counter++;
    }
    usedNames.add(jsFilename);
    
    const jsBuf = await downloadBuffer(jsUrl);
    if (jsBuf) {
      fs.writeFileSync(path.join(assetsDir, jsFilename), jsBuf);
      const localRef = `assets/${jsFilename}`;
      assetManifest[jsUrlClean] = localRef;
      html = html.split(originalSrc).join(localRef);
      jsCount++;
    }
  }

  // Save updated manifest for next page
  fs.writeFileSync(assetManifestPath, JSON.stringify(assetManifest, null, 2));
  if (jsCount > 0) console.log(`  📄 JS: ${jsCount} files downloaded`);

  // Rewrite HTML — replace all known image values with local paths
  // Sort by length descending so longer (more specific) URLs are replaced first
  const sortedEntries = [...remapTable.entries()].sort((a, b) => b[0].length - a[0].length);

  for (const [original, local] of sortedEntries) {
    // Escape for use in regex
    const escaped = original.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    html = html.replace(new RegExp(escaped, 'g'), local);
  }

  // ── Advanced srcset rewriting ──
  // Handle srcset attributes that contain multiple URLs with descriptors (e.g. "img1.jpg 1x, img2.jpg 2x")
  // The simple replacement above might not catch all cases in complex srcset values
  html = html.replace(/\bsrcset=["']([^"']+)["']/gi, (match, srcsetValue) => {
    let rewrittenSrcset = srcsetValue;
    
    // Split srcset by commas, rewrite each URL part
    const srcsetParts = srcsetValue.split(',').map(part => {
      let trimmedPart = part.trim();
      
      // Extract URL (everything before space + descriptor)
      const spaceIndex = trimmedPart.search(/\s+\d+[wx]?$/);
      let url, descriptor = '';
      
      if (spaceIndex !== -1) {
        url = trimmedPart.substring(0, spaceIndex);
        descriptor = trimmedPart.substring(spaceIndex);
      } else {
        url = trimmedPart;
      }
      
      // Rewrite the URL if we have a mapping for it
      for (const [original, local] of sortedEntries) {
        if (url === original) {
          url = local;
          break;
        }
      }
      
      return url + descriptor;
    });
    
    rewrittenSrcset = srcsetParts.join(', ');
    return `srcset="${rewrittenSrcset}"`;
  });

  console.log('  🖼️  Rewrote srcset attributes for responsive images');

  // Ensure output directory exists
  fs.mkdirSync(path.dirname(outputHtml), { recursive: true });
  fs.writeFileSync(outputHtml, html, 'utf8');

  const total = downloaded + extracted;
  console.log(`  ✅ Done: ${downloaded} downloaded, ${extracted} base64 extracted, ${cssCount} CSS files, ${total} total assets`);
})().catch(err => {
  console.error('  ❌ freeze-page.js error:', err.message);
  process.exit(1);
});
