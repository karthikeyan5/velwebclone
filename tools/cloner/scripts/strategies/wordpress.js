/**
 * strategies/wordpress.js — WordPress site extraction strategy
 * 
 * Detects WordPress sites via:
 *   - <meta name="generator" content="WordPress ...">
 *   - /wp-content/ in stylesheet or script URLs
 *   - Body classes (home, page, single-post, archive)
 * 
 * Extracts:
 *   - Theme name and child theme
 *   - Active plugins (from script/style URLs)
 *   - Post type and template
 *   - Custom fields (ACF, meta boxes)
 *   - Widget areas (sidebars, footers)
 *   - Menu locations
 *   - WooCommerce data if present
 */

const { BaseStrategy, _sel } = typeof require !== 'undefined'
  ? require('./base')
  : { BaseStrategy: window.VelStrategies.BaseStrategy, _sel: window.VelStrategies._sel };

class WordPressStrategy extends BaseStrategy {

  /**
   * Detect if this is a WordPress site.
   */
  static detect(doc) {
    const signals = {};
    let score = 0;

    // Generator meta tag
    const generators = Array.from(doc.querySelectorAll('meta[name="generator"]'));
    const wpGen = generators.find((g) => (g.content || '').toLowerCase().includes('wordpress'));
    if (wpGen) {
      signals.generator = wpGen.content;
      score += 0.5;
    }

    // wp-content in URLs
    const wpContentLinks = doc.querySelectorAll(
      'link[href*="/wp-content/"], script[src*="/wp-content/"], link[href*="/wp-includes/"], script[src*="/wp-includes/"]'
    );
    if (wpContentLinks.length > 0) {
      signals.wpContentRefs = wpContentLinks.length;
      score += 0.3;
    }

    // Body classes typical of WordPress
    const bodyClasses = doc.body ? doc.body.className : '';
    const wpBodyClasses = ['home', 'page', 'single', 'archive', 'blog', 'search', 'logged-in', 'wp-custom-logo'];
    const matched = wpBodyClasses.filter((c) => bodyClasses.includes(c));
    if (matched.length >= 2) {
      signals.bodyClasses = matched;
      score += 0.2;
    }

    // wp-json REST API link
    const restLink = doc.querySelector('link[rel="https://api.w.org/"]');
    if (restLink) {
      signals.restApi = restLink.href;
      score += 0.1;
    }

    const confidence = Math.min(score, 1);
    return {
      match: confidence >= 0.3,
      confidence,
      signals,
    };
  }

  async extractCustom(doc) {
    return {
      theme: this._detectTheme(doc),
      plugins: this._detectPlugins(doc),
      postType: this._detectPostType(doc),
      template: this._detectTemplate(doc),
      widgets: this._detectWidgets(doc),
      menus: this._detectMenus(doc),
      customFields: this._detectCustomFields(doc),
      woocommerce: this._detectWooCommerce(doc),
    };
  }

  // ── Theme Detection ─────────────────────────────────────────────────

