#!/usr/bin/env node
/**
 * generate-spec.js — Generate a deterministic builder spec from extracted data
 * 
 * Combines sections.json + styles.json into a single spec document that
 * tells a builder agent EXACTLY what to create. No ambiguity, no invention.
 * 
 * Usage: node generate-spec.js <sections.json> <styles.json> <output.md>
 * 
 * The output is a markdown document that can be fed directly as a builder prompt.
 */

const fs = require('fs');

const sectionsPath = process.argv[2];
const stylesPath = process.argv[3];
const outputPath = process.argv[4];
const imagesDir = process.argv[5] || null; // Optional: path to downloaded images directory

if (!sectionsPath || !stylesPath || !outputPath) {
  console.error('Usage: node generate-spec.js <sections.json> <styles.json> <output.md> [images-dir]');
  process.exit(1);
}

const sections = JSON.parse(fs.readFileSync(sectionsPath, 'utf8'));
const styles = JSON.parse(fs.readFileSync(stylesPath, 'utf8'));

// Build image manifest from actual downloaded files
let imageManifest = [];
if (imagesDir && fs.existsSync(imagesDir)) {
  imageManifest = fs.readdirSync(imagesDir)
    .filter(f => /\.(jpg|jpeg|png|gif|webp|svg)$/i.test(f))
    .filter(f => {
      const stat = fs.statSync(require('path').join(imagesDir, f));
      return stat.size > 100; // Skip zero/tiny files
    })
    .sort();
}

let md = '';

function line(text = '') { md += text + '\n'; }
function heading(level, text) { line('#'.repeat(level) + ' ' + text); line(); }

// ---- UNIVERSAL BUILDER RULES ----
// Every page is the same thing: sections with text and images.
// All failures trace to 3 root causes. These 3 rules prevent all of them.
const UNIVERSAL_RULES = `
## Three Rules (non-negotiable)

**Rule 1: ZERO INVENTION**
Every image filename MUST come from the Available Images list below. If a filename
isn't in that list, it doesn't exist. Never guess, never construct filenames.
Use images in the EXACT order they appear in the section spec.

**Rule 2: ZERO SUMMARIZATION**
Every text block in the spec must appear in the output VERBATIM — complete, unmodified.
Do not shorten paragraphs, skip bullet points, remove buttons/labels, or simplify
any element. If the spec lists 27 cards with 5 elements each, the output has 27 cards
with 5 elements each. If text is in a non-English script, copy it exactly.

**Rule 3: ZERO ADDITION**
Do not add text, images, sections, or UI elements that are not in the spec.
No placeholder text, no "Lorem ipsum", no invented descriptions.
If it's not in the spec, it doesn't go in the output.
`;

// ---- HEADER ----
heading(1, 'Builder Spec — Deterministic Clone');
line(`> Generated from ${sections.pageTitle || 'Unknown Page'}`);
line(`> Page height: ${sections.pageHeight}px | Sections: ${sections.sections.length}`);
line();

// Inject universal rules — same 3 rules for every page type
line(UNIVERSAL_RULES);
line();

// ---- GLOBAL STYLES ----
heading(2, 'Global Styles');
if (styles.typography) {
  line(`- **Body font:** \`${styles.typography.bodyFont}\``);
  line(`- **Body size:** \`${styles.typography.bodyFontSize}\``);
  line(`- **Body color:** \`${styles.typography.bodyColor}\``);
}
if (styles.topbar) {
  line(`- **Topbar bg:** \`${styles.topbar.backgroundColor}\`, height: \`${styles.topbar.height}\`, color: \`${styles.topbar.color}\``);
}
if (styles.siteHeader) {
  line(`- **Header bg:** \`${styles.siteHeader.backgroundColor}\`, height: \`${styles.siteHeader.height}\``);
}
if (styles.navLinks?.items?.[0]) {
  const n = styles.navLinks.items[0];
  line(`- **Nav font:** \`${n.fontFamily}\`, size: \`${n.fontSize}\`, weight: \`${n.fontWeight}\`, transform: \`${n.textTransform}\`, color: \`${n.color}\``);
}
if (styles.logos?.[0]) {
  const l = styles.logos[0];
  line(`- **Logo:** width \`${l.width}\`, height \`${l.height}\`, src: \`${l.src}\``);
}
if (styles.sticky?.stickyHeader) {
  const s = styles.sticky.stickyHeader;
  line(`- **Sticky header:** height \`${s.height}\`, shadow \`${s.boxShadow}\``);
}
if (styles.hero) {
  line(`- **Hero height:** \`${styles.hero.height}\``);
}
line();

