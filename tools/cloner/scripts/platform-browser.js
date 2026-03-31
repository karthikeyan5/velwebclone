/**
 * platform-browser.js — In-browser extraction engine for VelBridge proxy
 * 
 * Implements the SAME interface as platform.js (PlaywrightSession) but runs
 * natively in the user's browser. Injected via VelBridge proxy script tag.
 * 
 * In Node.js context: exports { launch } that throws (use platform.js instead).
 * In browser context: exposes window.VelPlatform with the session API.
 * 
 * The session API mirrors PlaywrightSession:
 *   - navigate(url, options)
 *   - triggerLazyLoad()
 *   - getDOM()
 *   - getBodyHTML()
 *   - getComputedStyles(selector, properties)
 *   - getBoundingRects(selector)
 *   - screenshot(options)      → returns canvas data URL (no Playwright)
 *   - getImages()
 *   - getUniqueColors()
 *   - evaluate(fn, ...args)
 *   - setViewport(width, height)
 *   - close()
 * 
 * Additional browser-only methods:
 *   - stabilizePage()          → freeze animations, carousels, videos
 *   - extractStyles()          → fetch external CSS + inline + computed
 *   - extractMeta()            → page meta tags, title, canonical
 *   - detectComponents()       → nav, sliders, forms, galleries
 *   - extractPage()            → full extraction (calls all of the above)
 *   - sendToVelBridge(data)    → POST extraction data to proxy backend
 * 
 * Usage (injected by VelBridge proxy):
 *   const session = window.VelPlatform.currentSession();
 *   const dom = await session.getDOM();
 *   const images = await session.getImages();
 *   const fullData = await session.extractPage();
 *   await session.sendToVelBridge(fullData);
 */

