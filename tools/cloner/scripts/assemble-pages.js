#!/usr/bin/env node
/**
 * assemble-pages.js — Batch assemble pages from verified components + frozen body content
 *
 * Extracts the body content from frozen HTML pages, wraps it with Tailwind
 * header + footer components, and outputs complete assembled pages.
 *
 * Usage:
 *   node assemble-pages.js <frozen-dir> <components-dir> <output-dir> [options]
 *
 * Options:
 *   --base-path <path>      Base URL path for links (default: derived from output dir name)
 *   --source-domain <host>  Original site domain to rewrite in URLs (e.g., example.com)
 *   --images-path <path>    Relative path to images dir (default: images/)
 *   --font <url>            Google Fonts URL to include
 *   --slug <name>           Process only this slug (repeatable)
 *   --custom-bodies <dir>   Directory of per-slug body.html overrides
 *   --pages-json <path>     Path to pages.json for metadata (default: <frozen-dir>/pages.json)
 *
 * Page metadata (title, breadcrumb) is derived automatically from:
 *   1. pages.json if present (preferred)
 *   2. <title> tag in frozen HTML (fallback)
 *   3. Slug humanization (last resort)
 */

const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');

// Parse args
const args = process.argv.slice(2);
if (args.length < 3) {
  console.error('Usage: node assemble-pages.js <frozen-dir> <components-dir> <output-dir> [options]');
  process.exit(1);
}

const frozenDir = args[0];
const componentsDir = args[1];
const outputDir = args[2];

// Defaults
let basePath = null; // will be derived from outputDir name if not set
let sourceDomain = null; // original site domain (e.g., "example.com")
let imagesPath = 'images/';
let fontUrl = '';
const onlySlugs = [];
let customBodiesDir = '';
let pagesJsonPath = path.join(frozenDir, 'pages.json');

for (let i = 3; i < args.length; i++) {
  switch (args[i]) {
    case '--base-path':      basePath = args[++i]; break;
    case '--source-domain':  sourceDomain = args[++i]; break;
    case '--images-path':    imagesPath = args[++i]; break;
    case '--font':           fontUrl = args[++i]; break;
    case '--slug':           onlySlugs.push(args[++i]); break;
    case '--custom-bodies':  customBodiesDir = args[++i]; break;
    case '--pages-json':     pagesJsonPath = args[++i]; break;
    default:
      console.error(`Unknown option: ${args[i]}`);
      process.exit(1);
  }
}

// Derive base path from output directory name if not specified
if (!basePath) {
  basePath = '/' + path.basename(outputDir) + '/';
}

// Ensure base path ends with /
if (!basePath.endsWith('/')) basePath += '/';

// Load pages.json for metadata if available
let pagesMetadata = {};
if (fs.existsSync(pagesJsonPath)) {
  try {
    const pagesData = JSON.parse(fs.readFileSync(pagesJsonPath, 'utf8'));
    // Support array of {url, slug, title} objects
    if (Array.isArray(pagesData)) {
      for (const p of pagesData) {
        const slug = p.slug || urlToSlug(p.url || '');
        if (slug) {
          pagesMetadata[slug] = {
            title: p.title || humanizeSlug(slug),
            url: p.url || '',
          };
        }
      }
    }
    console.log(`  📖 Loaded ${Object.keys(pagesMetadata).length} pages from pages.json`);
  } catch (e) {
    console.warn(`  ⚠️  Could not parse pages.json: ${e.message}`);
  }
}

// Read components (header.html and footer.html are required)
if (!fs.existsSync(path.join(componentsDir, 'header.html'))) {
  console.error(`❌ header.html not found in: ${componentsDir}`);
  process.exit(1);
}
if (!fs.existsSync(path.join(componentsDir, 'footer.html'))) {
  console.error(`❌ footer.html not found in: ${componentsDir}`);
  process.exit(1);
}

const headerHtml = fs.readFileSync(path.join(componentsDir, 'header.html'), 'utf8');
const footerHtml = fs.readFileSync(path.join(componentsDir, 'footer.html'), 'utf8');