// ---- LAYOUT PATTERN DETECTION ----

/**
 * Detect layout patterns from image positions and dimensions.
 * Returns an array of pattern annotations for a column's images.
 */
function detectLayoutPatterns(images, textBlocks, sectionHeight) {
  const patterns = [];
  if (images.length < 2) return patterns;

  // --- CAROUSEL/SLIDER DETECTION ---
  // Signal: multiple large images with same dimensions, most at x=-100000 (off-screen)
  const offScreenImages = images.filter(img => img.x <= -10000);
  const onScreenLargeImages = images.filter(img => img.x >= 0 && img.width > 400);
  
  if (offScreenImages.length >= 2 && onScreenLargeImages.length >= 1) {
    // Group by similar dimensions (within 10%)
    const slideImages = images.filter(img => {
      const ref = onScreenLargeImages[0];
      return Math.abs(img.width - ref.width) / ref.width < 0.15 &&
             Math.abs(img.height - ref.height) / ref.height < 0.15;
    });
    
    if (slideImages.length >= 2) {
      // Find nav arrows (small SVGs ~20-40px)
      const arrows = images.filter(img => img.width <= 40 && img.height <= 40 && 
        (img.src.endsWith('.svg') || img.src.includes('arrow')));
      
      // Find thumbnails (smaller versions of slides, evenly spaced)
      const thumbnails = images.filter(img => {
        return img.width < slideImages[0].width * 0.3 && 
               img.width > 40 && 
               !slideImages.includes(img) && 
               !arrows.includes(img);
      });

      patterns.push({
        type: 'carousel',
        slides: slideImages.map(img => img.src),
        slideSize: `${slideImages[0].width}×${slideImages[0].height}`,
        arrows: arrows.map(img => img.src),
        thumbnails: thumbnails.map(img => img.src),
        thumbnailSize: thumbnails.length > 0 ? `${thumbnails[0].width}×${thumbnails[0].height}` : null
      });
    }
  }

  // --- CARD GRID DETECTION ---
  // Signal: 3+ images with similar dimensions, evenly spaced horizontally
  if (patterns.length === 0 && images.length >= 3) {
    // Group by similar dimensions
    const dimGroups = {};
    images.forEach(img => {
      if (img.x < 0 || img.width < 50) return; // skip off-screen and tiny
      const key = `${Math.round(img.width / 20) * 20}x${Math.round(img.height / 20) * 20}`;
      if (!dimGroups[key]) dimGroups[key] = [];
      dimGroups[key].push(img);
    });

    Object.values(dimGroups).forEach(group => {
      if (group.length >= 3) {
        // Check if evenly spaced
        const sorted = [...group].sort((a, b) => a.x - b.x);
        const gaps = [];
        for (let i = 1; i < sorted.length; i++) {
          gaps.push(sorted[i].x - sorted[i-1].x);
        }
        const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
        const evenlySpaced = gaps.every(g => Math.abs(g - avgGap) / avgGap < 0.25);

        if (evenlySpaced || gaps.length <= 1) {
          patterns.push({
            type: 'card-grid',
            columns: group.length,
            images: group.map(img => img.src),
            cardSize: `${group[0].width}×${group[0].height}`,
            spacing: Math.round(avgGap) + 'px'
          });
        }
      }
    });
  }

  // --- IMAGE GALLERY DETECTION ---
  // Signal: many (6+) similarly-sized images in a grid pattern
  if (patterns.length === 0 && images.length >= 6) {
    const visibleImages = images.filter(img => img.x >= 0 && img.width > 50);
    if (visibleImages.length >= 6) {
      // Check if arranged in rows (similar y values)
      const yGroups = {};
      visibleImages.forEach(img => {
        const yKey = Math.round(img.y / 20) * 20;
        if (!yGroups[yKey]) yGroups[yKey] = [];
        yGroups[yKey].push(img);
      });
      const rows = Object.values(yGroups);
      if (rows.length >= 2 && rows[0].length >= 2) {
        patterns.push({
          type: 'image-gallery',
          rows: rows.length,
          columnsPerRow: rows[0].length,
          totalImages: visibleImages.length,
          imageSize: `${visibleImages[0].width}×${visibleImages[0].height}`
        });
      }
    }
  }

  // --- TEXT OVERLAY ON IMAGE ---
  // Signal: text block positioned within the bounds of a large image
  if (textBlocks && textBlocks.length > 0 && images.length > 0) {
    const largeImages = images.filter(img => img.width > 300 && img.height > 200 && img.x >= 0);
    if (largeImages.length > 0) {
      const bgImage = largeImages[0];
      // If section has a large background-sized image and text, it's an overlay
      if (bgImage.width > 800 && sectionHeight > 200) {
        patterns.push({
          type: 'text-overlay',
          backgroundImage: bgImage.src,
          backgroundSize: `${bgImage.width}×${bgImage.height}`,
          hint: 'Text content is overlaid on this background image. Use absolute/relative positioning or a background-image with text on top.'
        });
      }
    }
  }

  return patterns;
}