(function () {
  'use strict';

  // ═══════════════════════════════════════════════════════════════════════
  // BROWSER SESSION — mirrors PlaywrightSession from platform.js
  // ═══════════════════════════════════════════════════════════════════════

  class BrowserSession {
    constructor() {
      this._stabilized = false;
      this._originalViewport = {
        width: window.innerWidth,
        height: window.innerHeight,
      };
    }

    // ── Navigation ──────────────────────────────────────────────────────

    /**
     * Navigate to a URL (full page load in browser context).
     * In-browser this is a real navigation — callers should be aware.
     */
    async navigate(url, options = {}) {
      const timeout = options.timeout || 30000;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Navigation timeout')), timeout);
        window.addEventListener(
          'load',
          () => {
            clearTimeout(timer);
            resolve();
          },
          { once: true }
        );
        window.location.href = url;
      });
    }

    /**
     * Scroll to bottom to trigger lazy-loading, then back to top.
     */
    async triggerLazyLoad() {
      const delay = (ms) => new Promise((r) => setTimeout(r, ms));
      const height = document.body.scrollHeight;
      const step = window.innerHeight;
      for (let y = 0; y < height; y += step) {
        window.scrollTo(0, y);
        await delay(200);
      }
      window.scrollTo(0, 0);
      await delay(500);
    }

    // ── DOM Extraction ──────────────────────────────────────────────────

    /**
     * Get the full DOM HTML (outerHTML of documentElement).
     */
    async getDOM() {
      return document.documentElement.outerHTML;
    }

    /**
     * Get innerHTML of body.
     */
    async getBodyHTML() {
      return document.body.innerHTML;
    }

    // ── Style Extraction ────────────────────────────────────────────────

    /**
     * Get computed styles for all elements matching a selector.
     * Returns array of { tag, classes, styles, rect, attributes }.
     * Same signature and output shape as PlaywrightSession.getComputedStyles.
     */
    async getComputedStyles(selector = '*', properties = null) {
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
    }

    /**
     * Get bounding rects for elements matching a selector.
     */
    async getBoundingRects(selector) {
      return Array.from(document.querySelectorAll(selector)).map((el) => {
        const rect = el.getBoundingClientRect();
        return {
          tag: el.tagName.toLowerCase(),
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        };
      });
    }

    // ── Screenshot ──────────────────────────────────────────────────────

    /**
     * Take a screenshot using html2canvas (must be loaded) or return null.
     * Returns a data URL string (not a Buffer like Playwright).
     * options.fullPage (default true), options.type ('png'|'jpeg').
     */
    async screenshot(options = {}) {
      if (typeof html2canvas === 'undefined') {
        console.warn('VelPlatform: html2canvas not loaded — screenshot unavailable');
        return null;
      }
      const canvas = await html2canvas(document.body, {
        useCORS: true,
        allowTaint: true,
        scrollX: 0,
        scrollY: options.fullPage !== false ? -window.scrollY : 0,
        windowWidth: document.documentElement.scrollWidth,
        windowHeight: options.fullPage !== false
          ? document.documentElement.scrollHeight
          : window.innerHeight,
      });
      const mimeType = options.type === 'jpeg' ? 'image/jpeg' : 'image/png';
      return canvas.toDataURL(mimeType);
    }

    // ── Image Extraction ────────────────────────────────────────────────

    /**
     * Get all images on the page.
     * Returns array of { src, alt, naturalWidth, naturalHeight, displayWidth, displayHeight }.
     */
    async getImages() {
      return Array.from(document.querySelectorAll('img'))
        .filter((img) => {
          const r = img.getBoundingClientRect();
          return r.width > 20 && r.height > 20;
        })
        .map((img) => ({
          src: img.src,
          srcset: img.srcset || null,
          alt: img.alt,
          naturalWidth: img.naturalWidth,
          naturalHeight: img.naturalHeight,
          displayWidth: img.offsetWidth,
          displayHeight: img.offsetHeight,
        }));
    }

    /**
     * Get all background images on the page.
     * Returns array of { element, src, width, height }.
     */
    async getBackgroundImages() {
      const results = [];
      document.querySelectorAll('*').forEach((el) => {
        const bg = window.getComputedStyle(el).backgroundImage;
        if (bg && bg !== 'none' && bg.includes('url(')) {
          const rect = el.getBoundingClientRect();
          if (rect.width <= 20 || rect.height <= 20) return;
          results.push({
            element: _selectorFor(el),
            src: bg.replace(/^url\(["']?/, '').replace(/["']?\)$/, ''),
            width: rect.width,
            height: rect.height,
          });
        }
      });
      return results;
    }

    // ── Color Extraction ────────────────────────────────────────────────

    /**
     * Get all unique colors used on the page.
     * Returns array of { property, value, count }.
     */
    async getUniqueColors() {
      const colorMap = new Map();
      const colorProps = [
        'color',
        'background-color',
        'border-top-color',
        'border-right-color',
        'border-bottom-color',
        'border-left-color',
      ];
      for (const el of document.querySelectorAll('*')) {
        const computed = window.getComputedStyle(el);
        for (const prop of colorProps) {
          const val = computed.getPropertyValue(prop);
          if (
            val &&
            val !== 'rgba(0, 0, 0, 0)' &&
            val !== 'rgb(0, 0, 0)' &&
            val !== 'transparent'
          ) {
            const key = `${prop}:${val}`;
            colorMap.set(key, (colorMap.get(key) || 0) + 1);
          }
        }
      }
      return Array.from(colorMap.entries())
        .map(([key, count]) => {
          const [property, ...valueParts] = key.split(':');
          return { property, value: valueParts.join(':'), count };
        })
        .sort((a, b) => b.count - a.count);
    }

    // ── Evaluate ────────────────────────────────────────────────────────

    /**
     * Run arbitrary JavaScript in the page context.
     * In the browser this is just a direct call (no IPC like Playwright).
     */
    async evaluate(fn, ...args) {
      if (typeof fn === 'function') return fn(...args);
      if (typeof fn === 'string') return new Function(fn)();
      throw new Error('evaluate: fn must be a function or string');
    }

    // ── Viewport ────────────────────────────────────────────────────────

    /**
     * Set viewport size (simulated via CSS on the root element).
     * In a real browser the viewport is the window — this is best-effort.
     */
    async setViewport(width, height) {
      document.documentElement.style.width = width + 'px';
      document.documentElement.style.overflow = 'hidden';
      // Allow reflow
      await new Promise((r) => setTimeout(r, 100));
    }

    /**
     * Reset viewport to original size.
     */
    async resetViewport() {
      document.documentElement.style.width = '';
      document.documentElement.style.overflow = '';
    }

    /**
     * Close the session (cleanup injected styles, reset state).
     */
    async close() {
      // Remove injected freeze styles
      const freezeStyle = document.getElementById('vel-freeze-styles');
      if (freezeStyle) freezeStyle.remove();
      // Reset viewport
      await this.resetViewport();
      this._stabilized = false;
    }

    // ═══════════════════════════════════════════════════════════════════
    // BROWSER-ONLY METHODS (not in PlaywrightSession)
    // ═══════════════════════════════════════════════════════════════════

    /**
     * Freeze all animations, carousels, transitions, and videos.
     * Call before extraction for consistent results.
     */
    stabilizePage() {
      if (this._stabilized) return;

      // Inject CSS to stop all animations and transitions
      const freezeStyles = document.createElement('style');
      freezeStyles.id = 'vel-freeze-styles';
      freezeStyles.textContent = `
        *, *::before, *::after {
          animation: none !important;
          transition: none !important;
          animation-delay: 0s !important;
          transition-delay: 0s !important;
          animation-play-state: paused !important;
        }
        .slick-track, .owl-stage, .swiper-wrapper {
          transform: translateX(0px) !important;
        }
      `;
      document.head.appendChild(freezeStyles);

      // Kill all timers
      const maxId = setTimeout(() => {}, 0);
      for (let i = 0; i < maxId; i++) {
        clearInterval(i);
        clearTimeout(i);
      }

      // Pause videos
      document.querySelectorAll('video').forEach((v) => {
        v.pause();
        v.currentTime = 0;
      });

      // Fix slider dimensions
      this._fixSliderDimensions();

      // Force-reveal animation-hidden elements
      this._revealHiddenElements();

      this._stabilized = true;
    }

    _fixSliderDimensions() {
      // Slick
      const slickList = document.querySelector('.slick-list');
      if (slickList) {
        const w = slickList.offsetWidth;
        document.querySelectorAll('.slick-slide').forEach((s) => {
          s.style.setProperty('width', w + 'px', 'important');
        });
        const track = document.querySelector('.slick-track');
        if (track) {
          track.style.width = w * document.querySelectorAll('.slick-slide').length + 'px';
        }
      }
      // Owl
      const owlStage = document.querySelector('.owl-stage');
      if (owlStage && owlStage.parentElement) {
        const ow = owlStage.parentElement.offsetWidth;
        document.querySelectorAll('.owl-item').forEach((item) => {
          item.style.setProperty('width', ow + 'px', 'important');
        });
      }
      // Swiper
      const swiperWrapper = document.querySelector('.swiper-wrapper');
      if (swiperWrapper && swiperWrapper.parentElement) {
        const sw = swiperWrapper.parentElement.offsetWidth;
        document.querySelectorAll('.swiper-slide').forEach((slide) => {
          slide.style.setProperty('width', sw + 'px', 'important');
        });
      }
    }

    _revealHiddenElements() {
      // Webflow IX2
      document.querySelectorAll('[data-w-id]').forEach((el) => {
        if (el.style.opacity === '0' || parseFloat(el.style.opacity) < 0.1) {
          el.style.opacity = '1';
        }
        if (el.style.display === 'none') el.style.display = '';
        if (
          el.style.transform &&
          /50v[wh]|-50|100vw/.test(el.style.transform)
        ) {
          el.style.transform = 'none';
        }
      });
      // AOS
      document.querySelectorAll('[data-aos]').forEach((el) => {
        el.classList.add('aos-animate');
        if (el.style.opacity === '0') el.style.opacity = '1';
      });
      // Generic will-change hidden
      document.querySelectorAll('[style*="will-change"]').forEach((el) => {
        if (el.style.opacity === '0' || parseFloat(el.style.opacity) < 0.1) {
          el.style.opacity = '1';
        }
      });
    }

    /**
     * Extract page meta tags, title, canonical URL, Open Graph, etc.
     */
    extractMeta() {
      const meta = {
        title: document.title,
        canonical: null,
        description: null,
        og: {},
        twitter: {},
        other: [],
      };
      document.querySelectorAll('meta').forEach((tag) => {
        const name = tag.getAttribute('name') || '';
        const property = tag.getAttribute('property') || '';
        const content = tag.getAttribute('content') || '';
        if (name === 'description') meta.description = content;
        else if (property.startsWith('og:')) meta.og[property.slice(3)] = content;
        else if (name.startsWith('twitter:')) meta.twitter[name.slice(8)] = content;
        else if (content) meta.other.push({ name: name || property, content });
      });
      const canonical = document.querySelector('link[rel="canonical"]');
      if (canonical) meta.canonical = canonical.href;
      return meta;
    }

    /**
     * Fetch external CSS content (cross-origin safe — catches CORS errors).
     * Returns { inline: [...], external: [...] }.
     */
    async extractStyles() {
      const styles = { inline: [], external: [] };
      document.querySelectorAll('style').forEach((el, i) => {
        styles.inline.push({ index: i, content: el.textContent, media: el.media || 'all' });
      });
      for (const link of document.querySelectorAll('link[rel="stylesheet"]')) {
        try {
          const resp = await fetch(link.href);
          const text = await resp.text();
          styles.external.push({ href: link.href, media: link.media || 'all', content: text });
        } catch (e) {
          styles.external.push({ href: link.href, media: link.media || 'all', error: e.message });
        }
      }
      return styles;
    }

    /**
     * Detect common UI components on the page.
     */
    detectComponents() {
      const components = [];
      // Navigation
      document.querySelectorAll('nav, [role="navigation"], .navbar, .nav, .menu').forEach((nav) => {
        components.push({
          type: 'navigation',
          element: _selectorFor(nav),
          items: nav.querySelectorAll('a').length,
          responsive: !!nav.querySelector('.hamburger, .mobile-menu, .toggle, [data-toggle]'),
        });
      });
      // Sliders
      document
        .querySelectorAll('.slick-slider, .owl-carousel, .swiper-container, .swiper, [data-ride="carousel"]')
        .forEach((slider) => {
          components.push({
            type: 'slider',
            element: _selectorFor(slider),
            slides: slider.querySelectorAll('.slick-slide, .owl-item, .swiper-slide, .carousel-item').length,
          });
        });
      // Forms
      document.querySelectorAll('form').forEach((form) => {
        components.push({
          type: 'form',
          element: _selectorFor(form),
          fields: form.querySelectorAll('input, textarea, select').length,
          action: form.action || null,
        });
      });
      // Galleries
      document.querySelectorAll('.gallery, .lightbox, [data-lightbox], [data-fancybox]').forEach((g) => {
        components.push({
          type: 'gallery',
          element: _selectorFor(g),
          images: g.querySelectorAll('img').length,
        });
      });
      return components;
    }

    /**
     * Full page extraction — the main method called by the VelBridge "Clone" button.
     * Outputs the same shape as freeze-page.js so the rest of the pipeline works.
     */
    async extractPage() {
      console.log('[VelPlatform] Starting page extraction...');

      // 1. Stabilize
      this.stabilizePage();

      // 2. Lazy load
      await this.triggerLazyLoad();

      // 3. Collect everything
      const extraction = {
        timestamp: Date.now(),
        url: window.location.href,
        title: document.title,
        meta: this.extractMeta(),
        dom: {
          html: await this.getDOM(),
          head: document.head ? document.head.innerHTML : '',
          body: await this.getBodyHTML(),
        },
        images: await this.getImages(),
        backgroundImages: await this.getBackgroundImages(),
        colors: await this.getUniqueColors(),
        styles: await this.extractStyles(),
        components: this.detectComponents(),
        stats: {
          totalElements: document.querySelectorAll('*').length,
          images: document.querySelectorAll('img').length,
          links: document.querySelectorAll('a').length,
          forms: document.querySelectorAll('form').length,
          scripts: document.querySelectorAll('script').length,
          stylesheets: document.querySelectorAll('link[rel="stylesheet"]').length,
          pageSize: document.documentElement.outerHTML.length,
          extractedAt: new Date().toISOString(),
        },
      };

      console.log('[VelPlatform] Extraction complete:', extraction.stats);
      return extraction;
    }

    /**
     * Send extraction data to VelBridge proxy backend.
     */
    async sendToVelBridge(data) {
      const resp = await fetch('/velbridge/extract', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      if (!resp.ok) throw new Error(`VelBridge POST failed: ${resp.status}`);
      return resp.json();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════
  // UTILITY: CSS selector for an element
  // ═══════════════════════════════════════════════════════════════════════

  function _selectorFor(element) {
    if (!element || element.nodeType !== Node.ELEMENT_NODE) return '';
    if (element.id) return '#' + element.id;
    if (element.classList.length > 0) {
      const cls = '.' + Array.from(element.classList).join('.');
      if (document.querySelectorAll(cls).length === 1) return cls;
    }
    const path = [];
    let cur = element;
    while (cur && cur !== document.body) {
      const parent = cur.parentElement;
      if (!parent) break;
      const idx = Array.from(parent.children).indexOf(cur) + 1;
      path.unshift(`${cur.tagName.toLowerCase()}:nth-child(${idx})`);
      cur = parent;
    }
    return 'body > ' + path.join(' > ');
  }

  // ═══════════════════════════════════════════════════════════════════════
  // GLOBAL API
  // ═══════════════════════════════════════════════════════════════════════

  const _singleton = new BrowserSession();

  /**
   * Public API exposed on window.VelPlatform.
   * Mirrors the `require('./platform').launch()` pattern — but since we're
   * already IN the browser, `currentSession()` returns the singleton session.
   */
  const VelPlatform = {
    /** Get the active browser session (singleton — one page = one session). */
    currentSession() {
      return _singleton;
    },

    /** Convenience: full extract + send in one call. */
    async clone() {
      const session = this.currentSession();
      const data = await session.extractPage();
      const result = await session.sendToVelBridge(data);
      return { success: true, data, result };
    },
  };

  // Also keep backward compat with the old VelExtractor global
  window.VelPlatform = VelPlatform;
  window.VelExtractor = {
    extractPage: () => _singleton.extractPage(),
    clone: () => VelPlatform.clone(),
  };

  console.log('[VelPlatform] Browser extraction engine loaded');
})();