// Helper: convert a URL path to a slug
function urlToSlug(url) {
  try {
    const u = new URL(url);
    const parts = u.pathname.replace(/\/$/, '').split('/').filter(Boolean);
    return parts[parts.length - 1] || 'index';
  } catch {
    return url.replace(/^\/+|\/+$/g, '').replace(/\//g, '-') || 'index';
  }
}

// Helper: humanize a slug into a title
function humanizeSlug(slug) {
  if (!slug || slug === 'index') return '';
  return slug
    .replace(/[-_]/g, ' ')
    .replace(/\b\w/g, c => c.toUpperCase());
}

// Extract body content from frozen HTML
function extractBodyContent(frozenHtml) {
  const dom = new JSDOM(frozenHtml);
  const doc = dom.window.document;

  // Check for sidebar layout (blog/event pages)
  const contentInner = doc.querySelector('#content-inner') || doc.querySelector('.site-content-inner');
  if (contentInner && contentInner.classList.contains('multi-columns-row')) {
    return contentInner.innerHTML;
  }

  // Check for content wrapper
  const contentWrapper = doc.querySelector('#content') || doc.querySelector('.site-content');
  if (contentWrapper) {
    const mainEl = contentWrapper.querySelector('#main') || contentWrapper.querySelector('.site-main');
    if (mainEl) return mainEl.innerHTML;
    return contentWrapper.innerHTML;
  }

  // Fallback to <main> or <body>
  const mainEl = doc.querySelector('main') || doc.querySelector('#main') || doc.querySelector('.site-main');
  if (mainEl) return mainEl.innerHTML;

  const body = doc.querySelector('body');
  return body ? body.innerHTML : '';
}

// Extract page title from frozen HTML
function extractPageTitle(frozenHtml) {
  const dom = new JSDOM(frozenHtml);
  const doc = dom.window.document;
  const titleEl = doc.querySelector('title');
  if (!titleEl) return '';
  // Strip "Site Name | Page Title" patterns — return just the page-specific part
  const raw = titleEl.textContent.trim();
  const parts = raw.split(/\s*[|\-–]\s*/);
  // Return the shortest meaningful part (usually the page title, not the site name)
  return parts.find(p => p.length > 0 && p.length < 60) || raw;
}

// Fix image and link paths in HTML content
function fixPaths(html, isSubdir) {
  let fixed = html;

  // Replace absolute URLs to the original source domain
  if (sourceDomain) {
    const domainPattern = new RegExp(`https?://${sourceDomain.replace('.', '\\.')}/`, 'g');
    fixed = fixed.replace(domainPattern, basePath);
    fixed = fixed.replace(domainPattern, basePath); // srcset too
  }

  // Fix relative images/ paths for subdirectory pages
  if (isSubdir) {
    fixed = fixed.replace(/src="images\//g, 'src="../images/');
    fixed = fixed.replace(/url\('images\//g, "url('../images/");
    fixed = fixed.replace(/url\("images\//g, 'url("../images/');
  }

  return fixed;
}

// Build a complete HTML page
function buildPage(slug, bodyContent, pageTitle, isSubdir) {
  // Get metadata from pages.json or derive from slug/title
  const meta = pagesMetadata[slug] || {};
  const title = meta.title || pageTitle || humanizeSlug(slug) || 'Home';
  const isHome = slug === 'index' || slug === '';
  const showBreadcrumb = !isHome && title;
  const breadcrumb = showBreadcrumb ? `Home > ${title}` : '';

  // Adjust component paths for subdirectory pages
  let header = headerHtml;
  let footer = footerHtml;

  if (isSubdir) {
    header = header.replace(/src="images\//g, 'src="../images/');
    footer = footer.replace(/src="images\//g, 'src="../images/');
  }

  // Inject breadcrumb if present in header template
  if (showBreadcrumb) {
    header = header
      .replace('id="page-breadcrumb-bar" style="display:none;', 'id="page-breadcrumb-bar" style="display:block;')
      .replace('id="page-title-text"></h1>', `id="page-title-text">${title}</h1>`)
      .replace('id="breadcrumb-text"></span>', `id="breadcrumb-text">${breadcrumb}</span>`);

    if (isSubdir) {
      header = header.replace("url('images/", "url('../images/");
    }
  }

  const fontTag = fontUrl
    ? `  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link href="${fontUrl}" rel="stylesheet">`
    : '';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
${fontTag}
  <!-- Tailwind CDN -->
  <script src="https://cdn.tailwindcss.com"></script>
  <style>
    /* Base layout styles */
    .site-content { padding: 40px 0; }
    .container { max-width: 1200px; margin: 0 auto; padding: 0 15px; }
    .entry-content img { max-width: 100%; height: auto; }
    .entry-content p { margin-bottom: 15px; }
    .row, .multi-columns-row { display: flex; gap: 30px; flex-wrap: wrap; }
    .col-lg-8, .col-md-8 { flex: 0 0 70%; max-width: 70%; }
    .col-lg-4, .col-md-4 { flex: 0 0 27%; max-width: 27%; }
    .col-lg-12, .col-md-12 { flex: 0 0 100%; max-width: 100%; }
    .col-lg-6, .col-md-6 { flex: 0 0 48%; max-width: 48%; }
  </style>
</head>
<body>

${header}

<div id="content" class="site-content">
  <div class="container">
    <main id="main" class="site-main">
      ${bodyContent}
    </main>
  </div>
</div>

${footer}

</body>
</html>`;
}

// --- Main ---
fs.mkdirSync(outputDir, { recursive: true });
fs.mkdirSync(path.join(outputDir, 'images'), { recursive: true });

const frozenFiles = fs.readdirSync(frozenDir).filter(f => f.endsWith('.html'));
let processed = 0;
let skipped = 0;

for (const file of frozenFiles) {
  const slug = file.replace('.html', '');

  if (onlySlugs.length > 0 && !onlySlugs.includes(slug)) {
    skipped++;
    continue;
  }

  const frozenPath = path.join(frozenDir, file);
  const frozenHtml = fs.readFileSync(frozenPath, 'utf8');
  const isSubdir = slug !== 'index';

  // Custom body override takes priority
  let bodyContent;
  const customBodyPath = customBodiesDir ? path.join(customBodiesDir, `${slug}.html`) : '';
  if (customBodyPath && fs.existsSync(customBodyPath)) {
    bodyContent = fs.readFileSync(customBodyPath, 'utf8');
    console.log(`  📝 ${slug}: using custom body`);
  } else {
    bodyContent = extractBodyContent(frozenHtml);
  }

  const pageTitle = extractPageTitle(frozenHtml);
  const fixedContent = fixPaths(bodyContent, isSubdir);
  const fullPage = buildPage(slug, fixedContent, pageTitle, isSubdir);

  const outPath = path.join(outputDir, file);
  fs.writeFileSync(outPath, fullPage, 'utf8');
  processed++;
  console.log(`  ✅ ${slug} (${(fullPage.length / 1024).toFixed(1)}KB)`);
}

console.log(`\n📦 Assembled ${processed} pages${skipped > 0 ? ` (${skipped} skipped)` : ''}`);
console.log(`   Base path: ${basePath}`);
if (sourceDomain) console.log(`   Source domain rewrites: ${sourceDomain} → ${basePath}`);
