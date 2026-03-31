#!/usr/bin/env node
/**
 * extract-computed-styles.js — Extract computed styles from a live website
 * 
 * Usage: node extract-computed-styles.js <url> <output-json>
 * 
 * Visits the URL with Playwright, extracts computed styles for all major
 * UI regions (header, nav, footer, hero, typography, colors), and writes
 * a JSON constraint document that the page builder should follow.
 * 
 * This solves the root cause of style drift in cloned sites: LLMs inventing
 * CSS instead of using extracted values from the original.
 */

const { chromium } = require('playwright');
const fs = require('fs');
const path = require('path');

const url = process.argv[2];
const outputPath = process.argv[3];

if (!url || !outputPath) {
  console.error('Usage: node extract-computed-styles.js <url> <output-json>');
  process.exit(1);
}

async function extractStyles(page) {
  return await page.evaluate(() => {
    const styles = { _extractedAt: new Date().toISOString(), _url: location.href };

    function getCS(el) {
      if (!el) return null;
      const cs = getComputedStyle(el);
      return {
        backgroundColor: cs.backgroundColor,
        color: cs.color,
        fontSize: cs.fontSize,
        fontWeight: cs.fontWeight,
        fontFamily: cs.fontFamily.substring(0, 80),
        height: cs.height,
        width: cs.width,
        padding: cs.padding,
        margin: cs.margin,
        position: cs.position,
        textTransform: cs.textTransform,
        letterSpacing: cs.letterSpacing,
        lineHeight: cs.lineHeight,
        borderRadius: cs.borderRadius,
        boxShadow: cs.boxShadow,
        backgroundPosition: cs.backgroundPosition,
        backgroundSize: cs.backgroundSize,
        backgroundImage: cs.backgroundImage !== 'none' ? cs.backgroundImage.substring(0, 200) : 'none',
      };
    }

    // === HEADER ===
    const header = document.querySelector('header') || document.querySelector('[role="banner"]');
    if (header) {
      styles.header = getCS(header);
      styles.header._tag = header.tagName;
      styles.header._class = header.className.substring(0, 100);
    }

    // === TOPBAR ===
    const topbar = header?.querySelector('[class*=topbar], [class*=top-bar], [class*=header-top]');
    if (topbar) styles.topbar = getCS(topbar);

    // === SITE HEADER / NAV BAR ===
    const siteHeader = document.querySelector('#site-header, .site-header, [class*=main-header]');
    if (siteHeader) styles.siteHeader = getCS(siteHeader);

    // === LOGO ===
    const logos = header?.querySelectorAll('img') || [];
    styles.logos = [];
    logos.forEach((img, i) => {
      if (i < 3) {
        const cs = getComputedStyle(img);
        styles.logos.push({
          src: img.src.split('/').pop(),
          width: cs.width,
          height: cs.height,
          maxHeight: cs.maxHeight,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          display: cs.display,
        });
      }
    });

    // === NAV LINKS ===
    const navContainer = document.querySelector('nav, #site-navigation, .main-navigation');
    if (navContainer) {
      const topLevelLinks = navContainer.querySelectorAll(':scope > ul > li > a, :scope > div > ul > li > a, .menu > li > a');
      styles.navLinks = { items: [], _count: topLevelLinks.length };
      topLevelLinks.forEach((a, i) => {
        if (i < 12) {
          const cs = getComputedStyle(a);
          styles.navLinks.items.push({
            text: a.textContent.trim().substring(0, 30),
            fontSize: cs.fontSize,
            fontWeight: cs.fontWeight,
            fontFamily: cs.fontFamily.substring(0, 50),
            color: cs.color,
            textTransform: cs.textTransform,
            lineHeight: cs.lineHeight,
            padding: cs.padding,
            height: cs.height,
            letterSpacing: cs.letterSpacing,
          });
        }
      });
    }

    // === HERO / SLIDER ===
    const heroSelectors = ['.carousel', '.slider', '.hero', '[class*=slider]', '[class*=banner]', '[class*=hero]'];
    for (const sel of heroSelectors) {
      const el = document.querySelector(sel);
      if (el) {
        const cs = getComputedStyle(el);
        const h = parseInt(cs.height);
        if (h > 200) {
          styles.hero = getCS(el);
          styles.hero._selector = sel;
          styles.hero._class = el.className.substring(0, 100);
          break;
        }
      }
    }

    // === FOOTER ===
    const footer = document.querySelector('footer, #colophon, [role="contentinfo"]');
    if (footer) {
      styles.footer = getCS(footer);
      styles.footer._class = footer.className.substring(0, 100);

      // Find colored sub-sections
      styles.footerSections = [];
      const children = footer.querySelectorAll('*');
      const seen = new Set();
      children.forEach(el => {
        const bg = getComputedStyle(el).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && !seen.has(bg)) {
          seen.add(bg);
          styles.footerSections.push({
            bg,
            color: getComputedStyle(el).color,
            class: el.className.substring(0, 60),
            tag: el.tagName,
          });
        }
      });

      // Footer widget titles
      const widgetTitle = footer.querySelector('.widget-title, h3, h4');
      if (widgetTitle) {
        styles.footerWidgetTitle = getCS(widgetTitle);
      }

      // Footer links
      const footerLink = footer.querySelector('a');
      if (footerLink) {
        styles.footerLink = getCS(footerLink);
      }

      // Footer logo
      const footerLogo = footer.querySelector('img');
      if (footerLogo) {
        const cs = getComputedStyle(footerLogo);
        styles.footerLogo = {
          width: cs.width,
          height: cs.height,
          filter: cs.filter,
          src: footerLogo.src.split('/').pop(),
        };
      }

      // Social icons
      const socials = footer.querySelectorAll('.social-icons a, [class*=social] a');
      styles.socialIcons = [];
      socials.forEach((a, i) => {
        if (i < 5) {
          const cs = getComputedStyle(a);
          styles.socialIcons.push({
            width: cs.width,
            height: cs.height,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            border: cs.border,
            borderRadius: cs.borderRadius,
          });
        }
      });
    }

    // === TYPOGRAPHY ===
    const body = document.body;
    const bodyCS = getComputedStyle(body);
    styles.typography = {
      bodyFont: bodyCS.fontFamily.substring(0, 80),
      bodyFontSize: bodyCS.fontSize,
      bodyColor: bodyCS.color,
      bodyBackground: bodyCS.backgroundColor,
    };

    const h1 = document.querySelector('h1');
    if (h1) styles.typography.h1 = getCS(h1);
    const h2 = document.querySelector('h2');
    if (h2) styles.typography.h2 = getCS(h2);
    const h3 = document.querySelector('h3');
    if (h3) styles.typography.h3 = getCS(h3);

    // === COLOR PALETTE ===
    const colorSet = new Set();
    const sampleElements = document.querySelectorAll('h1,h2,h3,h4,h5,h6,p,a,span,div,section,nav,header,footer,button');
    sampleElements.forEach(el => {
      const cs = getComputedStyle(el);
      colorSet.add(cs.color);
      if (cs.backgroundColor !== 'rgba(0, 0, 0, 0)') colorSet.add(cs.backgroundColor);
    });
    styles.colorPalette = Array.from(colorSet).slice(0, 30);

    return styles;
  });
}

