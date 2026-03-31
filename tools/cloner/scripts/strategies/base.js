/**
 * strategies/base.js — Base class for all extraction strategies
 * 
 * Every strategy extends this class and overrides:
 *   - static detect(document) → { match: bool, confidence: 0-1, signals: {} }
 *   - extractCustom(document) → strategy-specific data
 *   - postProcess(data, document) → optional cleanup
 * 
 * The base class provides standard extraction methods that work for any site.
 * Strategies only need to override what they handle differently.
 */

class BaseStrategy {
  constructor(config = {}) {
    this.config = config;
    this.name = this.constructor.name;
  }

  /**
   * Detect whether this strategy applies to the given document.
   * Must be overridden by subclasses.
   * @param {Document} doc
   * @returns {{ match: boolean, confidence: number, signals: Object }}
   */
  static detect(doc) {
    return { match: false, confidence: 0, signals: {} };
  }

  /**
   * Main extraction entry point.
   * Calls all standard extractors + the strategy-specific extractCustom().
   * @param {Document} doc
   * @returns {Object} Complete extraction data
   */
  async extract(doc) {
    const data = {
      strategy: this.name,
      timestamp: Date.now(),
      url: doc.location ? doc.location.href : '',

      structure: this.extractStructure(doc),
      content: this.extractContent(doc),
      styling: this.extractStyling(doc),
      assets: this.extractAssets(doc),
      custom: await this.extractCustom(doc),
    };

    return this.postProcess(data, doc);
  }

  // ── Structure ───────────────────────────────────────────────────────

  extractStructure(doc) {
    return {
      title: doc.title,
      meta: this._metaTags(doc),
      navigation: this._navigation(doc),
      sections: this._sections(doc),
      landmarks: this._landmarks(doc),
    };
  }

  _metaTags(doc) {
    return Array.from(doc.querySelectorAll('meta')).map((m) => ({
      name: m.name || m.getAttribute('property') || '',
      content: m.content || '',
    }));
  }

  _navigation(doc) {
    return Array.from(doc.querySelectorAll('nav, [role="navigation"]')).map((nav) => ({
      selector: _sel(nav),
      items: Array.from(nav.querySelectorAll('a')).map((a) => ({
        text: a.textContent.trim(),
        href: a.href,
        active: a.classList.contains('active') || a.getAttribute('aria-current') === 'page',
      })),
    }));
  }

  _sections(doc) {
    return Array.from(doc.querySelectorAll('section, [class*="section"], main > div')).map((s) => ({
      selector: _sel(s),
      bytes: s.innerHTML.length,
      visible: s.offsetHeight > 0,
    }));
  }

  _landmarks(doc) {
    const roles = ['banner', 'navigation', 'main', 'contentinfo', 'complementary', 'search'];
    const found = {};
    for (const role of roles) {
      const el = doc.querySelector(`[role="${role}"]`) || doc.querySelector(role);
      found[role] = !!el;
    }
    return found;
  }

  // ── Content ─────────────────────────────────────────────────────────

  extractContent(doc) {
    return {
      headings: this._headings(doc),
      paragraphs: doc.querySelectorAll('p').length,
      lists: doc.querySelectorAll('ul, ol').length,
      tables: doc.querySelectorAll('table').length,
      textLength: (doc.body.textContent || '').length,
    };
  }

  _headings(doc) {
    const headings = [];
    for (let level = 1; level <= 6; level++) {
      doc.querySelectorAll(`h${level}`).forEach((h) => {
        headings.push({ level, text: h.textContent.trim().slice(0, 120) });
      });
    }
    return headings;
  }

  // ── Styling ─────────────────────────────────────────────────────────

  extractStyling(doc) {
    return {
      colors: this._topColors(doc),
      fonts: this._fonts(doc),
      hasBootstrap: !!doc.querySelector('[class*="col-"], .container'),
      hasTailwind: !!doc.querySelector('[class*="tw-"], [class*="flex "]'),
      hasGrid: Array.from(doc.querySelectorAll('*')).some(
        (el) => getComputedStyle(el).display === 'grid'
      ),
    };
  }

  _topColors(doc) {
    const map = new Map();
    const props = ['color', 'background-color'];
    const sample = Array.from(doc.querySelectorAll('h1,h2,h3,p,a,button,nav,header,footer,section'))
      .slice(0, 200);
    for (const el of sample) {
      const cs = getComputedStyle(el);
      for (const p of props) {
        const v = cs.getPropertyValue(p);
        if (v && v !== 'rgba(0, 0, 0, 0)' && v !== 'transparent') {
          map.set(v, (map.get(v) || 0) + 1);
        }
      }
    }
    return Array.from(map.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 20)
      .map(([value, count]) => ({ value, count }));
  }

  _fonts(doc) {
    const fonts = new Set();
    const sample = Array.from(doc.querySelectorAll('h1,h2,h3,p,a,button,span')).slice(0, 100);
    for (const el of sample) {
      const ff = getComputedStyle(el).fontFamily;
      if (ff) fonts.add(ff.split(',')[0].trim().replace(/['"]/g, ''));
    }
    return Array.from(fonts);
  }

  // ── Assets ──────────────────────────────────────────────────────────

  extractAssets(doc) {
    return {
      images: Array.from(doc.querySelectorAll('img'))
        .filter((i) => {
          const r = i.getBoundingClientRect();
          return r.width > 20 && r.height > 20;
        })
        .map((i) => ({ src: i.src, alt: i.alt, w: i.naturalWidth, h: i.naturalHeight })),
      svgs: doc.querySelectorAll('svg').length,
      videos: doc.querySelectorAll('video, iframe[src*="youtube"], iframe[src*="vimeo"]').length,
      icons: doc.querySelectorAll('i[class*="fa-"], i[class*="icon"], svg[class*="icon"]').length,
    };
  }

  // ── Strategy-specific (override in subclasses) ──────────────────────

  async extractCustom(doc) {
    return {};
  }

  postProcess(data, doc) {
    return data;
  }
}

// ── Utility: generate a CSS selector for an element ──────────────────

function _sel(el) {
  if (!el || el.nodeType !== 1) return '';
  if (el.id) return '#' + el.id;
  if (el.classList.length) {
    const cls = '.' + Array.from(el.classList).join('.');
    try {
      if (document.querySelectorAll(cls).length === 1) return cls;
    } catch { /* invalid selector */ }
  }
  return el.tagName.toLowerCase();
}

// Export for Node.js and browser
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { BaseStrategy, _sel };
} else if (typeof window !== 'undefined') {
  window.VelStrategies = window.VelStrategies || {};
  window.VelStrategies.BaseStrategy = BaseStrategy;
  window.VelStrategies._sel = _sel;
}