  _detectTheme(doc) {
    const stylesheets = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href*="/wp-content/themes/"]'));
    const themes = new Set();
    for (const link of stylesheets) {
      const m = link.href.match(/\/themes\/([^/]+)/);
      if (m) themes.add(m[1]);
    }
    const themeList = Array.from(themes);
    return {
      name: themeList[0] || null,
      childTheme: themeList.length > 1 ? themeList[1] : null,
      all: themeList,
    };
  }

  // ── Plugin Detection ────────────────────────────────────────────────

  _detectPlugins(doc) {
    const plugins = new Set();
    const selectors = [
      'script[src*="/wp-content/plugins/"]',
      'link[href*="/wp-content/plugins/"]',
    ];
    for (const sel of selectors) {
      doc.querySelectorAll(sel).forEach((el) => {
        const url = el.src || el.href;
        const m = url.match(/\/plugins\/([^/]+)/);
        if (m) plugins.add(m[1]);
      });
    }
    return Array.from(plugins);
  }

  // ── Post Type ───────────────────────────────────────────────────────

  _detectPostType(doc) {
    const body = doc.body ? doc.body.className : '';
    if (body.includes('single-post') || body.includes('single ')) return 'post';
    if (/\bpage\b/.test(body) && !body.includes('page-template')) return 'page';
    if (body.includes('archive')) return 'archive';
    if (body.includes('home')) return 'home';
    if (body.includes('search')) return 'search';
    // Custom post type: single-{cpt}
    const cptMatch = body.match(/single-([a-z0-9_-]+)/);
    if (cptMatch && cptMatch[1] !== 'post') return `cpt:${cptMatch[1]}`;
    return 'unknown';
  }

  // ── Template ────────────────────────────────────────────────────────

  _detectTemplate(doc) {
    const body = doc.body ? doc.body.className : '';
    const tplMatch = body.match(/page-template-([a-z0-9_-]+)/);
    return tplMatch ? tplMatch[1] : 'default';
  }

  // ── Widget Areas ────────────────────────────────────────────────────

  _detectWidgets(doc) {
    const areas = [];
    // Common WordPress widget area selectors
    const widgetContainers = doc.querySelectorAll(
      '.widget-area, .sidebar, #sidebar, .footer-widgets, [class*="widget_"]'
    );
    widgetContainers.forEach((container) => {
      const widgets = container.querySelectorAll('.widget, [class*="widget_"]');
      areas.push({
        selector: _sel(container),
        widgetCount: widgets.length,
        types: Array.from(widgets)
          .map((w) => {
            const cls = Array.from(w.classList).find((c) => c.startsWith('widget_'));
            return cls || 'unknown';
          })
          .filter(Boolean),
      });
    });
    return areas;
  }

  // ── Menu Locations ──────────────────────────────────────────────────

  _detectMenus(doc) {
    const menus = [];
    // WordPress typically wraps menus in <nav> or div.menu-*
    doc.querySelectorAll('nav, [class*="menu-"], .main-navigation, .primary-menu').forEach((nav) => {
      const links = nav.querySelectorAll('a');
      const hasSubmenus = nav.querySelectorAll('.sub-menu, .dropdown-menu, ul ul').length > 0;
      menus.push({
        selector: _sel(nav),
        items: links.length,
        hasSubmenus,
        depth: hasSubmenus ? this._menuDepth(nav) : 1,
      });
    });
    return menus;
  }

  _menuDepth(nav, depth = 1) {
    const nested = nav.querySelectorAll('.sub-menu > li > .sub-menu, ul > li > ul > li > ul');
    return nested.length > 0 ? 3 : nav.querySelector('.sub-menu, ul ul') ? 2 : 1;
  }

  // ── Custom Fields (ACF, etc.) ───────────────────────────────────────

  _detectCustomFields(doc) {
    return Array.from(doc.querySelectorAll('[class*="acf-"], [data-field], [class*="custom-field"]'))
      .slice(0, 30)
      .map((el) => ({
        selector: _sel(el),
        field: el.dataset.field || el.className,
        preview: (el.textContent || '').trim().slice(0, 80),
      }));
  }

  // ── WooCommerce ─────────────────────────────────────────────────────

  _detectWooCommerce(doc) {
    const hasWoo = !!doc.querySelector('.woocommerce, script[src*="woocommerce"]');
    if (!hasWoo) return null;

    return {
      detected: true,
      products: doc.querySelectorAll('.product, .woocommerce-loop-product').length,
      isShop: !!(doc.body && doc.body.className.includes('woocommerce')),
      isProduct: !!(doc.body && doc.body.className.includes('single-product')),
      isCart: !!doc.querySelector('.woocommerce-cart, .cart_totals'),
      isCheckout: !!doc.querySelector('.woocommerce-checkout'),
    };
  }

  // ── Post-process: add WP-specific recommendations ──────────────────

  postProcess(data, doc) {
    const recommendations = [];

    if (data.custom.plugins.includes('elementor')) {
      recommendations.push('Uses Elementor — expect deeply nested wrapper divs. dom-surgery should collapse aggressively.');
    }
    if (data.custom.plugins.includes('wpbakery')) {
      recommendations.push('Uses WPBakery — row/column grid structure. Map to Tailwind grid.');
    }
    if (data.custom.woocommerce) {
      recommendations.push('WooCommerce detected — product grids, cart, checkout need special handling.');
    }
    if (data.custom.menus.some((m) => m.hasSubmenus && m.depth >= 3)) {
      recommendations.push('Deep nested menus detected — use mega-menu strategy.');
    }

    data.recommendations = recommendations;
    return data;
  }
}

// Export
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { WordPressStrategy };
} else if (typeof window !== 'undefined') {
  window.VelStrategies = window.VelStrategies || {};
  window.VelStrategies.WordPressStrategy = WordPressStrategy;
}
