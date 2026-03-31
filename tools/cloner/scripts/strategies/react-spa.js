/**
 * strategies/react-spa.js — React SPA extraction strategy
 * 
 * Handles React (and similar virtual-DOM) single-page applications:
 *   - Client-side rendered (CSR) React apps
 *   - Next.js with client-side hydration
 *   - Gatsby (pre-rendered + hydrated)
 *   - React + Redux, React Router, etc.
 * 
 * Key challenges with SPAs:
 *   1. Content rendered after JS execution (empty #root on load)
 *   2. Client-side routing — multiple "pages" in one HTML file
 *   3. Dynamic state (Redux, context) affecting rendered output
 *   4. Lazy-loaded components and code splitting
 *   5. CSS-in-JS (styled-components, emotion, CSS modules)
 * 
 * Detects via:
 *   - [data-reactroot], __NEXT_DATA__, #root with few static children
 *   - React/ReactDOM in script sources
 *   - _next/ or static/js/main.*.js paths
 *   - window.__REDUX_STORE__ or similar globals
 */

const { BaseStrategy, _sel } = typeof require !== 'undefined'
  ? require('./base')
  : { BaseStrategy: window.VelStrategies.BaseStrategy, _sel: window.VelStrategies._sel };

class ReactSPAStrategy extends BaseStrategy {

  static detect(doc) {
    const signals = {};
    let score = 0;

    // React root markers
    if (doc.querySelector('[data-reactroot]')) {
      signals.reactRoot = true;
      score += 0.4;
    }
    const rootEl = doc.getElementById('root') || doc.getElementById('app') || doc.getElementById('__next');
    if (rootEl && rootEl.children.length > 0) {
      signals.rootElement = rootEl.id;
      score += 0.2;
    }

    // React in script sources
    const scripts = Array.from(doc.querySelectorAll('script[src]'));
    const reactScript = scripts.find((s) =>
      /react[-.]|react\.production|reactDOM/i.test(s.src)
    );
    if (reactScript) {
      signals.reactScript = reactScript.src.split('/').pop();
      score += 0.3;
    }

    // Next.js
    if (doc.getElementById('__NEXT_DATA__') || doc.querySelector('script[src*="/_next/"]')) {
      signals.nextjs = true;
      score += 0.3;
    }

    // Gatsby
    if (doc.getElementById('___gatsby') || doc.querySelector('script[src*="/page-data/"]')) {
      signals.gatsby = true;
      score += 0.3;
    }

    // CSS-in-JS patterns
    const styleElements = doc.querySelectorAll('style[data-styled], style[data-emotion], style[data-jss]');
    if (styleElements.length > 0) {
      signals.cssInJs = styleElements.length;
      score += 0.15;
    }

    // Hashed class names (typical of CSS modules / CSS-in-JS)
    const hashedClasses = Array.from(doc.querySelectorAll('[class]'))
      .slice(0, 50)
      .filter((el) => /^[a-z]+_[a-z0-9]{5,}$/i.test(el.className.split(' ')[0]));
    if (hashedClasses.length > 5) {
      signals.hashedClasses = true;
      score += 0.1;
    }

    // Vue/Angular detection — if found, this is NOT a React app
    if (doc.querySelector('[data-v-]') || doc.querySelector('[ng-app]')) {
      score -= 0.5;
      signals.otherFramework = true;
    }

    const confidence = Math.max(0, Math.min(score, 1));
    return {
      match: confidence >= 0.3,
      confidence,
      signals,
    };
  }

  async extractCustom(doc) {
    return {
      framework: this._identifyFramework(doc),
      routing: this._detectRouting(doc),
      stateManagement: this._detectStateManagement(doc),
      cssStrategy: this._detectCSSStrategy(doc),
      codeChunks: this._detectCodeSplitting(doc),
      hydrationData: this._extractHydrationData(doc),
      componentTree: this._extractComponentTree(doc),
    };
  }

  // ── Framework Identification ────────────────────────────────────────

  _identifyFramework(doc) {
    const result = { name: 'react', variant: null, version: null };

    if (doc.getElementById('__NEXT_DATA__') || doc.querySelector('script[src*="/_next/"]')) {
      result.variant = 'nextjs';
      // Try to get Next.js version from buildId
      const nextData = doc.getElementById('__NEXT_DATA__');
      if (nextData) {
        try {
          const data = JSON.parse(nextData.textContent);
          result.buildId = data.buildId;
          result.nextDataKeys = Object.keys(data);
        } catch { /* ignore */ }
      }
    } else if (doc.getElementById('___gatsby')) {
      result.variant = 'gatsby';
    } else if (doc.querySelector('script[src*="/remix/"]') || doc.querySelector('[data-remix-run]')) {
      result.variant = 'remix';
    }

    // React version from global
    if (typeof window !== 'undefined' && window.React && window.React.version) {
      result.version = window.React.version;
    }

    return result;
  }

