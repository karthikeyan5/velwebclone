#!/usr/bin/env node
/**
 * style-to-tailwind.js — Deterministic inline style → Tailwind class converter
 * 
 * Reads DOM Surgery HTML (inline styles) and converts as many styles as possible
 * to Tailwind classes deterministically. What it can't convert stays as inline
 * styles for the agent to handle.
 * 
 * Usage: node style-to-tailwind.js <input.html> <output.html>
 * 
 * This reduces the LLM's job from "convert everything" to "clean up what's left."
 * 
 * Handles:
 * - Widths (percentage → w-1/2, w-1/3, w-2/5, etc.)
 * - Display (flex, grid, inline-block, block)
 * - Flex properties (flex-wrap, flex-direction, justify, align)
 * - Padding/margin (common values → p-4, m-auto, etc.)
 * - Text alignment
 * - Font sizes, weights
 * - Colors (maps to closest Tailwind color)
 * - Border radius
 * - Max-width containers
 * - Responsive patterns (detects column layouts → flex-col md:flex-row)
 * - Collapses single-child wrapper divs
 * - Removes fixed heights (let content flow)
 */

const fs = require('fs');
const path = require('path');

const inputFile = process.argv[2];
const outputFile = process.argv[3];

if (!inputFile || !outputFile) {
  console.error('Usage: node style-to-tailwind.js <input.html> <output.html>');
  process.exit(1);
}

// ─── Tailwind mapping tables ──────────────────────────────────

const widthMap = {
  '100%': 'w-full',
  '50%': 'w-full md:w-1/2',
  '33.33%': 'w-full md:w-1/3',
  '66.67%': 'w-full md:w-2/3',
  '25%': 'w-full md:w-1/4',
  '75%': 'w-full md:w-3/4',
  '40%': 'w-full md:w-2/5',
  '60%': 'w-full md:w-3/5',
  '20%': 'w-full md:w-1/5',
  '80%': 'w-full md:w-4/5',
};

const paddingMap = {
  '0px': '0', '4px': '1', '8px': '2', '10px': '2.5', '12px': '3',
  '15px': '4', '16px': '4', '20px': '5', '24px': '6', '25px': '6',
  '30px': '8', '32px': '8', '40px': '10', '45px': '12',
  '48px': '12', '60px': '16', '64px': '16', '70px': '20',
  '80px': '20', '90px': '24', '96px': '24', '100px': '24',
  '160px': '40',
};

// Fuzzy padding lookup — round to nearest Tailwind value
function fuzzyPadding(val) {
  if (paddingMap[val]) return paddingMap[val];
  const px = parseFloat(val);
  if (isNaN(px)) return null;
  // Find closest value
  const twValues = [0, 4, 8, 10, 12, 15, 16, 20, 24, 25, 30, 32, 40, 45, 48, 60, 64, 70, 80, 90, 96, 100, 160];
  let closest = twValues[0];
  for (const tv of twValues) {
    if (Math.abs(tv - px) < Math.abs(closest - px)) closest = tv;
  }
  return paddingMap[closest + 'px'] || null;
}

const marginMap = { ...paddingMap, 'auto': 'auto' };

const fontSizeMap = {
  '12px': 'text-xs', '14px': 'text-sm', '15px': 'text-sm',
  '16px': 'text-base', '17px': 'text-base', '18px': 'text-lg',
  '20px': 'text-xl', '22px': 'text-xl', '24px': 'text-2xl',
  '30px': 'text-3xl', '32px': 'text-3xl', '36px': 'text-4xl',
  '40px': 'text-4xl', '48px': 'text-5xl',
};

const fontWeightMap = {
  '300': 'font-light', '400': 'font-normal', '500': 'font-medium',
  '600': 'font-semibold', '700': 'font-bold', '800': 'font-extrabold',
};

const lineHeightMap = {
  '16px': 'leading-4', '20px': 'leading-5', '24px': 'leading-6',
  '25px': 'leading-6', '28px': 'leading-7', '30px': 'leading-8',
  '32px': 'leading-8', '36px': 'leading-9', '40px': 'leading-10',
  '48px': 'leading-none', '50px': 'leading-none', '60px': 'leading-none',
};

