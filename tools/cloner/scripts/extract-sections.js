#!/usr/bin/env node
/**
 * extract-sections.js — VIPS-lite section extraction
 * 
 * Uses visual page segmentation (inspired by Microsoft Research VIPS algorithm)
 * combined with CSS computed style layout detection.
 * 
 * Section detection: top-down visual separator analysis
 *   - Background color changes between siblings
 *   - Large vertical gaps (> 30px)
 *   - Horizontal rules / border-bottom
 *   - Full-width elements with distinct visual identity
 * 
 * Column detection: CSS layout engine (not bounding rect heuristics)
 *   - display: flex + flex-direction: row → children are columns
 *   - display: grid → grid-template-columns for exact layout
 *   - float: left/right → old-school columns
 * 
 * Framework-agnostic. No selectors for WordPress, React, or any CMS.
 * Works on anything a browser can render.
 * 
 * Usage: node extract-sections.js <url-or-file> <output-json>
 */

const { chromium } = require('playwright');
const fs = require('fs');

const url = process.argv[2];
const outputPath = process.argv[3];

if (!url || !outputPath) {
  console.error('Usage: node extract-sections.js <url-or-file> <output-json>');
  process.exit(1);
}

(async () => {
  const browser = await chromium.launch({ headless: true, args: ['--no-sandbox'] });
  const page = await browser.newPage();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(url, { waitUntil: 'networkidle', timeout: 60000 });
  await page.waitForTimeout(3000);

  const extraction = await page.evaluate(() => {
    
    // =========================================================
    // HELPERS
    // =========================================================
    
    function getEffectiveBg(el) {
      // Check inner wrappers that cover most of the element
      for (const child of el.querySelectorAll(':scope > div, :scope > [class*=wrapper], :scope > [class*=container]')) {
        const bg = getComputedStyle(child).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') {
          const r = child.getBoundingClientRect();
          const p = el.getBoundingClientRect();
          if (r.width > p.width * 0.8 && r.height > p.height * 0.3) return bg;
        }
      }
      let current = el;
      while (current && current !== document.documentElement) {
        const bg = getComputedStyle(current).backgroundColor;
        if (bg && bg !== 'rgba(0, 0, 0, 0)' && bg !== 'transparent') return bg;
        current = current.parentElement;
      }
      return 'rgb(255, 255, 255)';
    }

    function extractTextBlocks(el) {
      const blocks = [];
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_ELEMENT);
      const seen = new Set();
      
      while (walker.nextNode()) {
        const node = walker.currentNode;
        const tag = node.tagName;
        
        if (!['H1','H2','H3','H4','H5','H6','P','SPAN','A','LI','LABEL','STRONG','EM','BLOCKQUOTE','DIV'].includes(tag)) continue;
        
        // DIVs: only capture if they have meaningful direct text content
        if (tag === 'DIV') {
          const directText = Array.from(node.childNodes)
            .filter(n => n.nodeType === Node.TEXT_NODE)
            .map(n => n.textContent.trim())
            .join('');
          if (directText.length < 10) continue;
        }
        
        const text = node.textContent.trim();
        if (text.length < 2 || seen.has(text)) continue;
        if (node.parentElement && seen.has(node.parentElement.textContent?.trim())) continue;
        
        const cs = getComputedStyle(node);
        const rect = node.getBoundingClientRect();
        if (rect.height === 0 || rect.width === 0) continue;
        
        seen.add(text);
        blocks.push({
          tag,
          text: text.substring(0, 500),
          href: tag === 'A' ? node.getAttribute('href') : undefined,
          style: {
            fontSize: cs.fontSize,
            fontWeight: cs.fontWeight,
            fontFamily: cs.fontFamily.split(',')[0].trim().replace(/"/g, ''),
            color: cs.color,
            textTransform: cs.textTransform,
            textAlign: cs.textAlign,
            lineHeight: cs.lineHeight,
          },
          rect: {
            x: Math.round(rect.x),
            y: Math.round(rect.y),
            w: Math.round(rect.width),
            h: Math.round(rect.height),
          }
        });
      }
      return blocks;
    }

    function extractImages(el) {
      const images = [];
      el.querySelectorAll('img').forEach(img => {
        const rect = img.getBoundingClientRect();
        if (rect.width < 20 || rect.height < 20) return;
        
        let src = img.getAttribute('src') || img.src || '';
        if (src.startsWith('data:')) {
          src = img.getAttribute('data-src') || img.getAttribute('data-lazy-src') || 
                img.getAttribute('srcset')?.split(' ')[0] || '[inline-data]';
        }
        
        images.push({
          src: src.replace(/.*\//, ''),
          fullSrc: src,
          alt: img.alt || '',
          width: Math.round(rect.width),
          height: Math.round(rect.height),
          x: Math.round(rect.x),
          y: Math.round(rect.y - el.getBoundingClientRect().y),
          objectFit: getComputedStyle(img).objectFit,
          borderRadius: getComputedStyle(img).borderRadius,
        });
      });
      return images;
    }

    function extractBgImages(el) {
      const bgs = [];
      el.querySelectorAll('*').forEach(child => {
        const cs = getComputedStyle(child);
        if (cs.backgroundImage && cs.backgroundImage !== 'none') {
          const rect = child.getBoundingClientRect();
          if (rect.height > 20) {
            bgs.push({
              backgroundImage: cs.backgroundImage.substring(0, 300),
              backgroundSize: cs.backgroundSize,
              backgroundPosition: cs.backgroundPosition,
              width: Math.round(rect.width),
              height: Math.round(rect.height),
            });
          }
        }
      });
      return bgs;
    }

    // =========================================================
    // VIPS-LITE: Visual separator detection
    // =========================================================
    
    /**
     * Parse an rgb/rgba string into {r,g,b}
     */
    function parseBg(bg) {
      const m = bg.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
      if (!m) return null;
      return { r: +m[1], g: +m[2], b: +m[3] };
    }
    
    /**
     * Check if two background colors are visually different
     */
    function bgDiffers(a, b) {
      const pa = parseBg(a), pb = parseBg(b);
      if (!pa || !pb) return a !== b;
      return Math.abs(pa.r - pb.r) + Math.abs(pa.g - pb.g) + Math.abs(pa.b - pb.b) > 30;
    }

    // Semantic landmarks — always treated as section boundaries
    const LANDMARKS = new Set(['HEADER', 'FOOTER', 'NAV', 'MAIN', 'ASIDE', 'ARTICLE', 'SECTION']);
    const ARIA_ROLES = new Set(['banner', 'main', 'contentinfo', 'navigation', 'complementary']);
    
    /**
     * Check if a container is essentially a wrapper around one dominant child.
     * True if: 1 child, OR 1 child takes > 80% of height (others are decorators).
     */
    function isDominantChildWrapper(container) {
      const containerRect = container.getBoundingClientRect();
      const kids = Array.from(container.children).filter(el => {
        const r = el.getBoundingClientRect();
        return r.height > 20 && getComputedStyle(el).display !== 'none';
      });
      
      if (kids.length === 0) return false;
      if (kids.length === 1) {
        const r = kids[0].getBoundingClientRect();
        return r.height > 30 && r.width >= containerRect.width * 0.5;
      }
      
      // Multiple children — check if one dominates
      const heights = kids.map(k => k.getBoundingClientRect().height);
      const maxH = Math.max(...heights);
      const dominant = maxH > containerRect.height * 0.8;
      return dominant;
    }
    
    /**
     * Check if a container has visual separators among its children.
     * Returns true if children have different backgrounds or large gaps.
     */
    function hasInternalSeparators(container) {
      const kids = Array.from(container.children).filter(el => {
        const r = el.getBoundingClientRect();
        const cs = getComputedStyle(el);
        return r.height > 20 && cs.display !== 'none' && cs.position !== 'fixed';
      });
      
      if (kids.length < 2) return false;
      
      // Check CSS grid/flex gap — if container has row-gap > 30px, it has separators
      const containerCs = getComputedStyle(container);
      const display = containerCs.display;
      if (display === 'grid' || display === 'inline-grid' || display === 'flex' || display === 'inline-flex') {
        const rowGap = parseFloat(containerCs.rowGap) || 0;
        const gap = parseFloat(containerCs.gap) || 0;
        if (rowGap > 30 || gap > 30) return true;
      }
      
      // Sort children by top position to handle grid overlaps
      const sorted = [...kids].sort((a, b) => 
        a.getBoundingClientRect().top - b.getBoundingClientRect().top
      );
      
      let prevBg = null;
      let prevBottom = null;
      
      for (const kid of sorted) {
        const bg = getEffectiveBg(kid);
        const rect = kid.getBoundingClientRect();
        
        // Skip elements that span the full container height (grid decorators)
        const containerRect = container.getBoundingClientRect();
        if (rect.height > containerRect.height * 0.9 && kids.length > 2) continue;
        
        // Background color change
        if (prevBg !== null && bgDiffers(prevBg, bg)) return true;
        
        // Large vertical gap (only for non-overlapping elements)
        if (prevBottom !== null && (rect.top - prevBottom) > 30) return true;
        
        // Semantic landmark inside = definitely has structure
        if (LANDMARKS.has(kid.tagName)) return true;
        
        // HR element
        if (kid.tagName === 'HR') return true;
        
        prevBg = bg;
        prevBottom = Math.max(prevBottom || 0, rect.bottom);
      }
      
      return false;
    }

    /**
     * Find visual sections by walking top-down and detecting separators.
     * 
     * VIPS separators:
     * 1. Background color change between adjacent siblings
     * 2. Large vertical gap (> 30px) between adjacent siblings
     * 3. HR elements or thick border-bottom
     * 4. Semantic landmark elements (header, footer, nav, main, aside, article, section)
     * 
     * We walk body's children (and one level deeper for wrapper divs),
     * splitting into sections at each separator.
     */
    function findVisualSections() {
      const sections = [];
      const vw = window.innerWidth;
      const MIN_HEIGHT = 30;
      
      /**
       * Recursively find section boundaries within a container.
       * depth controls how deep we recurse into wrapper divs.
       */
      function findSectionsIn(container, maxDepth) {
        const children = Array.from(container.children).filter(el => {
          const r = el.getBoundingClientRect();
          const cs = getComputedStyle(el);
          // Skip hidden, zero-size, or position:fixed elements
          return r.height > 0 && r.width > 0 && cs.display !== 'none' && cs.visibility !== 'hidden' && cs.position !== 'fixed';
        });
        
        if (children.length === 0) return;
        
        let prevBg = null;
        let prevBottom = null;
        
        for (const child of children) {
          const rect = child.getBoundingClientRect();
          const isFullWidth = rect.width >= vw * 0.75;
          const isTall = rect.height >= MIN_HEIGHT;
          const isLandmark = LANDMARKS.has(child.tagName);
          const ariaRole = child.getAttribute('role');
          const isAriaLandmark = ariaRole && ARIA_ROLES.has(ariaRole);
          const childBg = getEffectiveBg(child);
          
          // Detect separators
          let isSeparator = false;
          
          // Separator 1: background color change
          if (prevBg !== null && bgDiffers(prevBg, childBg)) {
            isSeparator = true;
          }
          
          // Separator 2: large vertical gap (> 30px between siblings)
          if (prevBottom !== null) {
            const gap = rect.top - prevBottom;
            if (gap > 30) isSeparator = true;
          }
          
          // Separator 3: HR element
          if (child.tagName === 'HR') {
            isSeparator = true;
            prevBottom = rect.bottom;
            continue; // Don't add HR as a section
          }
          
          // Semantic landmarks: if they contain visual separators, recurse into them
          // (e.g., a <main> that contains multiple distinct sections)
          if (isLandmark || isAriaLandmark) {
            if (isTall) {
              const canRecurse = maxDepth > 0 && child.children.length > 0 && (
                isDominantChildWrapper(child) || hasInternalSeparators(child)
              );
              if (canRecurse) {
                const before = sections.length;
                findSectionsIn(child, maxDepth - 1);
                if (sections.length === before) sections.push(child);
              } else {
                sections.push(child);
              }
            }
            prevBg = childBg;
            prevBottom = rect.bottom;
            continue;
          }
          
          // Full-width, tall element — is it a leaf section or a wrapper?
          if (isFullWidth && isTall) {
            const shouldRecurse = maxDepth > 0 && child.children.length >= 1 && (
              isDominantChildWrapper(child) || 
              (child.children.length > 1 && hasInternalSeparators(child))
            );
            
            if (shouldRecurse) {
              const before = sections.length;
              findSectionsIn(child, maxDepth - 1);
              // Fallback: if recursion found nothing, add this element as a section
              if (sections.length === before) {
                sections.push(child);
              }
            } else {
              sections.push(child);
            }
            prevBg = childBg;
            prevBottom = rect.bottom;
            continue;
          }
          
          // Not full-width but tall = might be a wrapper div
          if (!isFullWidth && isTall && maxDepth > 0 && child.children.length > 0) {
            findSectionsIn(child, maxDepth - 1);
            prevBg = childBg;
            prevBottom = rect.bottom;
            continue;
          }
          
          // Small or narrow element — skip
          prevBg = childBg;
          prevBottom = rect.bottom;
        }
      }
      
      // Start from body, recurse up to 10 levels deep for wrapper divs
      // (WordPress/Elementor sites commonly have 6-8 levels of single-child wrappers)
      findSectionsIn(document.body, 10);
      
      return sections;
    }

    // =========================================================
    // CSS LAYOUT DETECTION: Column detection via computed styles
    // =========================================================
    
    /**
     * Detect columns within a section using CSS layout properties.
     * 
     * Priority:
     * 1. display:grid → read grid-template-columns
     * 2. display:flex + flex-direction:row → children are columns
     * 3. float:left/right on children → old-school columns
     * 4. display:inline-block children on same row → columns
     * 5. Fallback: bounding rect side-by-side detection
     */
    function detectColumns(section) {
      const sectionRect = section.getBoundingClientRect();
      
      // Search the section and one level of inner containers
      const containers = [section];
      for (const child of section.children) {
        const cs = getComputedStyle(child);
        const r = child.getBoundingClientRect();
        // Inner container: covers most of section width, has multiple children
        if (r.width > sectionRect.width * 0.7 && child.children.length > 1 
            && cs.display !== 'none') {
          containers.push(child);
        }
      }
      
      for (const container of containers) {
        const cs = getComputedStyle(container);
        const display = cs.display;
        
        // --- METHOD 1: CSS Grid ---
        if (display === 'grid' || display === 'inline-grid') {
          const templateCols = cs.gridTemplateColumns;
          if (templateCols && templateCols !== 'none') {
            const colWidths = templateCols.split(/\s+/).map(v => parseFloat(v));
            if (colWidths.length >= 2) {
              const totalW = colWidths.reduce((a, b) => a + b, 0);
              const gridChildren = Array.from(container.children).filter(c => {
                const r = c.getBoundingClientRect();
                return r.height > 10 && r.width > 10;
              });
              
              // Map children to columns
              const cols = [];
              for (let i = 0; i < Math.min(colWidths.length, gridChildren.length); i++) {
                const child = gridChildren[i];
                if (!child) break;
                cols.push({
                  widthPercent: Math.round((colWidths[i] / totalW) * 100),
                  widthPx: Math.round(colWidths[i]),
                  textBlocks: extractTextBlocks(child),
                  images: extractImages(child),
                  layoutMethod: 'grid',
                });
              }
              // Filter out very narrow columns (< 8% width = layout decoration, not content)
              const meaningfulCols = cols.filter(c => c.widthPercent >= 8);
              if (meaningfulCols.length >= 2) return meaningfulCols;
            }
          }
        }
        
        // --- METHOD 2: Flexbox row ---
        if (display === 'flex' || display === 'inline-flex') {
          const dir = cs.flexDirection;
          if (dir === 'row' || dir === 'row-reverse') {
            const flexKids = Array.from(container.children).filter(c => {
              const r = c.getBoundingClientRect();
              return r.height > 10 && r.width > 30;
            });
            
            if (flexKids.length >= 2) {
              // Verify they're actually side-by-side (not wrapping)
              const tops = flexKids.map(k => Math.round(k.getBoundingClientRect().top));
              const firstTop = tops[0];
              const sameRow = tops.filter(t => Math.abs(t - firstTop) < 30).length;
              
              if (sameRow >= 2) {
                const containerW = container.getBoundingClientRect().width;
                return flexKids.filter((_, i) => Math.abs(tops[i] - firstTop) < 30).map(child => {
                  const r = child.getBoundingClientRect();
                  return {
                    widthPercent: Math.round((r.width / containerW) * 100),
                    widthPx: Math.round(r.width),
                    textBlocks: extractTextBlocks(child),
                    images: extractImages(child),
                    layoutMethod: 'flex',
                  };
                });
              }
            }
          }
        }
        
        // --- METHOD 3: Float-based columns ---
        const floatKids = Array.from(container.children).filter(c => {
          const flt = getComputedStyle(c).float;
          return (flt === 'left' || flt === 'right') && c.getBoundingClientRect().width > 30;
        });
        
        if (floatKids.length >= 2) {
          const containerW = container.getBoundingClientRect().width;
          return floatKids.map(child => {
            const r = child.getBoundingClientRect();
            return {
              widthPercent: Math.round((r.width / containerW) * 100),
              widthPx: Math.round(r.width),
              textBlocks: extractTextBlocks(child),
              images: extractImages(child),
              layoutMethod: 'float',
            };
          });
        }
        
        // --- METHOD 4: inline-block side-by-side ---
        const inlineKids = Array.from(container.children).filter(c => {
          const d = getComputedStyle(c).display;
          return (d === 'inline-block' || d === 'inline-flex' || d === 'inline-grid')
                 && c.getBoundingClientRect().width > 30;
        });
        
        if (inlineKids.length >= 2) {
          const firstTop = inlineKids[0].getBoundingClientRect().top;
          const sameRow = inlineKids.filter(k => Math.abs(k.getBoundingClientRect().top - firstTop) < 20);
          if (sameRow.length >= 2) {
            const containerW = container.getBoundingClientRect().width;
            return sameRow.map(child => {
              const r = child.getBoundingClientRect();
              return {
                widthPercent: Math.round((r.width / containerW) * 100),
                widthPx: Math.round(r.width),
                textBlocks: extractTextBlocks(child),
                images: extractImages(child),
                layoutMethod: 'inline-block',
              };
            });
          }
        }
      }
      
      // --- METHOD 5: Bounding rect fallback ---
      // Check direct children and one level deep for side-by-side elements
      for (const container of containers) {
        const kids = Array.from(container.children).filter(c => {
          const r = c.getBoundingClientRect();
          return r.height > 20 && r.width > 50;
        });
        if (kids.length < 2) continue;
        
        const firstTop = kids[0].getBoundingClientRect().top;
        const sameRow = kids.filter(k => Math.abs(k.getBoundingClientRect().top - firstTop) < 20);
        if (sameRow.length >= 2) {
          const containerW = container.getBoundingClientRect().width;
          return sameRow.map(child => {
            const r = child.getBoundingClientRect();
            return {
              widthPercent: Math.round((r.width / containerW) * 100),
              widthPx: Math.round(r.width),
              textBlocks: extractTextBlocks(child),
              images: extractImages(child),
              layoutMethod: 'visual',
            };
          });
        }
      }
      
      return null; // No columns found
    }

    // =========================================================
    // MAIN EXTRACTION
    // =========================================================
    
    const result = {
      pageTitle: document.title,
      viewport: { width: window.innerWidth, height: window.innerHeight },
      pageHeight: document.documentElement.scrollHeight,
      extractionMethod: 'vips-lite',
      sections: [],
    };

    // Find sections via VIPS-lite visual separator detection
    const rawSections = findVisualSections();
    
    // Sort by vertical position
    rawSections.sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
    
    // Deduplicate: remove sections that are children of other sections
    const topLevel = [];
    for (const sec of rawSections) {
      let isChild = false;
      for (const parent of topLevel) {
        if (parent.contains(sec) && parent !== sec) {
          isChild = true;
          break;
        }
      }
      if (!isChild) topLevel.push(sec);
    }

    topLevel.forEach((sec, index) => {
      const rect = sec.getBoundingClientRect();
      const cs = getComputedStyle(sec);
      
      // Detect columns via CSS layout detection
      const detectedCols = detectColumns(sec);
      
      let columns;
      if (detectedCols && detectedCols.length >= 2) {
        columns = detectedCols;
      } else {
        // No columns — treat entire section as single column
        columns = [{
          widthPercent: 100,
          widthPx: Math.round(rect.width),
          textBlocks: extractTextBlocks(sec),
          images: extractImages(sec),
          layoutMethod: 'single',
        }];
      }

      result.sections.push({
        index,
        tag: sec.tagName,
        id: sec.id || undefined,
        classes: sec.className ? sec.className.substring(0, 200) : '',
        rect: {
          top: Math.round(rect.top + window.scrollY),
          height: Math.round(rect.height),
          width: Math.round(rect.width),
        },
        style: {
          backgroundColor: getEffectiveBg(sec),
          color: cs.color,
          padding: cs.padding,
          margin: cs.margin,
          overflow: cs.overflow,
          position: cs.position,
        },
        backgroundImages: extractBgImages(sec),
        columns,
        _summary: sec.textContent.trim().replace(/\s+/g, ' ').substring(0, 150),
      });
    });

    return result;
  });

  fs.writeFileSync(outputPath, JSON.stringify(extraction, null, 2));
  console.log(`Extracted ${extraction.sections.length} sections (VIPS-lite) → ${outputPath}`);
  console.log(`Page height: ${extraction.pageHeight}px`);
  extraction.sections.forEach((s, i) => {
    const imgCount = s.columns.reduce((sum, c) => sum + c.images.length, 0);
    const textCount = s.columns.reduce((sum, c) => sum + c.textBlocks.length, 0);
    const layouts = [...new Set(s.columns.map(c => c.layoutMethod))].join(',');
    console.log(`  [${i}] ${s.tag} h=${s.rect.height}px bg=${s.style.backgroundColor} cols=${s.columns.length} (${layouts}) imgs=${imgCount} texts=${textCount}`);
    if (s._summary) console.log(`      "${s._summary.substring(0, 80)}..."`);
  });

  await browser.close();
})();