// ---- SECTIONS ----
heading(2, 'Sections (top to bottom)');

sections.sections.forEach((sec, i) => {
  heading(3, `Section ${i}: ${sec.tag} — ${sec.rect.height}px`);
  
  line(`- **Background:** \`${sec.style.backgroundColor}\``);
  line(`- **Height:** ${sec.rect.height}px`);
  line(`- **Padding:** \`${sec.style.padding}\``);
  line(`- **Columns:** ${sec.columns.length} (${sec.columns.map(c => c.widthPercent + '%').join(' / ')})`);
  line();

  // Background images
  if (sec.backgroundImages.length > 0) {
    line('**Background images:**');
    sec.backgroundImages.forEach(bg => {
      line(`- \`${bg.backgroundImage.substring(0, 100)}\` (${bg.width}×${bg.height}, position: ${bg.backgroundPosition})`);
    });
    line();
  }

  // Detect layout patterns across all images in this section
  const allImages = sec.columns.flatMap(col => col.images);
  const allText = sec.columns.flatMap(col => col.textBlocks);
  const patterns = detectLayoutPatterns(allImages, allText, sec.rect.height);
  
  if (patterns.length > 0) {
    line('**⚡ Layout Pattern Detected:**');
    patterns.forEach(p => {
      switch (p.type) {
        case 'carousel':
          line(`- **TYPE: IMAGE CAROUSEL/SLIDER**`);
          line(`  - Slides: ${p.slides.length} images (${p.slideSize}), only 1 visible at a time`);
          line(`  - Slide images: ${p.slides.map(s => '`' + s + '`').join(', ')}`);
          if (p.arrows.length) line(`  - Nav arrows: ${p.arrows.map(s => '`' + s + '`').join(', ')} (prev/next buttons, positioned left/right)`);
          if (p.thumbnails.length) {
            line(`  - Thumbnails: ${p.thumbnails.length} (${p.thumbnailSize}), shown as a horizontal row below the main slide`);
            line(`  - Thumbnail images: ${p.thumbnails.map(s => '`' + s + '`').join(', ')}`);
          }
          line(`  - **BUILD AS:** A CSS/JS carousel. Show first slide, hide others. Auto-rotate optional. Thumbnails clickable.`);
          break;
        case 'card-grid':
          line(`- **TYPE: CARD GRID** — ${p.columns} equal-width cards in a row`);
          line(`  - Card images: ${p.images.map(s => '`' + s + '`').join(', ')}`);
          line(`  - Card size: ${p.cardSize}, spacing: ${p.spacing}`);
          line(`  - **BUILD AS:** flex/grid row with equal-width cards. Each card has image + associated text below.`);
          break;
        case 'image-gallery':
          line(`- **TYPE: IMAGE GALLERY** — ${p.rows} rows × ${p.columnsPerRow} columns (${p.totalImages} images)`);
          line(`  - Image size: ${p.imageSize}`);
          line(`  - **BUILD AS:** CSS grid with gap. Images should be uniform size. Lightbox/modal on click optional.`);
          break;
        case 'text-overlay':
          line(`- **TYPE: TEXT OVERLAY ON IMAGE**`);
          line(`  - Background: \`${p.backgroundImage}\` (${p.backgroundSize})`);
          line(`  - ${p.hint}`);
          break;
      }
    });
    line();
  }

  // Per-column content
  sec.columns.forEach((col, ci) => {
    if (sec.columns.length > 1) {
      line(`**Column ${ci + 1} (${col.widthPercent}%):**`);
    }

    // Images
    if (col.images.length > 0) {
      line('Images:');
      col.images.forEach(img => {
        line(`- \`${img.src}\` — ${img.width}×${img.height}px at (${img.x}, ${img.y})${img.borderRadius !== '0px' ? `, radius: ${img.borderRadius}` : ''}`);
      });
      line();
    }

    // Text blocks
    if (col.textBlocks.length > 0) {
      line('Text:');
      col.textBlocks.forEach(tb => {
        const styleNote = [];
        if (tb.style.fontSize !== '15px') styleNote.push(`size:${tb.style.fontSize}`);
        if (tb.style.fontWeight !== '400') styleNote.push(`weight:${tb.style.fontWeight}`);
        if (tb.style.textTransform !== 'none') styleNote.push(`transform:${tb.style.textTransform}`);
        if (tb.style.fontFamily !== 'Rubik') styleNote.push(`font:${tb.style.fontFamily}`);
        
        const styleStr = styleNote.length > 0 ? ` [${styleNote.join(', ')}]` : '';
        const href = tb.href ? ` → ${tb.href}` : '';
        // Include FULL text — truncation causes builders to summarize/invent content
        const text = tb.text;
        
        line(`- \`<${tb.tag}>\` "${text}"${styleStr}${href}`);
      });
      line();
    }
  });
});