const borderRadiusMap = {
  '0px': 'rounded-none', '2px': 'rounded-sm', '4px': 'rounded',
  '6px': 'rounded-md', '8px': 'rounded-lg', '10px': 'rounded-lg',
  '12px': 'rounded-xl', '16px': 'rounded-2xl', '9999px': 'rounded-full',
};

// RGB color → closest Tailwind class
function rgbToTailwind(rgb, property) {
  const m = rgb.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return null;
  const [, rs, gs, bs] = m;
  const r = parseInt(rs), g = parseInt(gs), b = parseInt(bs);
  
  const prefix = property === 'color' ? 'text' : 
                 property === 'background-color' ? 'bg' : 'border';
  
  // Exact matches for common colors
  if (r === 255 && g === 255 && b === 255) return `${prefix}-white`;
  if (r === 0 && g === 0 && b === 0) return `${prefix}-black`;
  
  // Grays
  if (r === g && g === b) {
    if (r >= 240) return `${prefix}-gray-50`;
    if (r >= 220) return `${prefix}-gray-200`;
    if (r >= 190) return `${prefix}-gray-300`;
    if (r >= 155) return `${prefix}-gray-400`;
    if (r >= 115) return `${prefix}-gray-500`;
    if (r >= 90) return `${prefix}-gray-600`;
    if (r >= 65) return `${prefix}-gray-700`;
    if (r >= 40) return `${prefix}-gray-800`;
    return `${prefix}-gray-900`;
  }
  
  // Close to gray (all channels within 15 of each other)
  if (Math.abs(r - g) < 15 && Math.abs(g - b) < 15 && Math.abs(r - b) < 15) {
    const avg = (r + g + b) / 3;
    if (avg >= 220) return `${prefix}-gray-200`;
    if (avg >= 155) return `${prefix}-gray-400`;
    if (avg >= 90) return `${prefix}-gray-600`;
    return `${prefix}-gray-800`;
  }
  
  // Non-gray colors → keep as inline style (custom brand colors)
  return null;
}

// ─── Parse and convert a single style attribute ───────────────