  // ── Routing ─────────────────────────────────────────────────────────

  _detectRouting(doc) {
    const result = {
      type: 'unknown',
      currentPath: doc.location ? doc.location.pathname : '',
      links: [],
    };

    // Hash-based routing
    if (doc.location && doc.location.hash.includes('/')) {
      result.type = 'hash';
    }

    // Collect internal navigation links (React Router uses <a> with onClick prevention)
    const internalLinks = new Set();
    doc.querySelectorAll('a[href]').forEach((a) => {
      try {
        const url = new URL(a.href, doc.location.origin);
        if (url.origin === doc.location.origin) {
          internalLinks.add(url.pathname);
        }
      } catch { /* skip malformed */ }
    });
    result.links = Array.from(internalLinks).slice(0, 50);
    result.totalPages = internalLinks.size;

    // Next.js Link components often have data-navi or similar
    if (doc.querySelector('a[data-navi]')) result.type = 'nextjs-link';
    else if (internalLinks.size > 0) result.type = 'browser-history';

    return result;
  }

  // ── State Management ────────────────────────────────────────────────

  _detectStateManagement(doc) {
    const result = { stores: [], hasGlobalState: false };

    if (typeof window !== 'undefined') {
      // Redux
      if (window.__REDUX_STORE__ || window.__REDUX_DEVTOOLS_EXTENSION__) {
        result.stores.push('redux');
        result.hasGlobalState = true;
      }
      // MobX
      if (window.__MOBX_GLOBALS__) {
        result.stores.push('mobx');
        result.hasGlobalState = true;
      }
      // Zustand / Jotai — harder to detect, check for common patterns
      if (window.__zustand) {
        result.stores.push('zustand');
      }
    }

    // Check for Redux DevTools extension script tag
    const scripts = Array.from(doc.querySelectorAll('script')).map((s) => s.textContent || '');
    if (scripts.some((s) => s.includes('__REDUX'))) {
      result.stores.push('redux-inline');
    }

    return result;
  }

  // ── CSS Strategy ────────────────────────────────────────────────────

  _detectCSSStrategy(doc) {
    const result = {
      type: 'unknown',
      inlineStyles: 0,
      styledComponents: 0,
      emotionStyles: 0,
      cssModules: false,
      tailwind: false,
    };

    // Styled-components
    const styledEls = doc.querySelectorAll('style[data-styled]');
    if (styledEls.length > 0) {
      result.type = 'styled-components';
      result.styledComponents = styledEls.length;
    }

    // Emotion
    const emotionEls = doc.querySelectorAll('style[data-emotion]');
    if (emotionEls.length > 0) {
      result.type = result.type === 'unknown' ? 'emotion' : result.type + '+emotion';
      result.emotionStyles = emotionEls.length;
    }

    // CSS Modules (hashed class names like "Header_container__abc12")
    const allClasses = new Set();
    doc.querySelectorAll('[class]').forEach((el) => {
      el.className.split(/\s+/).forEach((c) => allClasses.add(c));
    });
    const modulePattern = /^[A-Z][a-zA-Z]+_[a-zA-Z]+__[a-zA-Z0-9]+$/;
    const moduleClasses = Array.from(allClasses).filter((c) => modulePattern.test(c));
    if (moduleClasses.length > 3) {
      result.cssModules = true;
      if (result.type === 'unknown') result.type = 'css-modules';
    }

    // Tailwind
    const tailwindClasses = ['flex', 'grid', 'p-', 'px-', 'py-', 'mt-', 'mb-', 'text-', 'bg-', 'rounded'];
    const hasTailwind = tailwindClasses.some((tc) =>
      Array.from(allClasses).some((c) => c === tc || c.startsWith(tc))
    );
    if (hasTailwind) {
      result.tailwind = true;
      if (result.type === 'unknown') result.type = 'tailwind';
    }

    // Count inline style attributes
    result.inlineStyles = doc.querySelectorAll('[style]').length;

    return result;
  }

  // ── Code Splitting ──────────────────────────────────────────────────

