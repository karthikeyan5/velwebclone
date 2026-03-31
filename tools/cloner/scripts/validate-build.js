#!/usr/bin/env node
/**
 * validate-build.js — Post-build validation for cloned pages
 * 
 * Checks:
 * 1. All img src paths reference files that actually exist in images/
 * 2. No broken component references
 * 3. Page structure has expected elements
 * 
 * Usage: node validate-build.js <build-dir> [--fix]
 * 
 * Exit code 0 = all clean, 1 = issues found
 * With --fix: attempts to fix common issues (e.g., wrong image extensions)
 */

const fs = require('fs');
const path = require('path');

const buildDir = process.argv[2];
const fix = process.argv.includes('--fix');

if (!buildDir) {
  console.error('Usage: node validate-build.js <build-dir> [--fix]');
  process.exit(1);
}

let issues = 0;
let fixed = 0;

// Collect all available images
const imagesDir = path.join(buildDir, 'images');
const availableImages = new Set();
if (fs.existsSync(imagesDir)) {
  fs.readdirSync(imagesDir).forEach(f => {
    const stat = fs.statSync(path.join(imagesDir, f));
    if (stat.size > 100) {
      availableImages.add(f);
    }
  });
}
console.log(`\nAvailable images: ${availableImages.size}`);

// Find all HTML files
function findHTML(dir) {
  let files = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory() && entry.name !== 'node_modules' && entry.name !== 'components') {
      files = files.concat(findHTML(full));
    } else if (entry.name.endsWith('.html')) {
      files.push(full);
    }
  }
  return files;
}

const htmlFiles = findHTML(buildDir);
console.log(`HTML files found: ${htmlFiles.length}\n`);

htmlFiles.forEach(file => {
  const rel = path.relative(buildDir, file);
  let content = fs.readFileSync(file, 'utf8');
  const pageIssues = [];
  let pageFixed = 0;

  // Check img src references
  const imgRegex = /src="([^"]*images\/([^"]+))"/g;
  let match;
  while ((match = imgRegex.exec(content)) !== null) {
    const fullSrc = match[1];
    const filename = match[2];
    
    if (!availableImages.has(filename)) {
      // Try to find a close match
      const baseName = filename.replace(/\.[^.]+$/, '').toLowerCase();
      const ext = filename.split('.').pop().toLowerCase();
      
      let bestMatch = null;
      for (const avail of availableImages) {
        const availBase = avail.replace(/\.[^.]+$/, '').toLowerCase();
        if (availBase === baseName || avail.toLowerCase().includes(baseName) || baseName.includes(availBase)) {
          bestMatch = avail;
          break;
        }
      }
      
      if (bestMatch && fix) {
        const oldSrc = match[0];
        const depth = fullSrc.split('/').length - 2; // count ../ levels
        const prefix = fullSrc.substring(0, fullSrc.lastIndexOf('/') + 1);
        const newSrc = `src="${prefix}${bestMatch}"`;
        content = content.replace(oldSrc, newSrc);
        pageFixed++;
        pageIssues.push(`  FIXED: ${filename} → ${bestMatch}`);
      } else {
        pageIssues.push(`  MISSING: ${filename}${bestMatch ? ` (suggestion: ${bestMatch})` : ' (no match found)'}`);
        issues++;
      }
    }
  }

  // Check component references
  const compRegex = /data-component="([^"]+)"/g;
  while ((match = compRegex.exec(content)) !== null) {
    const compFile = path.join(buildDir, 'components', match[1] + '.html');
    if (!fs.existsSync(compFile)) {
      pageIssues.push(`  MISSING COMPONENT: components/${match[1]}.html`);
      issues++;
    }
  }

  // Check base.css reference
  if (!content.includes('components/base.css') && !content.includes('base.css')) {
    pageIssues.push(`  WARNING: No base.css reference`);
  }

  // Check loader.js reference
  if (!content.includes('loader.js')) {
    pageIssues.push(`  WARNING: No loader.js reference`);
  }

  if (pageIssues.length > 0) {
    console.log(`${rel}:`);
    pageIssues.forEach(i => console.log(i));
    console.log();
  }

  if (pageFixed > 0) {
    fs.writeFileSync(file, content);
    fixed += pageFixed;
  }
});

// Summary
console.log('─'.repeat(50));
if (issues === 0 && fixed === 0) {
  console.log('✅ All checks passed!');
} else {
  if (fixed > 0) console.log(`🔧 Fixed: ${fixed} image references`);
  if (issues > 0) console.log(`❌ Issues remaining: ${issues}`);
}

process.exit(issues > 0 ? 1 : 0);
