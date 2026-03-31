#!/usr/bin/env node
/**
 * tailwind-convert.js — Prepare surgery output for agent Tailwind conversion
 * 
 * Pipeline: dom-surgery.js → style-to-tailwind.js (auto) → this script → agent
 * 
 * 1. Runs style-to-tailwind.js to convert ~95% of styles deterministically
 * 2. Analyzes what's left for the agent
 * 3. Generates a focused prompt for the agent (just cleanup + restructure)
 * 4. Outputs template.html for final assembly
 * 
 * Usage: node tailwind-convert.js <surgery-input.html> <output-dir>
 */

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const inputFile = process.argv[2];
const outputDir = process.argv[3];

if (!inputFile || !outputDir) {
  console.error('Usage: node tailwind-convert.js <surgery-input.html> <output-dir>');
  process.exit(1);
}

fs.mkdirSync(outputDir, { recursive: true });
const scriptsDir = __dirname;

// ─── Step 1: Run deterministic style converter ────────────────
const autoConverted = path.join(outputDir, 'auto-converted.html');
try {
  const out = execSync(`node "${path.join(scriptsDir, 'style-to-tailwind.js')}" "${inputFile}" "${autoConverted}"`, 
    { encoding: 'utf8' });
  console.log(out.trim());
} catch (e) {
  console.error('style-to-tailwind.js failed:', e.message);
  process.exit(1);
}

const html = fs.readFileSync(autoConverted, 'utf8');

// ─── Step 2: Extract page parts ───────────────────────────────
const headerDivMatch = html.match(/<div[^>]*data-component="header"[^>]*><\/div>/);
const footerDivMatch = html.match(/<div[^>]*data-component="footer"[^>]*>/);

if (!headerDivMatch || !footerDivMatch) {
  console.error('ERROR: Could not find header/footer component divs');
  process.exit(1);
}

const headerEnd = html.indexOf(headerDivMatch[0]) + headerDivMatch[0].length;
const footerStart = html.indexOf(footerDivMatch[0]);
const bodyContent = html.substring(headerEnd, footerStart).trim();

// Extract metadata
const titleMatch = html.match(/<title>([^<]+)<\/title>/);
const title = titleMatch ? titleMatch[1] : 'Page';
const dataRootMatch = headerDivMatch[0].match(/data-root="([^"]+)"/);
const breadcrumbMatch = headerDivMatch[0].match(/data-breadcrumb="([^"]+)"/);
const dataRoot = dataRootMatch ? dataRootMatch[1] : '../';
const breadcrumb = breadcrumbMatch ? breadcrumbMatch[1] : title;

// ─── Step 3: Analyze remaining work ───────────────────────────
const remainingStyles = [];
const styleRegex = /style="([^"]+)"/g;
let match;
while ((match = styleRegex.exec(bodyContent)) !== null) {
  remainingStyles.push(match[1]);
}

// Count wrapper divs that could be collapsed
const divCount = (bodyContent.match(/<div\b/g) || []).length;
const brCount = (bodyContent.match(/<br\b/g) || []).length;

// Unique remaining style patterns
const uniqueRemaining = [...new Set(remainingStyles)].sort();

// ─── Step 4: Generate focused agent prompt ────────────────────
const prompt = `Clean up this pre-converted Tailwind HTML. ~95% of styles are already converted to Tailwind classes.

## YOUR JOB (small, focused)
1. **Collapse wrapper divs** — remove divs that just wrap a single child with no meaningful classes. Flatten the DOM.
2. **Fix remaining inline styles** — ${uniqueRemaining.length} unique patterns remain (listed below). Convert to Tailwind classes where possible, keep as inline for custom brand colors.
3. **Add responsive stacking** — any \`flex\` container with side-by-side children should be \`flex-col md:flex-row\` (stack on mobile).
4. **Clean up \`<br/>\` tags** — replace consecutive \`<br/>\` with \`<p>\` tags inside a \`space-y-4\` container.
5. **Remove fixed heights** — any remaining height classes should be removed (let content flow).
6. **Images** — ensure all have \`w-full h-auto\` or appropriate responsive sizing. No fixed pixel dimensions.

## RULES
- **Content is SACRED** — do NOT change any text, image src, alt, or link href.
- **Keep ALL existing Tailwind classes** — only add to them or restructure elements.
- **Custom colors stay inline** — any rgb/rgba color not in Tailwind v2 CDN must remain as \`style="color: ..."\`.

## REMAINING INLINE STYLES (${uniqueRemaining.length} unique patterns)
${uniqueRemaining.map(s => `- \`${s}\``).join('\n')}

## STATS
- ${divCount} div elements (target: collapse ~50% of these)
- ${brCount} br tags (target: replace with proper paragraph spacing)
- ${remainingStyles.length} total elements with remaining inline styles

## INPUT HTML (body content, between header and footer)
\`\`\`html
${bodyContent}
\`\`\`

## OUTPUT
Return ONLY the cleaned HTML body content. No \`<html>\`, \`<head>\`, \`<body>\`, or component divs.
Start with \`<main>\` or \`<section>\` as outermost element.`;

// ─── Step 5: Write outputs ────────────────────────────────────
fs.writeFileSync(path.join(outputDir, 'prompt.md'), prompt);
fs.writeFileSync(path.join(outputDir, 'body-pre.html'), bodyContent);

// Write page template
const template = `<!DOCTYPE html>
<html lang="en" data-root="${dataRoot}">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title}</title>
  <link rel="stylesheet" href="${dataRoot}components/base.css">
  <link href="https://cdn.jsdelivr.net/npm/tailwindcss@2.2.19/dist/tailwind.min.css" rel="stylesheet">
  <link href="https://fonts.googleapis.com/css2?family=Rubik:wght@300;400;500;600;700&family=Poppins:wght@300;400;500;600;700&display=swap" rel="stylesheet">
  <style>
    body { font-family: Rubik, Tahoma, Geneva, sans-serif; font-size: 15px; color: rgb(91, 94, 99); }
  </style>
</head>
<body>
  <div data-component="header" data-title="${title}" data-breadcrumb="${breadcrumb}"></div>
{{BODY}}
  <div data-component="footer"></div>
  <script src="${dataRoot}components/loader.js"></script>
</body>
</html>`;

fs.writeFileSync(path.join(outputDir, 'template.html'), template);

// Intent metadata
const intent = {
  title, breadcrumb, dataRoot,
  remainingStyles: uniqueRemaining.length,
  totalElements: remainingStyles.length,
  divs: divCount,
  brs: brCount,
};
fs.writeFileSync(path.join(outputDir, 'intent.json'), JSON.stringify(intent, null, 2));

console.log(`\ntailwind-convert.js (with auto-conversion)`);
console.log(`  Remaining for agent: ${uniqueRemaining.length} unique style patterns across ${remainingStyles.length} elements`);
console.log(`  Wrapper divs to collapse: ~${divCount}`);
console.log(`  Prompt: ${(prompt.length / 1024).toFixed(1)}KB → ${path.join(outputDir, 'prompt.md')}`);
