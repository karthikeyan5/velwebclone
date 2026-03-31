#!/usr/bin/env node
/**
 * main.js — VelTools Website Cloner CLI
 * 
 * Two pipelines:
 * 
 * DIRECT (no LLM required):
 *   node main.js extract --url <site> --output <dir> --pipeline direct
 *   node main.js build --dir <dir> --deploy <public-dir> --clone-base <url>
 *   → Fully deterministic. Zero inline CSS via auto theme generation.
 *   → Output: modern Tailwind site, some wrapper div bloat, all content preserved.
 * 
 * REFINED (LLM available):
 *   node main.js extract --url <site> --output <dir> --pipeline refined
 *   [agent reads prompts/<slug>/prompt.md, writes body.html]
 *   node main.js build --dir <dir> --deploy <public-dir> --clone-base <url>
 *   → Cleaner DOM, responsive patterns, collapsed wrappers.
 * 
 * Both produce: Tailwind classes, component architecture, zero inline CSS,
 * all content verbatim, scored against original.
 * 
 * Individual steps:
 *   node main.js freeze    --url <url> --output <dir>
 *   node main.js surgery   --url <url> --output <file> [--images-dir <dir>]
 *   node main.js convert   --input <surgery.html> --output <dir>
 *   node main.js assemble  --dir <dir> --body <body.html> --output <file>
 *   node main.js score     --original <url> --clone <url> [--output-dir <dir>]
 */

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const scriptsDir = __dirname;
const args = process.argv.slice(2);
const command = args[0];

function getArg(name, defaultVal) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1 || idx + 1 >= args.length) return defaultVal || null;
  return args[idx + 1];
}

function hasFlag(name) {
  return args.includes(`--${name}`);
}

function run(cmd, opts = {}) {
  const display = cmd.length > 120 ? cmd.substring(0, 117) + '...' : cmd;
  if (!opts.silent) console.log(`\n▶ ${display}`);
  try {
    return execSync(cmd, {
      encoding: 'utf8',
      stdio: opts.capture ? 'pipe' : (opts.silent ? 'pipe' : 'inherit'),
      timeout: opts.timeout || 300000,
      cwd: opts.cwd || scriptsDir,
    });
  } catch (e) {
    if (opts.allowFail) {
      if (!opts.silent) console.error(`  ⚠️ Failed: ${e.message.substring(0, 80)}`);
      return null;
    }
    throw e;
  }
}

function script(name) {
  return `"${path.join(scriptsDir, name)}"`;
}

function loadPages(dir) {
  const pagesFile = path.join(dir, 'pages.json');
  if (!fs.existsSync(pagesFile)) {
    console.error('ERROR: No pages.json found. Run freeze first.');
    process.exit(1);
  }
  const { pages } = JSON.parse(fs.readFileSync(pagesFile, 'utf8'));
  const slugMap = fs.existsSync(path.join(dir, 'slug-map.json'))
    ? JSON.parse(fs.readFileSync(path.join(dir, 'slug-map.json'), 'utf8'))
    : {};
  return { pages, slugMap };
}