function convertStyle(styleStr, tag) {
  const classes = [];
  const remaining = [];
  
  const props = {};
  styleStr.split(';').forEach(part => {
    const [key, ...valParts] = part.split(':');
    if (key && valParts.length) {
      props[key.trim()] = valParts.join(':').trim();
    }
  });
  
  // ─ Width ─
  if (props['width']) {
    const w = props['width'];
    if (widthMap[w]) {
      classes.push(widthMap[w]);
    } else if (w.endsWith('px')) {
      const px = parseFloat(w);
      if (px >= 1150 && px <= 1300) {
        classes.push('w-full', 'max-w-screen-xl');
      } else if (['IMG'].includes(tag)) {
        classes.push('w-full', 'max-w-full');
      }
      // Other fixed widths on divs → drop (let content flow)
    }
  }
  
  // ─ Max-width ─
  if (props['max-width']) {
    const mw = props['max-width'];
    if (mw === '100%') classes.push('max-w-full');
    else if (mw.endsWith('px')) {
      const px = parseFloat(mw);
      if (px >= 1150 && px <= 1280) classes.push('max-w-screen-xl', 'mx-auto');
    }
  }
  
  // ─ Height → DROP (let content flow) ─
  // Exception: images keep max-height
  if (props['height'] && tag !== 'IMG') {
    // Intentionally dropped
  }
  
  // ─ Display ─
  if (props['display']) {
    const d = props['display'];
    if (d === 'flex') {
      classes.push('flex');
      if (props['flex-wrap'] === 'wrap') classes.push('flex-wrap');
      if (props['flex-direction'] === 'column') classes.push('flex-col');
    }
    else if (d === 'grid') classes.push('grid');
    else if (d === 'inline-block') classes.push('inline-block');
    else if (d === 'inline') classes.push('inline');
    else if (d === 'block') classes.push('block');
    else if (d === 'none') classes.push('hidden');
  }
  
  // ─ Padding ─
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const key = `padding-${side}`;
    if (props[key]) {
      const tw = fuzzyPadding(props[key]);
      if (tw) {
        const prefix = { top: 'pt', right: 'pr', bottom: 'pb', left: 'pl' }[side];
        classes.push(`${prefix}-${tw}`);
      } else {
        remaining.push(`${key}:${props[key]}`);
      }
    }
  }
  // Shorthand padding
  if (props['padding']) {
    const parts = props['padding'].split(/\s+/);
    if (parts.length === 4) {
      // top right bottom left
      for (const [i, side] of ['pt', 'pr', 'pb', 'pl'].entries()) {
        const tw = paddingMap[parts[i]];
        if (tw) classes.push(`${side}-${tw}`);
        else remaining.push(`padding-${['top','right','bottom','left'][i]}:${parts[i]}`);
      }
    }
  }
  
  // ─ Margin ─
  for (const side of ['top', 'right', 'bottom', 'left']) {
    const key = `margin-${side}`;
    if (props[key]) {
      if (props[key] === 'auto') {
        if (side === 'left' || side === 'right') {
          // Check if both are auto → mx-auto
          if (props['margin-left'] === 'auto' && props['margin-right'] === 'auto') {
            if (side === 'left') classes.push('mx-auto'); // Only add once
          }
        } else {
          const prefix = { top: 'mt', bottom: 'mb' }[side];
          classes.push(`${prefix}-auto`);
        }
      } else if (props[key].startsWith('-')) {
        remaining.push(`${key}:${props[key]}`); // Negative margins → keep
      } else {
        const tw = marginMap[props[key]];
        if (tw) {
          const prefix = { top: 'mt', right: 'mr', bottom: 'mb', left: 'ml' }[side];
          classes.push(`${prefix}-${tw}`);
        } else {
          remaining.push(`${key}:${props[key]}`);
        }
      }
    }
  }
  
  // ─ Text alignment ─
  if (props['text-align'] === 'center') classes.push('text-center');
  else if (props['text-align'] === 'right') classes.push('text-right');
  else if (props['text-align'] === 'left') classes.push('text-left');
  
  // ─ Font ─
  if (props['font-size']) {
    const tw = fontSizeMap[props['font-size']];
    if (tw) classes.push(tw);
    else remaining.push(`font-size:${props['font-size']}`);
  }
  if (props['font-weight']) {
    const tw = fontWeightMap[props['font-weight']];
    if (tw) classes.push(tw);
  }
  if (props['line-height']) {
    const tw = lineHeightMap[props['line-height']];
    if (tw) classes.push(tw);
  }
  if (props['text-transform'] === 'uppercase') classes.push('uppercase');
  if (props['letter-spacing']) {
    const ls = parseFloat(props['letter-spacing']);
    if (ls > 0.5) classes.push('tracking-wider');
  }
  
  // ─ Colors ─
  if (props['color']) {
    const tw = rgbToTailwind(props['color'], 'color');
    if (tw) classes.push(tw);
    else remaining.push(`color:${props['color']}`);
  }
  if (props['background-color']) {
    const tw = rgbToTailwind(props['background-color'], 'background-color');
    if (tw) classes.push(tw);
    else remaining.push(`background-color:${props['background-color']}`);
  }
  
  // ─ Border radius ─
  if (props['border-radius']) {
    const tw = borderRadiusMap[props['border-radius']];
    if (tw) classes.push(tw);
    else remaining.push(`border-radius:${props['border-radius']}`);
  }
  
  // ─ Overflow ─
  if (props['overflow'] === 'hidden') classes.push('overflow-hidden');
  
  // ─ Position ─
  if (props['position'] === 'relative') classes.push('relative');
  if (props['position'] === 'absolute') classes.push('absolute');
  
  // ─ Z-index ─
  if (props['z-index']) {
    const z = parseInt(props['z-index']);
    if (z === 1) classes.push('z-10');
    else if (z === 10) classes.push('z-10');
    else if (z === 20) classes.push('z-20');
    else if (z === 50) classes.push('z-50');
  }
  
  // ─ Vertical align ─
  if (props['vertical-align'] === 'middle') classes.push('align-middle');
  if (props['vertical-align'] === 'top') classes.push('align-top');
  
  // ─ List style ─
  if (props['list-style-type'] === 'decimal') classes.push('list-decimal');
  if (props['list-style-type'] === 'disc') classes.push('list-disc');
  if (props['list-style-type'] === 'none') classes.push('list-none');

  // ─ Borders ─
  const borderWidths = ['border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width'];
  const borderStyles = ['border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style'];
  const borderColors = ['border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color'];
  const hasBorderWidth = borderWidths.some(k => props[k] && props[k] !== '0px');
  const hasBorderStyle = borderStyles.some(k => props[k] && props[k] !== 'none');
  if (hasBorderWidth || hasBorderStyle) {
    classes.push('border', 'border-solid');
    // Check if border color is a single value (all sides same)
    const uniqueColors = [...new Set(borderColors.map(k => props[k]).filter(Boolean))];
    if (uniqueColors.length === 1) {
      // Will be handled by theme generator if custom, or skip
    }
    // Width: if right has 1px specifically  
    if (props['border-right-width'] === '1px') classes.push('border-r');
  }
  
  // ─ Image-specific ─
  if (tag === 'IMG') {
    classes.push('max-w-full', 'h-auto');
  }
  
  // ─ Min-height ─
  if (props['min-height'] === '1px') {
    // CMS artifact, ignore
  }
  
  // ─ Skip noise properties ─
  const skip = new Set(['font-family', 'cursor', 'overflow-x', 'overflow-y',
    'overflow-clip', 'height', 'min-height', 'width', 'max-width',
    'display', 'flex-wrap', 'flex-direction', 'text-align', 'font-size',
    'font-weight', 'line-height', 'text-transform', 'letter-spacing',
    'color', 'background-color', 'border-radius', 'overflow', 'position',
    'z-index', 'vertical-align', 'padding', 'padding-top', 'padding-right',
    'padding-bottom', 'padding-left', 'margin-top', 'margin-right',
    'margin-bottom', 'margin-left', 'right', 'bottom', 'left', 'top',
    'list-style-type',
    'border-top-width', 'border-right-width', 'border-bottom-width', 'border-left-width',
    'border-top-style', 'border-right-style', 'border-bottom-style', 'border-left-style',
    'border-top-color', 'border-right-color', 'border-bottom-color', 'border-left-color']);
  
  // Collect unhandled props
  for (const [key, val] of Object.entries(props)) {
    if (!skip.has(key) && !remaining.some(r => r.startsWith(key + ':'))) {
      remaining.push(`${key}:${val}`);
    }
  }
  
  // Deduplicate classes
  const uniqueClasses = [...new Set(classes)];
  
  return { classes: uniqueClasses, remaining };
}

