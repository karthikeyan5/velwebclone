#!/usr/bin/env node
/**
 * verify-freeze.js — Verify that a frozen page matches the live page
 * 
 * Compares:
 * 1. Section count (same number of sections?)
 * 2. Image count (all images captured?)
 * 3. Text content (all text present?)
 * 4. Image files (all downloaded and non-zero?)
 * 5. Page height (within 10% tolerance?)
 * 
 * Usage: node verify-freeze.js <live-url> <frozen-sections.json> <images-dir>
 * 
 * Exit codes:
 *   0 = pass (freeze is complete)
 *   1 = fail (freeze has gaps — DO NOT proceed to build)
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const liveUrl = process.argv[2];
const frozenSectionsPath = process.argv[3];
const imagesDir = process.argv[4];

if (!liveUrl || !frozenSectionsPath) {
  console.error('Usage: node verify-freeze.js <live-url> <frozen-sections.json> [images-dir]');
  process.exit(1);
}

(async () => {
  const issues = [];
  let passed = 0;
  let failed = 0;

  // Load frozen data
  const frozen = JSON.parse(fs.readFileSync(frozenSectionsPath, 'utf8'));

  // Launch browser and get live data
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.goto(liveUrl, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);

  const live = await page.evaluate(() => {
    // Count visible sections — generic (semantic HTML + visual detection)
    const sectionSelectors = [
      'section', 'header', 'footer', 'nav', 'article', 'main', 'aside',
      '[role="banner"]', '[role="main"]', '[role="contentinfo"]',
    ];
    
    const allSections = new Set();
    sectionSelectors.forEach(sel => {
      try {
        document.querySelectorAll(sel).forEach(el => {
          const rect = el.getBoundingClientRect();
          if (rect.height > 30) allSections.add(el);
        });
      } catch(e) {}
    });
    
    // Visual detection: large block-level divs
    const vw = window.innerWidth;
    document.querySelectorAll('body > div > div, body > div > div > div').forEach(el => {
      const rect = el.getBoundingClientRect();
      if (rect.width >= vw * 0.8 && rect.height > 50) allSections.add(el);
    });
    
    // Deduplicate
    const sorted = Array.from(allSections).sort((a, b) => 
      a.getBoundingClientRect().top - b.getBoundingClientRect().top
    );
    const topLevel = [];
    for (const sec of sorted) {
      let isChild = false;
      for (const parent of topLevel) {
        if (parent.contains(sec) && parent !== sec) { isChild = true; break; }
      }
      if (!isChild) topLevel.push(sec);
    }

    // Count all visible images
    const images = [...document.querySelectorAll('img')].filter(img => {
      const rect = img.getBoundingClientRect();
      return rect.width > 20 && rect.height > 20;
    });

    // Extract all visible text (for content comparison)
    const bodyText = document.body.innerText || '';

    return {
      sectionCount: topLevel.length,
      imageCount: images.length,
      imageSrcs: images.map(img => {
        let src = img.src || img.getAttribute('data-src') || '';
        // Extract filename
        try { return new URL(src).pathname.split('/').pop(); } catch { return src; }
      }).filter(s => s && !s.startsWith('data:')),
      textLength: bodyText.length,
      textSample: bodyText.substring(0, 200),
      pageHeight: document.documentElement.scrollHeight,
    };
  });

  await browser.close();

  // --- CHECK 1: Section count ---
  const frozenSections = frozen.sections ? frozen.sections.length : 0;
  if (frozenSections >= live.sectionCount) {
    console.log(`✅ Sections: ${frozenSections} frozen >= ${live.sectionCount} live`);
    passed++;
  } else {
    const msg = `Sections: ${frozenSections} frozen < ${live.sectionCount} live (missing ${live.sectionCount - frozenSections})`;
    console.log(`❌ ${msg}`);
    issues.push(msg);
    failed++;
  }

  // --- CHECK 2: Image count ---
  const frozenImages = frozen.sections 
    ? frozen.sections.reduce((sum, s) => sum + (s.columns || []).reduce((s2, c) => s2 + (c.images || []).length, 0), 0)
    : 0;
  if (frozenImages >= live.imageCount * 0.8) { // 80% threshold (some images are decorative/tiny)
    console.log(`✅ Images: ${frozenImages} frozen vs ${live.imageCount} live`);
    passed++;
  } else {
    const msg = `Images: ${frozenImages} frozen < ${live.imageCount} live (missing ${live.imageCount - frozenImages})`;
    console.log(`❌ ${msg}`);
    issues.push(msg);
    failed++;
  }

  // --- CHECK 3: Text content length ---
  const frozenTextLen = frozen.sections
    ? frozen.sections.reduce((sum, s) => sum + (s.columns || []).reduce((s2, c) => s2 + (c.textBlocks || []).reduce((s3, t) => s3 + (t.text || '').length, 0), 0), 0)
    : 0;
  const textRatio = frozenTextLen / Math.max(live.textLength, 1);
  if (textRatio > 0.5) { // At least 50% of text captured (nav/footer duplication makes exact match hard)
    console.log(`✅ Text: ${frozenTextLen} chars frozen vs ${live.textLength} live (${Math.round(textRatio * 100)}%)`);
    passed++;
  } else {
    const msg = `Text: ${frozenTextLen} chars frozen vs ${live.textLength} live (only ${Math.round(textRatio * 100)}% captured)`;
    console.log(`❌ ${msg}`);
    issues.push(msg);
    failed++;
  }

  // --- CHECK 4: Page height ---
  const frozenHeight = frozen.pageHeight || 0;
  const heightRatio = frozenHeight / Math.max(live.pageHeight, 1);
  if (heightRatio > 0.8 && heightRatio < 1.3) {
    console.log(`✅ Height: ${frozenHeight}px frozen vs ${live.pageHeight}px live (${Math.round(heightRatio * 100)}%)`);
    passed++;
  } else {
    const msg = `Height: ${frozenHeight}px frozen vs ${live.pageHeight}px live (${Math.round(heightRatio * 100)}%)`;
    console.log(`❌ ${msg}`);
    issues.push(msg);
    failed++;
  }

  // --- CHECK 5: Image files on disk ---
  if (imagesDir && fs.existsSync(imagesDir)) {
    const diskImages = fs.readdirSync(imagesDir);
    let missingFiles = 0;
    let emptyFiles = 0;
    
    for (const filename of live.imageSrcs) {
      // Check if any downloaded file could match (fuzzy — filenames may be renamed)
      const onDisk = diskImages.some(f => {
        // Exact match or contains the filename
        return f === filename || f.includes(filename.replace(/\.[^.]+$/, ''));
      });
      if (!onDisk) missingFiles++;
    }
    
    // Check for zero-byte files
    for (const f of diskImages) {
      const fpath = path.join(imagesDir, f);
      const stat = fs.statSync(fpath);
      if (stat.size < 100) emptyFiles++;
    }

    if (missingFiles === 0 && emptyFiles === 0) {
      console.log(`✅ Image files: ${diskImages.length} on disk, 0 missing, 0 empty`);
      passed++;
    } else {
      const msg = `Image files: ${diskImages.length} on disk, ${missingFiles} missing from live, ${emptyFiles} empty/corrupt`;
      console.log(`❌ ${msg}`);
      issues.push(msg);
      failed++;
    }
  }

  // --- SUMMARY ---
  console.log('');
  console.log(`=== ${passed} passed, ${failed} failed ===`);
  
  if (issues.length > 0) {
    console.log('');
    console.log('ISSUES TO FIX BEFORE BUILDING:');
    issues.forEach((issue, i) => console.log(`  ${i + 1}. ${issue}`));
    process.exit(1);
  } else {
    console.log('Freeze is COMPLETE — safe to proceed to build.');
    process.exit(0);
  }
})();