  _detectCodeSplitting(doc) {
    const scripts = Array.from(doc.querySelectorAll('script[src]'));
    const chunks = scripts.filter((s) =>
      /chunk|vendor|main\.[a-f0-9]+|pages\/|static\/js/i.test(s.src)
    );
    return {
      total: scripts.length,
      chunks: chunks.length,
      files: chunks.map((s) => {
        const parts = s.src.split('/');
        return parts[parts.length - 1];
      }),
    };
  }

  // ── Hydration Data ──────────────────────────────────────────────────

  _extractHydrationData(doc) {
    const result = { hasHydration: false, dataSize: 0, dataKeys: [] };

    // Next.js __NEXT_DATA__
    const nextData = doc.getElementById('__NEXT_DATA__');
    if (nextData) {
      result.hasHydration = true;
      result.source = '__NEXT_DATA__';
      result.dataSize = (nextData.textContent || '').length;
      try {
        const parsed = JSON.parse(nextData.textContent);
        result.dataKeys = Object.keys(parsed.props || parsed);
      } catch { /* ignore */ }
    }

    // Gatsby ___GATSBY
    const gatsbyData = doc.getElementById('___gatsby');
    if (gatsbyData) {
      result.hasHydration = true;
      result.source = '___gatsby';
    }

    // Generic preloaded state
    const preloadScripts = Array.from(doc.querySelectorAll('script:not([src])')).filter(
      (s) => (s.textContent || '').includes('__INITIAL_STATE__') ||
             (s.textContent || '').includes('__PRELOADED_STATE__')
    );
    if (preloadScripts.length > 0) {
      result.hasHydration = true;
      result.source = 'preloaded-state';
    }

    return result;
  }

  // ── Component Tree (simplified) ─────────────────────────────────────

  _extractComponentTree(doc) {
    // Can't access React fiber tree from outside, but we can infer
    // component boundaries from class name patterns and data attributes
    const root = doc.querySelector('[data-reactroot], #root, #__next, #___gatsby');
    if (!root) return { detected: false };

    const componentBoundaries = [];
    const seen = new Set();

    function walk(el, depth) {
      if (depth > 15 || !el || !el.children) return;

      // Heuristic: component boundary = element with many data-* attrs or unique class pattern
      const dataAttrs = Array.from(el.attributes || []).filter((a) => a.name.startsWith('data-'));
      const isLikelyComponent =
        dataAttrs.length >= 2 ||
        (el.className && /^[A-Z]/.test(el.className.split(/\s+/)[0]));

      if (isLikelyComponent && !seen.has(el)) {
        seen.add(el);
        componentBoundaries.push({
          tag: el.tagName.toLowerCase(),
          className: (el.className || '').split(/\s+/)[0],
          depth,
          children: el.children.length,
        });
      }

      for (const child of el.children) {
        walk(child, depth + 1);
      }
    }

    walk(root, 0);
    return {
      detected: true,
      components: componentBoundaries.slice(0, 30),
      total: componentBoundaries.length,
    };
  }

  // ── Post-process ───────────────────────────────────────────────────

  postProcess(data, doc) {
    const recommendations = [];

    // SPA-specific warnings
    if (data.custom.routing.totalPages > 20) {
      recommendations.push('SPA with many routes — freeze each route individually via Playwright navigation.');
    }

    if (data.custom.cssStrategy.type.includes('styled-components') || data.custom.cssStrategy.type.includes('emotion')) {
      recommendations.push('CSS-in-JS detected — styles are in <style> tags, not external files. style-to-tailwind should handle them.');
    }

    if (data.custom.cssStrategy.cssModules) {
      recommendations.push('CSS Modules — class names are hashed. Keep the hashes in surgery, let style-to-tailwind remap.');
    }

    if (data.custom.hydrationData.hasHydration && data.custom.hydrationData.dataSize > 50000) {
      recommendations.push('Large hydration payload — content is embedded as JSON. Use freeze-page.js to capture post-render DOM.');
    }

    if (data.custom.framework.variant === 'nextjs') {
      recommendations.push('Next.js app — has SSR. Pages are pre-rendered, so freeze-page.js should capture good HTML.');
    } else if (!data.custom.hydrationData.hasHydration) {
      recommendations.push('Pure CSR React app — DOM is empty until JS runs. MUST use Playwright/browser extraction, not curl.');
    }

    data.recommendations = recommendations;
    return data;
  }
}

// Export
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { ReactSPAStrategy };
} else if (typeof window !== 'undefined') {
  window.VelStrategies = window.VelStrategies || {};
  window.VelStrategies.ReactSPAStrategy = ReactSPAStrategy;
}