// ─── Process HTML ─────────────────────────────────────────────

let html = fs.readFileSync(inputFile, 'utf8');

// Track stats
let converted = 0;
let kept = 0;
let total = 0;

// ─── Theme generation: collect custom values for utility classes ───
const themeColors = new Map();  // 'rgb(26, 31, 125)' → { count, props: Set }
const themeValues = new Map();  // 'margin-top:-82px' → { count }

function trackCustomValue(prop, value) {
  // Track colors
  if ((prop === 'color' || prop === 'background-color' || prop.includes('border') && prop.includes('color'))) {
    if (value.match(/rgba?\(/)) {
      if (!themeColors.has(value)) themeColors.set(value, { count: 0, props: new Set() });
      const entry = themeColors.get(value);
      entry.count++;
      entry.props.add(prop);
    }
    return;
  }
  // Track other non-convertible values
  const key = `${prop}:${value}`;
  if (!themeValues.has(key)) themeValues.set(key, { count: 0 });
  themeValues.get(key).count++;
}

// Replace each style="" with class="" + remaining style=""
html = html.replace(/<(\w+)([^>]*?)style="([^"]+)"([^>]*?)>/g, (match, tag, before, style, after) => {
  total++;
  const { classes, remaining } = convertStyle(style, tag.toUpperCase());
  
  // Merge any existing class from before or after into our new classes
  let mergedBefore = before;
  let mergedAfter = after;
  const allClasses = [...classes];
  
  // Extract existing class from before
  const classInBefore = before.match(/class="([^"]*)"/);
  if (classInBefore) {
    allClasses.unshift(...classInBefore[1].split(/\s+/).filter(Boolean));
    mergedBefore = before.replace(/\s*class="[^"]*"/, '');
  }
  
  // Extract existing class from after
  const classInAfter = after.match(/class="([^"]*)"/);
  if (classInAfter) {
    allClasses.unshift(...classInAfter[1].split(/\s+/).filter(Boolean));
    mergedAfter = after.replace(/\s*class="[^"]*"/, '');
  }
  
  // Deduplicate classes
  const uniqueClasses = [...new Set(allClasses)];
  
  let result = `<${tag}${mergedBefore}`;
  if (uniqueClasses.length > 0) {
    result += ` class="${uniqueClasses.join(' ')}"`;
    converted++;
  }
  if (remaining.length > 0) {
    result += ` style="${remaining.join(';')}"`;
    kept++;
  }
  result += `${mergedAfter}>`;
  return result;
});