// ---- FOOTER STYLES ----
if (styles.footerSections) {
  heading(2, 'Footer Styles');
  styles.footerSections.forEach((fs, i) => {
    line(`- **Footer section ${i}:** bg \`${fs.bg}\`, color \`${fs.color}\``);
  });
  if (styles.footerWidgetTitle) {
    line(`- **Widget titles:** font \`${styles.footerWidgetTitle.fontFamily?.split(',')[0]}\`, size \`${styles.footerWidgetTitle.fontSize}\`, weight \`${styles.footerWidgetTitle.fontWeight}\`, color \`${styles.footerWidgetTitle.color}\``);
  }
  if (styles.footerLogo) {
    line(`- **Footer logo:** width \`${styles.footerLogo.width}\`, filter \`${styles.footerLogo.filter}\``);
  }
  if (styles.socialIcons?.[0]) {
    const si = styles.socialIcons[0];
    line(`- **Social icons:** ${si.width}×${si.height}, border \`${si.border}\`, color \`${si.color}\``);
  }
  line();
}

// ---- IMAGE MANIFEST ----
if (imageManifest.length > 0) {
  heading(2, 'Available Images (ONLY use these filenames)');
  line('**⚠️ CRITICAL: Use ONLY filenames from this list. Do NOT invent image names.**');
  line('**If an image in a section matches one of these, use the exact filename.**');
  line();
  imageManifest.forEach(f => line(`- \`images/${f}\``));
  line();
  line(`Total: ${imageManifest.length} images available`);
  line();
}

// ---- CONSTRAINTS ----
heading(2, 'Builder Constraints');
line('1. Every background color MUST match the spec exactly');
line('2. Column layouts must match the percentage splits');
line('3. Image dimensions should be approximate (within 10%)');
line('4. Section heights should be approximate (within 15%)');
line('5. Font families, sizes, and weights must match exactly');
line('6. Use Tailwind CSS + inline styles for exact values');
line();
line('**The Three Rules above override everything else. When in doubt: don\'t invent, don\'t summarize, don\'t add.**');
line();

fs.writeFileSync(outputPath, md);
console.log(`Spec generated → ${outputPath}`);
console.log(`${md.split('\n').length} lines, ${md.length} chars`);
