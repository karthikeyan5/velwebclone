/**
 * platform.js — Abstraction layer for browser automation
 * 
 * Provides a unified API for DOM extraction, screenshots, and style computation.
 * Two backends:
 *   - platform-playwright.js (Node.js CLI — current)
 *   - platform-browser.js   (injected via VelBridge proxy — future)
 * 
 * Scripts import this module and get the right backend automatically.
 * 
 * Usage:
 *   const platform = require('./platform');
 *   const session = await platform.launch();
 *   await session.navigate('https://example.com');
 *   const dom = await session.getDOM();
 *   await session.close();
 */

// Detect environment
const isBrowser = typeof window !== 'undefined' && typeof document !== 'undefined';

if (isBrowser) {
  // In browser context, platform-browser.js provides window.VelPlatform.
  // If loaded via bundler that calls require('./platform'), delegate:
  module.exports = {
    launch: async function () {
      if (!window.VelPlatform) {
        throw new Error('platform-browser.js must be loaded before platform.js in the browser.');
      }
      return window.VelPlatform.currentSession();
    },
  };
  return; // stop here — everything below is Node.js / Playwright
}

const { chromium } = require('playwright');

class PlaywrightSession {
  constructor(browser, page) {
    this._browser = browser;
    this._page = page;
  }

  /**
   * Navigate to a URL and wait for network idle
   */
  async navigate(url, options = {}) {
    await this._page.goto(url, {
      waitUntil: options.waitUntil || 'networkidle',
      timeout: options.timeout || 30000,
    });
  }

  /**
   * Scroll to bottom to trigger lazy-loading, then back to top
   */
  async triggerLazyLoad() {
    await this._page.evaluate(async () => {
      const delay = ms => new Promise(r => setTimeout(r, ms));
      const height = document.body.scrollHeight;
      const step = window.innerHeight;
      for (let y = 0; y < height; y += step) {
        window.scrollTo(0, y);
        await delay(200);
      }
      window.scrollTo(0, 0);
      await delay(500);
    });
  }

  /**
   * Get the full DOM HTML (outerHTML of documentElement)
   */
  async getDOM() {
    return this._page.evaluate(() => document.documentElement.outerHTML);
  }

  /**
   * Get innerHTML of body
   */
  async getBodyHTML() {
    return this._page.evaluate(() => document.body.innerHTML);
  }

  /**
   * Get computed styles for all elements matching a selector
   * Returns array of { tag, classes, styles: {prop: value}, rect, attributes }
   */
  async getComputedStyles(selector = '*', properties = null) {
    return this._page.evaluate(({ selector, properties }) => {
      const defaultProps = [
        'display', 'position', 'width', 'height', 'max-width', 'min-width',
        'padding-top', 'padding-right', 'padding-bottom', 'padding-left',
        'margin-top', 'margin-right', 'margin-bottom', 'margin-left',
        'font-size', 'font-weight', 'font-family', 'line-height',
        'color', 'background-color', 'border-radius',
        'text-align', 'vertical-align', 'overflow',
        'flex-direction', 'flex-wrap', 'justify-content', 'align-items',
        'z-index', 'opacity', 'list-style-type',
        'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
        'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
        'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color',
      ];
      const props = properties || defaultProps;
      const elements = document.querySelectorAll(selector);
      const results = [];

      for (const el of elements) {
        const computed = window.getComputedStyle(el);
        const styles = {};
        for (const p of props) {
          const val = computed.getPropertyValue(p);
          if (val) styles[p] = val;
        }
        const rect = el.getBoundingClientRect();
        const attrs = {};
        for (const attr of el.attributes) {
          attrs[attr.name] = attr.value;
        }
        results.push({
          tag: el.tagName.toLowerCase(),
          classes: el.className,
          styles,
          rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          attributes: attrs,
        });
      }
      return results;
    }, { selector, properties });
  }

  /**
   * Get bounding rects for elements matching a selector
   */
  async getBoundingRects(selector) {
    return this._page.evaluate((sel) => {
      return Array.from(document.querySelectorAll(sel)).map(el => {
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          x: rect.x, y: rect.y,
          width: rect.width, height: rect.height,
        };
      });
    }, selector);
  }

  /**
   * Take a screenshot
   */
  async screenshot(options = {}) {
    return this._page.screenshot({
      fullPage: options.fullPage !== false,
      path: options.path,
      type: options.type || 'png',
    });
  }

  /**
   * Get all images on the page
   * Returns array of { src, alt, naturalWidth, naturalHeight, displayWidth, displayHeight }
   */
  async getImages() {
    return this._page.evaluate(() => {
      return Array.from(document.querySelectorAll('img')).map(img => ({
        src: img.src,
        alt: img.alt,
        naturalWidth: img.naturalWidth,
        naturalHeight: img.naturalHeight,
        displayWidth: img.offsetWidth,
        displayHeight: img.offsetHeight,
      }));
    });
  }

  /**
   * Get all unique colors used on the page
   * Returns array of { property, value, count }
   */
  async getUniqueColors() {
    return this._page.evaluate(() => {
      const colorMap = new Map();
      const colorProps = ['color', 'background-color', 'border-top-color', 'border-right-color',
        'border-bottom-color', 'border-left-color'];
      
      for (const el of document.querySelectorAll('*')) {
        const computed = window.getComputedStyle(el);
        for (const prop of colorProps) {
          const val = computed.getPropertyValue(prop);
          if (val && val !== 'rgba(0, 0, 0, 0)' && val !== 'rgb(0, 0, 0)' && val !== 'transparent') {
            const key = `${prop}:${val}`;
            colorMap.set(key, (colorMap.get(key) || 0) + 1);
          }
        }
      }

      return Array.from(colorMap.entries()).map(([key, count]) => {
        const [property, ...valueParts] = key.split(':');
        return { property, value: valueParts.join(':'), count };
      }).sort((a, b) => b.count - a.count);
    });
  }

  /**
   * Run arbitrary JavaScript in the page context
   */
  async evaluate(fn, ...args) {
    return this._page.evaluate(fn, ...args);
  }

  /**
   * Set viewport size
   */
  async setViewport(width, height) {
    await this._page.setViewportSize({ width, height });
  }

  /**
   * Get the Playwright page object (escape hatch for advanced use)
   */
  get page() {
    return this._page;
  }

  /**
   * Close the session
   */
  async close() {
    await this._browser.close();
  }
}

/**
 * Launch a new platform session
 */
async function launch(options = {}) {
  const browser = await chromium.launch({
    headless: true,
    args: ['--no-sandbox', '--disable-setuid-sandbox'],
  });
  const page = await browser.newPage();
  
  if (options.viewport) {
    await page.setViewportSize(options.viewport);
  } else {
    await page.setViewportSize({ width: 1280, height: 800 });
  }

  if (options.userAgent) {
    await page.setExtraHTTPHeaders({ 'User-Agent': options.userAgent });
  }

  return new PlaywrightSession(browser, page);
}

module.exports = { launch };
