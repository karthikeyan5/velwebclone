#!/usr/bin/env node
/**
 * score-page.js — Score a cloned page against its original
 * 
 * Usage: node score-page.js <original-url> <clone-url> [--output-dir <dir>]
 * 
 * Scores at two viewports:
 *   Desktop: 1280x800
 *   Mobile:  375x812
 * 
 * Metrics: RMSE, PHASH
 * Screenshots saved to output dir for manual review.
 */

const { chromium } = require('playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const origUrl = process.argv[2];
const cloneUrl = process.argv[3];
const outputIdx = process.argv.indexOf('--output-dir');
const outputDir = outputIdx !== -1 ? process.argv[outputIdx + 1] : '/tmp/score-output';

if (!origUrl || !cloneUrl) {
  console.error('Usage: node score-page.js <original-url> <clone-url> [--output-dir <dir>]');
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });

const viewports = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile', width: 375, height: 812 },
];

async function captureScreenshot(browser, url, filePath, viewport) {
  const page = await browser.newPage({ viewport });
  try {
    await page.goto(url, { waitUntil: 'networkidle', timeout: 45000 });
  } catch (e) {
    if (e.message && e.message.includes('Timeout')) {
      console.log(`  ⚠️  networkidle timeout for ${url} — retrying with domcontentloaded`);
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
      await page.waitForTimeout(5000);
    } else {
      throw e;
    }
  }
  // Wait for fonts, then IMMEDIATELY freeze all animations
  await page.evaluate(() => document.fonts.ready);
  await page.evaluate(() => {
    // Stop CSS animations and transitions ASAP
    const style = document.createElement('style');
    style.textContent = '*, *::before, *::after { animation: none !important; transition: none !important; animation-delay: 0s !important; transition-delay: 0s !important; animation-play-state: paused !important; }';
    document.head.appendChild(style);
    // Kill ALL intervals and timeouts (stops carousels, sliders, auto-advance)
    const maxId = setTimeout(() => {}, 0);
    for (let i = 0; i < maxId; i++) { clearInterval(i); clearTimeout(i); }
    // Pause any videos
    document.querySelectorAll('video').forEach(v => v.pause());
  });
  // Fix slider widths — Slick/Owl/Swiper may have set wrong pixel values
  await page.evaluate(() => {
    // Slick
    const slickList = document.querySelector('.slick-list');
    if (slickList) {
      const w = slickList.offsetWidth;
      document.querySelectorAll('.slick-slide').forEach(s => s.style.setProperty('width', w + 'px', 'important'));
      const track = document.querySelector('.slick-track');
      if (track) track.style.width = (w * document.querySelectorAll('.slick-slide').length) + 'px';
    }
    // Owl Carousel
    const owlStage = document.querySelector('.owl-stage');
    if (owlStage) {
      const owlW = owlStage.parentElement?.offsetWidth;
      if (owlW) document.querySelectorAll('.owl-item').forEach(s => s.style.setProperty('width', owlW + 'px', 'important'));
    }
    // Swiper
    const swiperWrap = document.querySelector('.swiper-wrapper');
    if (swiperWrap) {
      const sw = swiperWrap.parentElement?.offsetWidth;
      if (sw) document.querySelectorAll('.swiper-slide').forEach(s => s.style.setProperty('width', sw + 'px', 'important'));
    }
  });
  await page.waitForTimeout(500);
  // Scroll to trigger lazy-loaded images (animations already frozen)
  await page.evaluate(async () => {
    const h = document.body.scrollHeight;
    for (let i = 0; i < h; i += 400) {
      window.scrollTo(0, i);
      await new Promise(r => setTimeout(r, 150));
    }
    window.scrollTo(0, 0);
    await new Promise(r => setTimeout(r, 1500));
  });
  await page.screenshot({ path: filePath, fullPage: true, timeout: 120000 });
  await page.close();
}

function computeMetrics(origPng, clonePng, diffPng, vpWidth) {
  const origH = parseInt(execSync(`identify -format "%h" "${origPng}"`).toString().trim());
  const cloneH = parseInt(execSync(`identify -format "%h" "${clonePng}"`).toString().trim());
  const minH = Math.min(origH, cloneH);

  // Crop both to same height (CROP method, never squish)
  execSync(`convert "${origPng}" -crop "${vpWidth}x${minH}+0+0" +repage /tmp/_score_o.png`);
  execSync(`convert "${clonePng}" -crop "${vpWidth}x${minH}+0+0" +repage /tmp/_score_c.png`);

  // RMSE
  const rmseOut = execSync(`compare -metric RMSE /tmp/_score_o.png /tmp/_score_c.png "${diffPng}" 2>&1 || true`).toString();
  const rmseMatch = rmseOut.match(/\(([\d.]+)\)/);
  const rmse = rmseMatch ? parseFloat(rmseMatch[1]) : null;

  // PHASH
  const phashOut = execSync(`compare -metric PHASH /tmp/_score_o.png /tmp/_score_c.png null: 2>&1 || true`).toString();
  const phash = parseFloat(phashOut) || null;

  return { rmse, phash, origH, cloneH, croppedH: minH };
}

(async () => {
  const browser = await chromium.launch();
  const results = {};

  for (const vp of viewports) {
    const origPng = path.join(outputDir, `original-${vp.name}.png`);
    const clonePng = path.join(outputDir, `clone-${vp.name}.png`);
    const diffPng = path.join(outputDir, `diff-${vp.name}.png`);

    console.log(`Capturing ${vp.name} (${vp.width}x${vp.height})...`);
    await captureScreenshot(browser, origUrl, origPng, vp);
    await captureScreenshot(browser, cloneUrl, clonePng, vp);

    const metrics = computeMetrics(origPng, clonePng, diffPng, vp.width);
    results[vp.name] = metrics;

    const status = metrics.rmse <= 0.3 ? '✅' : '⚠️';
    console.log(`  ${status} RMSE: ${metrics.rmse?.toFixed(4)} | PHASH: ${metrics.phash?.toFixed(1)} | Heights: ${metrics.origH}→${metrics.cloneH}`);
  }

  await browser.close();

  // Save results
  fs.writeFileSync(path.join(outputDir, 'scores.json'), JSON.stringify(results, null, 2));
  console.log(`\nResults saved to ${outputDir}/scores.json`);
  console.log(`Screenshots: ${outputDir}/`);
})();