// ─── Post-processing: collapse wrapper divs ───────────────────

// Remove empty class attributes
html = html.replace(/\s+class=""/g, '');

// Remove br tags with classes (CMS noise)
html = html.replace(/<br[^>]*class="[^"]*"[^>]*\/?>/g, '<br/>');

// ─── Final sanitization: merge duplicate class attributes ─────
// Some upstream (dom-surgery) can produce <div class="a" class="b"> — invalid HTML
html = html.replace(/<(\w+)(\s[^>]*)>/g, (match, tag, attrs) => {
  const classRegex = /\s+class="([^"]*)"/g;
  const allClasses = [];
  let m;
  let count = 0;
  while ((m = classRegex.exec(attrs)) !== null) {
    count++;
    allClasses.push(...m[1].split(/\s+/).filter(Boolean));
  }
  if (count <= 1) return match; // No duplicate, leave as-is
  // Remove all class attrs and add one merged
  const cleanAttrs = attrs.replace(/\s+class="[^"]*"/g, '');
  const unique = [...new Set(allClasses)];
  return `<${tag}${cleanAttrs} class="${unique.join(' ')}">`;
});

// ─── Write output ─────────────────────────────────────────────

const dir = path.dirname(outputFile);
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(outputFile, html);

// ─── Theme extraction: scan remaining inline styles ───────────
const remainingStyles = [];
const styleRegex2 = /style="([^"]+)"/g;
let m2;
while ((m2 = styleRegex2.exec(html)) !== null) {
  const pairs = m2[1].split(';').filter(Boolean);
  for (const pair of pairs) {
    const colonIdx = pair.indexOf(':');
    if (colonIdx === -1) continue;
    const prop = pair.substring(0, colonIdx).trim();
    const val = pair.substring(colonIdx + 1).trim();
    trackCustomValue(prop, val);
  }
}

// Generate theme.css if we have custom values
const themeArg = process.argv.indexOf('--theme');
const themeFile = themeArg !== -1 && process.argv[themeArg + 1] ? process.argv[themeArg + 1] : null;

