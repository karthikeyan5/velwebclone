#!/usr/bin/env node
/**
 * score-components.js — Element-level component RMSE scoring
 *
 * Usage: node score-components.js <original-url> <clone-url> <output-dir>
 *
 * Screenshots header and footer elements from both pages, compares them
 * with ImageMagick RMSE, and reports pass/fail per component.
 */

const { chromium } = require('playwright');
const fs   = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const originalUrl = process.argv[2];
const cloneUrl    = process.argv[3];
const outputDir   = process.argv[4];

if (!originalUrl || !cloneUrl || !outputDir) {
  console.error('Usage: node score-components.js <original-url> <clone-url> <output-dir>');
  process.exit(1);
}

const RMSE_THRESHOLD = 0.3;

// ---- helpers ----

/**
 * Find the best header element on the page using heuristics.
 * Priority: <nav>, sticky/fixed element, first child of <body>.
 */
async function findHeader(page) {
  return page.evaluateHandle(() => {
    // 1. First <nav> element
    const nav = document.querySelector('nav');
    if (nav) return nav;

    // 2. First element with sticky/fixed position
    const all = Array.from(document.body.children);
    for (const el of all) {
      const style = window.getComputedStyle(el);
      if (style.position === 'sticky' || style.position === 'fixed') return el;
    }

    // 3. First direct child of body
    return document.body.firstElementChild || document.body;
  });
}

/**
 * Find the best footer element on the page using heuristics.
 * Priority: <footer>, last major element containing copyright text.
 */
async function findFooter(page) {
  return page.evaluateHandle(() => {
    // 1. <footer> element
    const footer = document.querySelector('footer');
    if (footer) return footer;

    // 2. Last major element (>100px tall) containing © or "rights reserved"
    const children = Array.from(document.body.children).reverse();
    for (const el of children) {
      const r = el.getBoundingClientRect();
      if (r.height < 100) continue;
      const text = (el.textContent || '').toLowerCase();
      if (text.includes('©') || text.includes('rights reserved') || text.includes('copyright')) {
        return el;
      }
    }

    // 3. Last direct child of body
    return document.body.lastElementChild || document.body;
  });
}

/**
 * Get element bounding box dimensions as a string "WxH".
 */
async function elementSize(page, handle) {
  const box = await handle.boundingBox();
  if (!box) return '?x?';
  return `${Math.round(box.width)}x${Math.round(box.height)}`;
}

/**
 * Screenshot an element handle to a file path.
 */
async function screenshotElement(handle, filePath) {
  await handle.screenshot({ path: filePath });
}

/**
 * Run ImageMagick RMSE comparison. Returns the RMSE float value.
 * If images differ in size, crops the larger to match the smaller first.
 */
function runRmse(imgA, imgB, diffOut) {
  // Get dimensions of both images
  function getDims(img) {
    try {
      const out = execSync(`identify -format "%wx%h" "${img}" 2>/dev/null`, { encoding: 'utf8' });
      const [w, h] = out.trim().split('x').map(Number);
      return { w, h };
    } catch { return null; }
  }

  const dimA = getDims(imgA);
  const dimB = getDims(imgB);

  let compareA = imgA;
  let compareB = imgB;

  // Crop to minimum dimensions if they differ
  if (dimA && dimB && (dimA.w !== dimB.w || dimA.h !== dimB.h)) {
    const minW = Math.min(dimA.w, dimB.w);
    const minH = Math.min(dimA.h, dimB.h);
    const cropA = imgA.replace('.png', '-crop.png');
    const cropB = imgB.replace('.png', '-crop.png');
    execSync(`convert "${imgA}" -crop ${minW}x${minH}+0+0 +repage "${cropA}" 2>/dev/null`);
    execSync(`convert "${imgB}" -crop ${minW}x${minH}+0+0 +repage "${cropB}" 2>/dev/null`);
    compareA = cropA;
    compareB = cropB;
  }

  // ImageMagick `compare` exits with code 1 when images differ — that's normal
  // RMSE value is printed to stderr
  let rmseVal = null;
  try {
    execSync(`compare -metric RMSE "${compareA}" "${compareB}" "${diffOut}" 2>/tmp/rmse-stderr.txt`, { stdio: 'pipe' });
  } catch {
    // expected non-zero exit
  }

  try {
    const stderr = fs.readFileSync('/tmp/rmse-stderr.txt', 'utf8');
    // Output looks like: "1234.56 (0.1234)"
    const m = stderr.match(/\(([0-9.]+)\)/);
    if (m) rmseVal = parseFloat(m[1]);
  } catch { /* ignore */ }

  return rmseVal;
}

// ---- screenshot a page's components ----

async function screenshotComponents(browser, url, prefix) {
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });

  console.log(`  🌐 Loading ${url} ...`);
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2000);

  const headerHandle = await findHeader(page);
  const footerHandle = await findFooter(page);

  const headerPath = path.join(outputDir, `${prefix}-header.png`);
  const footerPath = path.join(outputDir, `${prefix}-footer.png`);

  const headerSz = await elementSize(page, headerHandle);
  const footerSz = await elementSize(page, footerHandle);

  await screenshotElement(headerHandle, headerPath);
  await screenshotElement(footerHandle, footerPath);

  await page.close();

  return { headerPath, footerPath, headerSz, footerSz };
}

// ---- main ----

(async () => {
  fs.mkdirSync(outputDir, { recursive: true });

  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox', '--disable-gpu'] });

  const orig  = await screenshotComponents(browser, originalUrl, 'original');
  const clone = await screenshotComponents(browser, cloneUrl,    'clone');

  await browser.close();

  // Compare
  const results = [];

  for (const component of ['header', 'footer']) {
    const origImg  = path.join(outputDir, `original-${component}.png`);
    const cloneImg = path.join(outputDir, `clone-${component}.png`);
    const diffImg  = path.join(outputDir, `diff-${component}.png`);

    const origSz  = component === 'header' ? orig.headerSz  : orig.footerSz;
    const cloneSz = component === 'header' ? clone.headerSz : clone.footerSz;

    if (!fs.existsSync(origImg) || !fs.existsSync(cloneImg)) {
      console.warn(`  ⚠️  Missing screenshot for ${component}`);
      results.push({ component, pass: false, rmse: null, origSz, cloneSz });
      continue;
    }

    const rmse = runRmse(origImg, cloneImg, diffImg);

    results.push({ component, pass: rmse !== null && rmse <= RMSE_THRESHOLD, rmse, origSz, cloneSz });
  }

  // Report
  console.log('\nComponent Scores:');
  let anyFail = false;
  for (const r of results) {
    const icon = r.pass ? '✅' : '⚠️ ';
    const rmseStr = r.rmse !== null ? r.rmse.toFixed(4) : 'ERROR';
    console.log(`  ${icon} ${r.component}: RMSE=${rmseStr} (orig: ${r.origSz}, clone: ${r.cloneSz})`);
    if (!r.pass) anyFail = true;
  }

  process.exit(anyFail ? 1 : 0);
})().catch(err => {
  console.error('  ❌ score-components.js error:', err.message);
  process.exit(1);
});
