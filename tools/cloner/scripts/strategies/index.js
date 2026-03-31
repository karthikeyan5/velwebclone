/**
 * strategies/index.js — Strategy registry and auto-detector
 * 
 * Usage (Node.js):
 *   const { detectStrategy, getStrategy, listStrategies } = require('./strategies');
 *   const result = detectStrategy(document);
 *   console.log(result.primary.name, result.primary.confidence);
 *   const strategy = getStrategy(result.primary.name);
 *   const data = await strategy.extract(document);
 * 
 * Usage (Browser — loaded after strategy scripts):
 *   const result = VelStrategies.detect(document);
 *   const strategy = VelStrategies.get(result.primary.name);
 *   const data = await strategy.extract(document);
 * 
 * Adding a new strategy:
 *   1. Create strategies/my-strategy.js extending BaseStrategy
 *   2. Implement static detect(doc) and extractCustom(doc)
 *   3. Register it in the REGISTRY array below
 */

const { BaseStrategy } = typeof require !== 'undefined'
  ? require('./base')
  : { BaseStrategy: window.VelStrategies.BaseStrategy };

// ── Strategy Registry ─────────────────────────────────────────────────
// Order matters: more specific strategies first, fallback last.

let REGISTRY;

if (typeof require !== 'undefined') {
  // Node.js
  const { WordPressStrategy } = require('./wordpress');
  const { ReactSPAStrategy } = require('./react-spa');
  const { StaticHTMLStrategy } = require('./static-html');

  REGISTRY = [
    { name: 'wordpress', Strategy: WordPressStrategy },
    { name: 'react-spa', Strategy: ReactSPAStrategy },
    { name: 'static-html', Strategy: StaticHTMLStrategy },  // fallback — always matches
  ];
} else {
  // Browser — strategies registered on window.VelStrategies by their own scripts
  REGISTRY = [
    { name: 'wordpress', Strategy: window.VelStrategies.WordPressStrategy },
    { name: 'react-spa', Strategy: window.VelStrategies.ReactSPAStrategy },
    { name: 'static-html', Strategy: window.VelStrategies.StaticHTMLStrategy },
  ];
}

/**
 * Run all strategy detectors against a document and return ranked results.
 * @param {Document} doc
 * @returns {{ primary: { name, confidence, signals }, fallbacks: [...], all: [...] }}
 */
function detectStrategy(doc) {
  const results = [];

  for (const { name, Strategy } of REGISTRY) {
    if (!Strategy || !Strategy.detect) continue;
    try {
      const detection = Strategy.detect(doc);
      if (detection.match) {
        results.push({
          name,
          confidence: detection.confidence,
          signals: detection.signals,
        });
      }
    } catch (err) {
      console.warn(`Strategy ${name} detection failed:`, err.message);
    }
  }

  // Sort by confidence descending
  results.sort((a, b) => b.confidence - a.confidence);

  return {
    primary: results[0] || { name: 'static-html', confidence: 0.3, signals: {} },
    fallbacks: results.slice(1),
    all: results,
  };
}

/**
 * Get an instantiated strategy by name.
 * @param {string} name
 * @param {Object} config
 * @returns {BaseStrategy}
 */
function getStrategy(name, config = {}) {
  const entry = REGISTRY.find((r) => r.name === name);
  if (!entry) throw new Error(`Unknown strategy: ${name}. Available: ${listStrategies().join(', ')}`);
  return new entry.Strategy(config);
}

/**
 * List all registered strategy names.
 * @returns {string[]}
 */
function listStrategies() {
  return REGISTRY.map((r) => r.name);
}

// ── Export ─────────────────────────────────────────────────────────────

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    detectStrategy,
    getStrategy,
    listStrategies,
    BaseStrategy,
    REGISTRY,
  };
} else if (typeof window !== 'undefined') {
  window.VelStrategies = window.VelStrategies || {};
  window.VelStrategies.detect = detectStrategy;
  window.VelStrategies.get = getStrategy;
  window.VelStrategies.list = listStrategies;
}