if (themeColors.size > 0 || themeValues.size > 0) {
  const themeLines = [
    '/* Auto-generated site theme — extracted from computed styles */',
    '/* Edit these to retheme the entire site */',
    '',
  ];

  // Name colors: brand-1, brand-2, etc.
  const colorNames = new Map();
  let colorIdx = 1;
  for (const [rgb, info] of themeColors) {
    const name = `brand-${colorIdx}`;
    colorNames.set(rgb, name);
    themeLines.push(`/* ${name}: ${rgb} (used ${info.count}x) */`);
    
    if (info.props.has('color')) {
      themeLines.push(`.text-${name} { color: ${rgb}; }`);
    }
    if (info.props.has('background-color')) {
      themeLines.push(`.bg-${name} { background-color: ${rgb}; }`);
    }
    for (const prop of info.props) {
      if (prop.includes('border') && prop.includes('color')) {
        themeLines.push(`.border-${name} { border-color: ${rgb}; }`);
        break;  // One border class covers all sides
      }
    }
    themeLines.push('');
    colorIdx++;
  }

  // Custom value utilities
  let valIdx = 1;
  const valueNames = new Map();
  for (const [key, info] of themeValues) {
    const [prop, val] = key.split(':');
    let utilName;
    
    if (prop === 'margin-top' && val.startsWith('-')) {
      utilName = `-mt-custom-${valIdx}`;
      themeLines.push(`.${utilName} { margin-top: ${val}; } /* ${info.count}x */`);
    } else if (prop.startsWith('padding')) {
      const side = prop.replace('padding-', '');
      const prefix = { top: 'pt', right: 'pr', bottom: 'pb', left: 'pl' }[side] || 'p';
      utilName = `${prefix}-custom-${valIdx}`;
      themeLines.push(`.${utilName} { ${prop}: ${val}; } /* ${info.count}x */`);
    } else if (prop.startsWith('margin')) {
      const side = prop.replace('margin-', '');
      const prefix = { top: 'mt', right: 'mr', bottom: 'mb', left: 'ml' }[side] || 'm';
      utilName = `${prefix}-custom-${valIdx}`;
      themeLines.push(`.${utilName} { ${prop}: ${val}; } /* ${info.count}x */`);
    } else {
      utilName = `custom-${valIdx}`;
      themeLines.push(`.${utilName} { ${prop}: ${val}; } /* ${info.count}x */`);
    }
    valueNames.set(key, utilName);
    valIdx++;
  }

  const themeCSS = themeLines.join('\n') + '\n';
  
  if (themeFile) {
    const dir = path.dirname(themeFile);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(themeFile, themeCSS);
    console.log(`  Theme: ${themeFile} (${themeColors.size} colors, ${themeValues.size} custom values)`);
  }

  // Now replace inline styles with theme classes in the HTML
  for (const [rgb, name] of colorNames) {
    // Replace color inline styles
    html = html.replace(new RegExp(`style="color:${escapeRegex(rgb)}"`, 'g'), `class="text-${name}"`);
    html = html.replace(new RegExp(`style="background-color:${escapeRegex(rgb)}"`, 'g'), `class="bg-${name}"`);
    
    // Handle mixed styles with colors — replace color part, keep rest
    // IMPORTANT: Replace background-color FIRST, then color with boundary check
    // to avoid "color:" regex matching inside "background-color:"
    html = html.replace(new RegExp(`background-color:${escapeRegex(rgb)};?`, 'g'), (match, offset, str) => {
      const before = str.substring(Math.max(0, offset - 100), offset);
      if (before.includes('style="')) {
        return `__THEME_CLASS__bg-${name}__`;
      }
      return match;
    });
    html = html.replace(new RegExp(`(?<![a-z-])color:${escapeRegex(rgb)};?`, 'g'), (match, offset, str) => {
      // Check if this is inside a style attribute
      const before = str.substring(Math.max(0, offset - 100), offset);
      if (before.includes('style="')) {
        return `__THEME_CLASS__text-${name}__`;
      }
      return match;
    });
  }

  for (const [key, utilName] of valueNames) {
    const [prop, val] = key.split(':');
    html = html.replace(new RegExp(`style="${escapeRegex(prop)}:${escapeRegex(val)}"`, 'g'), `class="${utilName}"`);
    // Mixed styles — use boundary check to avoid matching inside longer property names
    html = html.replace(new RegExp(`(?<![a-z-])${escapeRegex(prop)}:${escapeRegex(val)};?`, 'g'), (match, offset, str) => {
      const before = str.substring(Math.max(0, offset - 100), offset);
      if (before.includes('style="')) {
        return `__THEME_CLASS__${utilName}__`;
      }
      return match;
    });
  }

  // Convert __THEME_CLASS__ markers into actual class attributes
  // Handle: style="__THEME_CLASS__text-brand-1__" → class="text-brand-1"
  // Handle: style="__THEME_CLASS__text-brand-1____THEME_CLASS__bg-brand-2__" → two classes
  // Handle: style="remaining-css;__THEME_CLASS__text-brand-1__" → style="remaining-css" class="text-brand-1"
  html = html.replace(/<(\w+)([^>]*?)style="([^"]*)"([^>]*?)>/g, (match, tag, before, styleVal, after) => {
    const themeClasses = [];
    const regex = /__THEME_CLASS__([^_]+)__/g;
    let m;
    while ((m = regex.exec(styleVal)) !== null) {
      themeClasses.push(m[1]);
    }
    if (themeClasses.length === 0) return match;

    let cleanStyle = styleVal.replace(/__THEME_CLASS__[^_]+__/g, '').replace(/;+/g, ';').replace(/^;|;$/g, '').trim();
    
    // Merge existing class attrs from before and after with theme classes
    let mergedBefore = before;
    let mergedAfter = after;
    const allClasses = [...themeClasses];
    
    const classInBefore = before.match(/class="([^"]*)"/);
    if (classInBefore) {
      allClasses.unshift(...classInBefore[1].split(/\s+/).filter(Boolean));
      mergedBefore = before.replace(/\s*class="[^"]*"/, '');
    }
    const classInAfter = after.match(/class="([^"]*)"/);
    if (classInAfter) {
      allClasses.unshift(...classInAfter[1].split(/\s+/).filter(Boolean));
      mergedAfter = after.replace(/\s*class="[^"]*"/, '');
    }
    
    const uniqueClasses = [...new Set(allClasses)];
    
    let result = `<${tag}${mergedBefore}`;
    if (cleanStyle) result += ` style="${cleanStyle}"`;
    if (uniqueClasses.length > 0) result += ` class="${uniqueClasses.join(' ')}"`;
    result += `${mergedAfter}>`;
    return result;
  });

  // Clean up broken/empty/artifact style attributes
  // After theme replacement, some styles end up as fragments like "background-" or just ";"
  html = html.replace(/\s*style="[^"]*"/g, (match) => {
    // Strip the style value and check if anything meaningful remains
    const val = match.match(/style="([^"]*)"/)?.[1] || '';
    const cleaned = val.replace(/[;\s-]/g, '');
    // If only property names remain (no colons = no values), remove the whole attribute
    if (!cleaned || !val.includes(':')) return '';
    return match;
  });

  // Final sanitization: merge any duplicate class attributes from theme replacement
  html = html.replace(/<(\w+)(\s[^>]*)>/g, (match, tag, attrs) => {
    const classRegex = /\s+class="([^"]*)"/g;
    const allClasses = [];
    let m;
    let count = 0;
    while ((m = classRegex.exec(attrs)) !== null) {
      count++;
      allClasses.push(...m[1].split(/\s+/).filter(Boolean));
    }
    if (count <= 1) return match;
    const cleanAttrs = attrs.replace(/\s+class="[^"]*"/g, '');
    const unique = [...new Set(allClasses)];
    return `<${tag}${cleanAttrs} class="${unique.join(' ')}">`;
  });

  // Re-count remaining inline styles after theme replacement
  const finalRemaining = (html.match(/style="/g) || []).length;
  fs.writeFileSync(outputFile, html);
  
  console.log(`  Theme applied: ${kept - finalRemaining} more styles converted via theme classes`);
  kept = finalRemaining;
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const remaining = total - converted;
console.log(`style-to-tailwind.js`);
console.log(`  Input: ${inputFile}`);
console.log(`  Output: ${outputFile}`);
console.log(`  Total style attributes: ${total}`);
console.log(`  Fully converted: ${converted - kept}`);
console.log(`  Partially converted (classes + remaining inline): ${kept}`);
console.log(`  Remaining for agent: ${kept} elements with inline styles`);
