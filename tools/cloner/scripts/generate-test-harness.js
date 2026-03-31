#!/usr/bin/env node
/**
 * generate-test-harness.js — Build a minimal test page for a single component
 *
 * Usage: node generate-test-harness.js <component-html> <output-html> [options]
 *
 * Options:
 *   --css <path>         CSS file(s) to include (repeatable)
 *   --js <path>          JS file(s) to include (repeatable)
 *   --images-dir <path>  Base path for image resolution
 *   --viewport <WxH>     Viewport size hint in the HTML (default: 1440x900)
 *   --title <text>       Page title (default: "Component Test")
 *   --wrapper <class>    Wrapper div class (e.g., "container" or "site-main")
 *   --base-href <url>    <base> tag for resolving relative URLs
 *   --inline-css <text>  Inline CSS to inject (e.g., body background)
 *
 * Example:
 *   node generate-test-harness.js components/header.html /tmp/test-header.html \
 *     --css components/base.css --css components/all-styles.css \
 *     --base-href https://example.com/my-clone/
 *
 * The generated HTML is a minimal page that loads the CSS context and renders
 * ONLY the component — no other page content. This isolates the component
 * for screenshot comparison against the frozen original.
 */

const fs = require('fs');
const path = require('path');

// --- Parse arguments ---
const args = process.argv.slice(2);
if (args.length < 2 || args[0] === '--help') {
  console.error(`Usage: node generate-test-harness.js <component-html> <output-html> [options]

Options:
  --css <path>         CSS file(s) to include (repeatable)
  --js <path>          JS file(s) to include (repeatable)  
  --images-dir <path>  Base path for image resolution
  --viewport <WxH>     Viewport hint (default: 1440x900)
  --title <text>       Page title (default: "Component Test")
  --wrapper <class>    Wrapper div class (e.g., "container")
  --base-href <url>    <base> tag for relative URL resolution
  --inline-css <text>  Inline CSS to inject`);
  process.exit(1);
}

const componentPath = args[0];
const outputPath = args[1];

const cssFiles = [];
const jsFiles = [];
let viewport = '1440x900';
let title = 'Component Test';
let wrapperClass = '';
let baseHref = '';
let inlineCss = '';
let imagesDir = '';

for (let i = 2; i < args.length; i++) {
  switch (args[i]) {
    case '--css':       cssFiles.push(args[++i]); break;
    case '--js':        jsFiles.push(args[++i]); break;
    case '--viewport':  viewport = args[++i]; break;
    case '--title':     title = args[++i]; break;
    case '--wrapper':   wrapperClass = args[++i]; break;
    case '--base-href': baseHref = args[++i]; break;
    case '--inline-css': inlineCss = args[++i]; break;
    case '--images-dir': imagesDir = args[++i]; break;
    default:
      console.error(`Unknown option: ${args[i]}`);
      process.exit(1);
  }
}

// --- Read component HTML ---
if (!fs.existsSync(componentPath)) {
  console.error(`Component file not found: ${componentPath}`);
  process.exit(1);
}

const componentHtml = fs.readFileSync(componentPath, 'utf8');

// --- Build CSS link tags ---
const cssLinks = cssFiles.map(f => {
  // If it's a URL, use as-is; otherwise make relative or absolute
  if (f.startsWith('http://') || f.startsWith('https://') || f.startsWith('/')) {
    return `  <link rel="stylesheet" href="${f}">`;
  }
  // Resolve relative to output directory
  const relPath = path.relative(path.dirname(outputPath), f);
  return `  <link rel="stylesheet" href="${relPath}">`;
}).join('\n');

// --- Build JS script tags ---
const jsTags = jsFiles.map(f => {
  if (f.startsWith('http://') || f.startsWith('https://') || f.startsWith('/')) {
    return `  <script src="${f}"></script>`;
  }
  const relPath = path.relative(path.dirname(outputPath), f);
  return `  <script src="${relPath}"></script>`;
}).join('\n');

// --- Build base tag ---
const baseTag = baseHref ? `  <base href="${baseHref}">` : '';

// --- Build inline styles ---
const inlineBlock = inlineCss ? `  <style>${inlineCss}</style>` : '';

// --- Wrapper ---
const wrapOpen = wrapperClass ? `<div class="${wrapperClass}">` : '';
const wrapClose = wrapperClass ? '</div>' : '';

// --- Generate HTML ---
const [vw, vh] = viewport.split('x').map(Number);

const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=${vw}, initial-scale=1.0">
${baseTag}
  <title>${title}</title>
${cssLinks}
${inlineBlock}
  <style>
    /* Test harness reset — isolate component */
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body {
      width: ${vw}px;
      min-height: 0;
      overflow-x: hidden;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    /* Hide any scrollbars for clean screenshots */
    ::-webkit-scrollbar { display: none; }
    body { -ms-overflow-style: none; scrollbar-width: none; }
  </style>
</head>
<body>
${wrapOpen}
${componentHtml}
${wrapClose}
${jsTags}
</body>
</html>`;

// --- Write output ---
fs.mkdirSync(path.dirname(outputPath), { recursive: true });
fs.writeFileSync(outputPath, html, 'utf8');
console.log(`✅ Test harness: ${outputPath} (${cssFiles.length} CSS, ${jsFiles.length} JS)`);