async function extractStickyStyles(page) {
  await page.evaluate(() => window.scrollTo(0, 400));
  await page.waitForTimeout(1000);
  
  return await page.evaluate(() => {
    const r = {};
    const siteHeader = document.querySelector('#site-header, .site-header, [class*=main-header]');
    if (siteHeader) {
      const cs = getComputedStyle(siteHeader);
      r.stickyHeader = {
        position: cs.position,
        height: cs.height,
        backgroundColor: cs.backgroundColor,
        boxShadow: cs.boxShadow,
      };
    }
    const logo = document.querySelector('header img');
    if (logo) {
      const cs = getComputedStyle(logo);
      r.stickyLogo = { width: cs.width, height: cs.height, display: cs.display };
    }
    const navLink = document.querySelector('nav .menu-item > a, nav a');
    if (navLink) {
      const cs = getComputedStyle(navLink);
      r.stickyNavLink = { height: cs.height, fontSize: cs.fontSize, lineHeight: cs.lineHeight };
    }
    return r;
  });
}

async function main() {
  console.log(`🎨 Extracting computed styles from: ${url}`);
  
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(2000);
  
  console.log('  Extracting normal styles...');
  const normalStyles = await extractStyles(page);
  
  console.log('  Extracting sticky header styles...');
  const stickyStyles = await extractStickyStyles(page);
  
  const result = { ...normalStyles, sticky: stickyStyles };
  
  // Also extract from an inner page if homepage
  if (url.replace(/\/$/, '').split('/').length <= 3) {
    // Find a link to an inner page
    const innerUrl = await page.evaluate(() => {
      const links = document.querySelectorAll('nav a[href]');
      for (const a of links) {
        const href = a.href;
        if (href && !href.includes('#') && href !== location.href && href.startsWith(location.origin)) {
          return href;
        }
      }
      return null;
    });
    
    if (innerUrl) {
      console.log(`  Extracting inner page styles from: ${innerUrl}`);
      await page.goto(innerUrl, { waitUntil: 'networkidle', timeout: 60000 });
      await page.waitForTimeout(2000);
      
      const innerStyles = await page.evaluate(() => {
        const r = {};
        // Banner/title bar
        const allDivs = document.querySelectorAll('div, section');
        for (const div of allDivs) {
          const bg = getComputedStyle(div).backgroundImage;
          if (bg && bg !== 'none' && bg.includes('url')) {
            const cs = getComputedStyle(div);
            const h = parseInt(cs.height);
            if (h > 100 && h < 400) {
              r.banner = {
                backgroundPosition: cs.backgroundPosition,
                backgroundSize: cs.backgroundSize,
                height: cs.height,
                backgroundImage: bg.substring(0, 200),
              };
              break;
            }
          }
        }
        return r;
      });
      
      result.innerPage = innerStyles;
    }
  }
  
  fs.writeFileSync(outputPath, JSON.stringify(result, null, 2));
  console.log(`✅ Styles saved to: ${outputPath}`);
  
  await browser.close();
}

main().catch(e => { console.error(e); process.exit(1); });