function getSlug(page, slugMap) {
  return slugMap[page.url] || page.path.replace(/\//g, '_').replace(/^_|_$/g, '') || 'index';
}

// ═══════════════════════════════════════════════════════════════
// EXTRACT
// ═══════════════════════════════════════════════════════════════
if (command === 'extract') {
  const url = getArg('url');
  const outputDir = getArg('output');
  const pipeline = getArg('pipeline', 'direct');  // direct | refined

  if (!url || !outputDir) {
    console.error('Usage: node main.js extract --url <site-url> --output <dir> [--pipeline direct|refined]');
    process.exit(1);
  }

  if (!['direct', 'refined'].includes(pipeline)) {
    console.error('ERROR: --pipeline must be "direct" or "refined"');
    process.exit(1);
  }

  console.log(`\n╔═══════════════════════════════════════════╗`);
  console.log(`║  VelClone Extract — ${pipeline.toUpperCase().padEnd(22)} ║`);
  console.log(`║  ${url.padEnd(42).substring(0, 42)} ║`);
  console.log(`╚═══════════════════════════════════════════╝`);

  fs.mkdirSync(outputDir, { recursive: true });
  const surgeryDir = path.join(outputDir, 'surgery');
  const pagesDir = path.join(outputDir, 'pages');   // direct pipeline output
  const promptsDir = path.join(outputDir, 'prompts'); // refined pipeline output
  const imagesDir = path.join(outputDir, 'images');
  const themeDir = path.join(outputDir, 'theme');
  const componentsDir = path.join(outputDir, 'components');
  const force = hasFlag('force');

  // Save pipeline choice
  const meta = { url, pipeline, extractedAt: new Date().toISOString() };
  fs.writeFileSync(path.join(outputDir, 'meta.json'), JSON.stringify(meta, null, 2));

  // ── Step 1: Freeze ──
  console.log('\n═══ STEP 1: FREEZE ═══');
  if (fs.existsSync(path.join(outputDir, 'pages.json')) && !force) {
    console.log('  Freeze data exists, skipping. Use --force to re-freeze.');
  } else {
    run(`bash ${script('freeze.sh')} "${url}" "${outputDir}"`, { timeout: 1200000 });
  }

  const { pages, slugMap } = loadPages(outputDir);
  console.log(`  Found ${pages.length} pages`);

  // ── Step 2: DOM Surgery ──
  console.log('\n═══ STEP 2: DOM SURGERY ═══');
  fs.mkdirSync(surgeryDir, { recursive: true });

  for (const p of pages) {
    const slug = getSlug(p, slugMap);
    const outFile = path.join(surgeryDir, `${slug}.html`);

    if (fs.existsSync(outFile) && !force) {
      console.log(`  ⏭ ${slug}`);
      continue;
    }

    console.log(`  🔧 ${slug}`);
    run(`node ${script('dom-surgery.js')} "${p.url}" "${outFile}" --images-dir "${imagesDir}" --components`,
      { timeout: 60000, allowFail: true, silent: true });
  }

  // ── Step 3: Style-to-Tailwind + Theme ──
  console.log('\n═══ STEP 3: AUTO-CONVERT TO TAILWIND ═══');
  fs.mkdirSync(themeDir, { recursive: true });

  // Collect site-wide theme by processing all pages
  const allThemeFiles = [];

  if (pipeline === 'direct') {
    // Direct: auto-convert → assemble immediately
    fs.mkdirSync(pagesDir, { recursive: true });

    for (const p of pages) {
      const slug = getSlug(p, slugMap);
      const surgeryFile = path.join(surgeryDir, `${slug}.html`);
      const convertedFile = path.join(pagesDir, `${slug}.html`);
      const pageTheme = path.join(themeDir, `${slug}.css`);

      if (!fs.existsSync(surgeryFile)) {
        console.log(`  ⏭ ${slug} (no surgery output)`);
        continue;
      }

      if (fs.existsSync(convertedFile) && !force) {
        console.log(`  ⏭ ${slug}`);
        continue;
      }

      const out = run(
        `node ${script('style-to-tailwind.js')} "${surgeryFile}" "${convertedFile}" --theme "${pageTheme}"`,
        { capture: true, allowFail: true }
      );

      if (out) {
        const match = out.match(/Remaining for agent: (\d+)/);
        console.log(`  ✅ ${slug} — ${match ? match[1] : '?'} remaining`);
        if (fs.existsSync(pageTheme)) allThemeFiles.push(pageTheme);
      } else {
        console.log(`  ❌ ${slug}`);
      }
    }

    // Merge all per-page themes into one site theme
    if (allThemeFiles.length > 0) {
      const seen = new Set();
      const mergedLines = [
        '/* Site Theme — auto-generated from extracted computed styles */',
        '/* Edit these to retheme the entire site */',
        '',
      ];
      for (const tf of allThemeFiles) {
        for (const line of fs.readFileSync(tf, 'utf8').split('\n')) {
          if (line.startsWith('/*') && line.includes('Auto-generated')) continue;
          if (line.startsWith('/*') && line.includes('Edit these')) continue;
          if (!line.trim() && mergedLines[mergedLines.length - 1] === '') continue;
          // Deduplicate CSS rules
          const ruleMatch = line.match(/^(\.[^ ]+)\s*\{/);
          if (ruleMatch) {
            if (seen.has(ruleMatch[1])) continue;
            seen.add(ruleMatch[1]);
          }
          mergedLines.push(line);
        }
      }
      const siteTheme = path.join(outputDir, 'theme.css');
      fs.writeFileSync(siteTheme, mergedLines.join('\n'));
      console.log(`\n  Site theme: ${siteTheme} (${seen.size} utility classes)`);
    }

    console.log(`\n═══ DIRECT EXTRACT COMPLETE ═══`);
    console.log(`  Pages: ${pages.length}`);
    console.log(`  Converted pages: ${pagesDir}/`);
    console.log(`  Site theme: ${path.join(outputDir, 'theme.css')}`);
    console.log(`\n  Next: node main.js build --dir "${outputDir}" --deploy <public-dir> --clone-base <url>`);

  } else {
    // Refined: auto-convert → generate prompts for agent
    fs.mkdirSync(promptsDir, { recursive: true });

    let totalRemaining = 0;
    for (const p of pages) {
      const slug = getSlug(p, slugMap);
      const surgeryFile = path.join(surgeryDir, `${slug}.html`);
      const promptDir = path.join(promptsDir, slug);

      if (!fs.existsSync(surgeryFile)) {
        console.log(`  ⏭ ${slug} (no surgery output)`);
        continue;
      }

      if (fs.existsSync(path.join(promptDir, 'prompt.md')) && !force) {
        console.log(`  ⏭ ${slug}`);
        continue;
      }

      const out = run(
        `node ${script('tailwind-convert.js')} "${surgeryFile}" "${promptDir}"`,
        { capture: true, allowFail: true }
      );

      if (out) {
        const match = out.match(/Remaining for agent: (\d+)/);
        const remaining = match ? parseInt(match[1]) : 0;
        totalRemaining += remaining;
        console.log(`  ✅ ${slug} — ${remaining} remaining for agent`);
      } else {
        console.log(`  ❌ ${slug}`);
      }
    }

    console.log(`\n═══ REFINED EXTRACT COMPLETE ═══`);
    console.log(`  Pages: ${pages.length}`);
    console.log(`  Total remaining styles for agent: ${totalRemaining}`);
    console.log(`  Prompts: ${promptsDir}/`);
    console.log(`\n  Next: Agent reads each prompt, converts to Tailwind, writes body.html`);
    console.log(`  Then: node main.js build --dir "${outputDir}" --deploy <public-dir> --clone-base <url>`);
  }
}

// ═══════════════════════════════════════════════════════════════
// BUILD — assemble + deploy + score
// ═══════════════════════════════════════════════════════════════
else if (command === 'build') {
  const dir = getArg('dir');
  const deployDir = getArg('deploy');
  const cloneBase = getArg('clone-base', 'http://localhost:3700');

  if (!dir) {
    console.error('Usage: node main.js build --dir <extract-dir> --deploy <public-dir> --clone-base <url>');
    process.exit(1);
  }

  // Detect pipeline from meta.json
  const metaFile = path.join(dir, 'meta.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const pipeline = meta.pipeline || 'direct';

  console.log(`\n╔═══════════════════════════════════════════╗`);
  console.log(`║  VelClone Build — ${pipeline.toUpperCase().padEnd(24)} ║`);
  console.log(`╚═══════════════════════════════════════════╝`);

  const { pages, slugMap } = loadPages(dir);
  const scoresDir = path.join(dir, 'scores');
  fs.mkdirSync(scoresDir, { recursive: true });

  // ── Deploy assets ──
  if (deployDir) {
    fs.mkdirSync(deployDir, { recursive: true });
    
    // Copy assets dir (CSS/fonts from freeze)
    const assetsSource = path.join(dir, 'assets');
    const assetsTarget = path.join(deployDir, 'assets');
    if (fs.existsSync(assetsSource) && !fs.existsSync(assetsTarget)) {
      run(`cp -r "${assetsSource}" "${assetsTarget}"`, { silent: true });
      console.log(`  📎 Assets (CSS/fonts): ${assetsTarget}`);
    }
    
    // Copy/symlink images
    const imagesDir = path.join(dir, 'images');
    const imagesTarget = path.join(deployDir, 'images');
    if (fs.existsSync(imagesDir) && !fs.existsSync(imagesTarget)) {
      fs.symlinkSync(imagesDir, imagesTarget);
      console.log(`  📎 Images: ${imagesTarget} → ${imagesDir}`);
    }
    
    // Copy theme.css if exists
    const siteTheme = path.join(dir, 'theme.css');
    if (fs.existsSync(siteTheme)) {
      const compDir = path.join(deployDir, 'components');
      fs.mkdirSync(compDir, { recursive: true });
      fs.copyFileSync(siteTheme, path.join(compDir, 'theme.css'));
      console.log(`  📎 Theme: ${path.join(compDir, 'theme.css')}`);
    }
  }

  const results = [];

  for (const p of pages) {
    const slug = getSlug(p, slugMap);

    // Determine source based on pipeline
    let sourceFile;
    if (pipeline === 'freeze') {
      sourceFile = path.join(dir, 'frozen', `${slug}.html`);
    } else if (pipeline === 'direct') {
      sourceFile = path.join(dir, 'pages', `${slug}.html`);
    } else {
      // Refined: use body.html from agent, assembled via template
      const promptDir = path.join(dir, 'prompts', slug);
      const bodyFile = path.join(promptDir, 'body.html');
      if (!fs.existsSync(bodyFile)) {
        console.log(`  ⏭ ${slug} (no body.html — agent hasn't converted yet)`);
        continue;
      }
      sourceFile = bodyFile;
    }

    if (!fs.existsSync(sourceFile)) {
      console.log(`  ⏭ ${slug} (not built yet)`);
      continue;
    }

    // Determine output path
    let outPath;
    if (deployDir) {
      outPath = slug === 'index'
        ? path.join(deployDir, 'index.html')
        : path.join(deployDir, slug, 'index.html');
    } else {
      outPath = path.join(dir, 'built', slug, 'index.html');
    }

    const outDir = path.dirname(outPath);
    fs.mkdirSync(outDir, { recursive: true });

    if (pipeline === 'freeze') {
      // Freeze pages: copy HTML, fix relative paths for nested pages
      let html = fs.readFileSync(sourceFile, 'utf8');
      if (slug !== 'index') {
        // Nested pages need ../ prefix for assets and images
        html = html.replace(/href="assets\//g, 'href="../assets/');
        html = html.replace(/src="images\//g, 'src="../images/');
        html = html.replace(/"images\//g, '"../images/');
      }
      fs.writeFileSync(outPath, html);
      console.log(`  📄 ${slug}`);
    } else if (pipeline === 'direct') {
      // Direct pages: fix paths and clean up component placeholders
      let html = fs.readFileSync(sourceFile, 'utf8');
      
      // Calculate relative prefix: index.html at root needs '', nested needs '../'
      const isRoot = (slug === 'index');
      const prefix = isRoot ? '' : '../';
      
      // Fix data-root references (../components/ → components/ for root, ../../ for nested)
      html = html.replace(/href="\.\.\/components\/base\.css"/g, `href="${prefix}components/theme.css"`);
      html = html.replace(/src="\.\.\/components\/loader\.js"/g, '');
      
      // Fix image paths for nested pages
      if (!isRoot) {
        html = html.replace(/src="images\//g, `src="../images/`);
        html = html.replace(/href="assets\//g, `href="../assets/`);
      }
      
      // Remove component placeholder divs (header/footer not rendered in direct pipeline)
      html = html.replace(/<div\s+data-component="(header|footer)"[^>]*><\/div>\s*/g, '');
      
      // Remove loader.js script tag entirely
      html = html.replace(/<script\s+src="[^"]*loader\.js"><\/script>\s*/g, '');
      
      fs.writeFileSync(outPath, html);
      console.log(`  📄 ${slug}`);
    } else {
      // Refined: assemble from template + body
      const promptDir = path.join(dir, 'prompts', slug);
      console.log(`  📄 Assembling ${slug}`);
      run(`node ${script('assemble-page.js')} "${promptDir}" "${sourceFile}" "${outPath}"`,
        { silent: true });
    }

    results.push({ slug, url: p.url, path: p.path, outPath });
  }

  // ── Score all pages ──
  if (results.length > 0) {
    console.log(`\n═══ SCORING ${results.length} pages ═══`);

    const scoreResults = [];
    for (const r of results) {
      const clonePath = r.path === '/' ? '/' : r.path;
      const cloneUrl = cloneBase + clonePath;
      const scoreDir = path.join(scoresDir, r.slug);

      console.log(`\n  📊 ${r.slug}`);
      const out = run(
        `node ${script('score-page.js')} "${r.url}" "${cloneUrl}" --output-dir "${scoreDir}"`,
        { capture: true, timeout: 120000, allowFail: true }
      );
      if (out) {
        console.log(out.trim().split('\n').map(l => `    ${l}`).join('\n'));
        const desktopMatch = out.match(/desktop.*?RMSE:\s*([\d.]+)/i);
        const mobileMatch = out.match(/mobile.*?RMSE:\s*([\d.]+)/i);
        scoreResults.push({
          slug: r.slug,
          desktop: desktopMatch ? parseFloat(desktopMatch[1]) : null,
          mobile: mobileMatch ? parseFloat(mobileMatch[1]) : null,
        });
      }
    }

    // ── Summary ──
    console.log(`\n╔═══════════════════════════════════════════════════════════════════╗`);
    console.log(`║  SCORECARD — ${pipeline.toUpperCase()} PIPELINE${' '.repeat(38 - pipeline.length)}║`);
    console.log(`╠═══════════════════════════════════════════════════════════════════╣`);
    console.log(`║  ${'Page'.padEnd(30)} ${'Desktop'.padEnd(14)} ${'Mobile'.padEnd(14)}   ║`);
    console.log(`║  ${'─'.repeat(30)} ${'─'.repeat(14)} ${'─'.repeat(14)}   ║`);
    let dPass = 0, mPass = 0;
    for (const s of scoreResults) {
      const dStatus = s.desktop !== null && s.desktop <= 0.3 ? '✅' : '⚠️';
      const mStatus = s.mobile !== null && s.mobile <= 0.3 ? '✅' : '⚠️';
      if (s.desktop <= 0.3) dPass++;
      if (s.mobile <= 0.3) mPass++;
      console.log(`║  ${dStatus} ${s.slug.padEnd(28)} ${(s.desktop?.toFixed(4) || 'n/a').padEnd(14)} ${mStatus} ${(s.mobile?.toFixed(4) || 'n/a').padEnd(10)} ║`);
    }
    console.log(`╠═══════════════════════════════════════════════════════════════════╣`);
    console.log(`║  Desktop: ${dPass}/${scoreResults.length} pass | Mobile: ${mPass}/${scoreResults.length} pass${' '.repeat(Math.max(0, 30 - String(dPass).length - String(scoreResults.length).length - String(mPass).length))}║`);
    console.log(`╚═══════════════════════════════════════════════════════════════════╝`);

    fs.writeFileSync(path.join(scoresDir, 'summary.json'), JSON.stringify(scoreResults, null, 2));
  }
}

// ═══════════════════════════════════════════════════════════════
// INDIVIDUAL STEPS
// ═══════════════════════════════════════════════════════════════
else if (command === 'freeze') {
  const url = getArg('url');
  const output = getArg('output');
  if (!url || !output) { console.error('Usage: node main.js freeze --url <url> --output <dir>'); process.exit(1); }
  run(`bash ${script('freeze.sh')} "${url}" "${output}"`, { timeout: 1200000 });
}

else if (command === 'surgery') {
  const url = getArg('url');
  const output = getArg('output');
  const imagesDir = getArg('images-dir');
  if (!url || !output) { console.error('Usage: node main.js surgery --url <url> --output <file> [--images-dir <dir>] [--components]'); process.exit(1); }
  let cmd = `node ${script('dom-surgery.js')} "${url}" "${output}"`;
  if (imagesDir) cmd += ` --images-dir "${imagesDir}"`;
  if (hasFlag('components')) cmd += ' --components';
  run(cmd, { timeout: 60000 });
}

else if (command === 'convert') {
  const input = getArg('input');
  const output = getArg('output');
  const theme = getArg('theme');
  if (!input || !output) { console.error('Usage: node main.js convert --input <surgery.html> --output <dir> [--theme <theme.css>]'); process.exit(1); }
  let cmd = `node ${script('style-to-tailwind.js')} "${input}" "${output}"`;
  if (theme) cmd += ` --theme "${theme}"`;
  run(cmd);
}

else if (command === 'assemble') {
  const dir = getArg('dir');
  const body = getArg('body');
  const output = getArg('output');
  if (!dir || !body || !output) { console.error('Usage: node main.js assemble --dir <dir> --body <body.html> --output <file>'); process.exit(1); }
  run(`node ${script('assemble-page.js')} "${dir}" "${body}" "${output}"`);
}

else if (command === 'score') {
  const original = getArg('original');
  const clone = getArg('clone');
  const outputDir = getArg('output-dir', '/tmp/score-output');
  if (!original || !clone) { console.error('Usage: node main.js score --original <url> --clone <url> [--output-dir <dir>]'); process.exit(1); }
  run(`node ${script('score-page.js')} "${original}" "${clone}" --output-dir "${outputDir}"`);
}

// ═══════════════════════════════════════════════════════════════
// REVIEW — human review flow
// ═══════════════════════════════════════════════════════════════
else if (command === 'review') {
  const dir = getArg('dir');
  const port = parseInt(getArg('port', '3800'));
  const cloneBase = getArg('clone-base', 'http://localhost:3700');

  if (!dir) {
    console.error('Usage: node main.js review --dir <extract-dir> [--port 3800] [--clone-base <url>]');
    process.exit(1);
  }

  const metaFile = path.join(dir, 'meta.json');
  const meta = fs.existsSync(metaFile) ? JSON.parse(fs.readFileSync(metaFile, 'utf8')) : {};
  const { pages, slugMap } = loadPages(dir);
  const scoresDir = path.join(dir, 'scores');

  // Build review data from extraction + scores
  const reviewPages = pages.map((p) => {
    const slug = getSlug(p, slugMap);
    const scoreFile = path.join(scoresDir, slug, 'scores.json');
    let scores = {};
    if (fs.existsSync(scoreFile)) {
      try {
        const raw = JSON.parse(fs.readFileSync(scoreFile, 'utf8'));
        scores = {
          desktop: raw.desktop ? raw.desktop.rmse : null,
          mobile: raw.mobile ? raw.mobile.rmse : null,
        };
      } catch { /* ignore */ }
    }
    return { slug, path: p.path, url: p.url, status: 'pending', scores, notes: '' };
  });

  const reviewData = {
    site: meta.url || 'unknown',
    pipeline: meta.pipeline || 'unknown',
    originalBase: meta.url ? new URL(meta.url).origin : '',
    cloneBase,
    scoresDir: `/scores`,
    extractDir: dir,
    pages: reviewPages,
  };

  // Write review.json for reference
  const reviewJsonPath = path.join(dir, 'review.json');
  fs.writeFileSync(reviewJsonPath, JSON.stringify(reviewData, null, 2));
  console.log(`Review data: ${reviewJsonPath}`);

  // Serve the review UI
  const http = require('http');
  const mimeTypes = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.json': 'application/json', '.png': 'image/png', '.jpg': 'image/jpeg',
    '.svg': 'image/svg+xml',
  };

  const server = http.createServer((req, res) => {
    const url = new URL(req.url, `http://localhost:${port}`);

    // API: review data
    if (url.pathname === '/velbridge/review/data') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify(reviewData));
    }

    // API: save review state
    if (url.pathname === '/velbridge/review/save' && req.method === 'POST') {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        try {
          const saved = JSON.parse(body);
          fs.writeFileSync(reviewJsonPath, JSON.stringify(saved, null, 2));
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
        } catch (e) {
          res.writeHead(400);
          res.end(JSON.stringify({ error: e.message }));
        }
      });
      return;
    }

    // Serve score images
    if (url.pathname.startsWith('/scores/')) {
      const filePath = path.join(scoresDir, url.pathname.replace('/scores/', ''));
      if (fs.existsSync(filePath)) {
        const ext = path.extname(filePath);
        res.writeHead(200, { 'Content-Type': mimeTypes[ext] || 'application/octet-stream' });
        return res.end(fs.readFileSync(filePath));
      }
    }

    // Default: serve review-ui.html
    const uiPath = path.join(scriptsDir, 'review-ui.html');
    res.writeHead(200, { 'Content-Type': 'text/html' });
    res.end(fs.readFileSync(uiPath, 'utf8'));
  });

  server.listen(port, () => {
    console.log(`\n🔍 VelClone Review UI running at http://localhost:${port}`);
    console.log(`   Pages: ${reviewPages.length}`);
    console.log(`   Clone base: ${cloneBase}`);
    console.log(`   Press Ctrl+C to stop\n`);
  });
}

else {
  console.log(`VelTools Website Cloner

Usage: node main.js <command> [options]

Pipelines:
  DIRECT (no LLM):
    node main.js extract --url <site> --output <dir> --pipeline direct
    node main.js build --dir <dir> --deploy <public-dir> --clone-base <url>

  REFINED (with LLM):
    node main.js extract --url <site> --output <dir> --pipeline refined
    [agent reads prompts, writes body.html files]
    node main.js build --dir <dir> --deploy <public-dir> --clone-base <url>

Both produce: Tailwind classes, component architecture, zero inline CSS,
all content verbatim, scored against original.

Commands:
  extract   Freeze + surgery + auto-convert
            --url <url> --output <dir> [--pipeline direct|refined] [--force]

  build     Assemble + deploy + score
            --dir <dir> [--deploy <dir>] [--clone-base <url>]

  review    Start human review UI (side-by-side, overlay, mobile diff)
            --dir <dir> [--port 3800] [--clone-base <url>]

  freeze    Freeze site only
  surgery   DOM surgery on one page
  convert   Auto-convert one page
  assemble  Combine template + body
  score     Score one page (desktop + mobile)

Run each command without args for detailed usage.
`);
}
