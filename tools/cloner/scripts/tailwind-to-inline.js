#!/usr/bin/env node
/**
 * tailwind-to-inline.js — Convert Tailwind utility classes to inline styles
 * for component HTML. This allows components to work WITHOUT loading the
 * Tailwind CDN, avoiding conflicts with WordPress/original CSS.
 *
 * Usage: node tailwind-to-inline.js <input.html> <output.html>
 */

const fs = require('fs');

const args = process.argv.slice(2);
if (args.length < 2) {
  console.error('Usage: node tailwind-to-inline.js <input.html> <output.html>');
  process.exit(1);
}

// Tailwind utility → CSS mapping (most common utilities used in our components)
const TW = {
  // Layout
  'flex': 'display:flex',
  'block': 'display:block',
  'inline-block': 'display:inline-block',
  'hidden': 'display:none',
  'grid': 'display:grid',
  'relative': 'position:relative',
  'absolute': 'position:absolute',
  'fixed': 'position:fixed',
  
  // Flexbox
  'items-center': 'align-items:center',
  'justify-center': 'justify-content:center',
  'justify-between': 'justify-content:space-between',
  'flex-shrink-0': 'flex-shrink:0',
  'flex-col': 'flex-direction:column',
  
  // Grid
  'grid-cols-4': 'grid-template-columns:repeat(4,minmax(0,1fr))',
  
  // Spacing
  'gap-0': 'gap:0',
  'gap-2': 'gap:0.5rem',
  'gap-3': 'gap:0.75rem',
  'gap-6': 'gap:1.5rem',
  'gap-8': 'gap:2rem',
  'm-0': 'margin:0',
  'mb-3': 'margin-bottom:0.75rem',
  'mb-4': 'margin-bottom:1rem',
  'mt-4': 'margin-top:1rem',
  'mt-5': 'margin-top:1.25rem',
  'p-0': 'padding:0',
  'px-2.5': 'padding-left:0.625rem;padding-right:0.625rem',
  'px-3': 'padding-left:0.75rem;padding-right:0.75rem',
  'px-4': 'padding-left:1rem;padding-right:1rem',
  'py-2': 'padding-top:0.5rem;padding-bottom:0.5rem',
  'py-3': 'padding-top:0.75rem;padding-bottom:0.75rem',
  'py-4': 'padding-top:1rem;padding-bottom:1rem',
  'pl-3': 'padding-left:0.75rem',
  'pb-2': 'padding-bottom:0.5rem',
  'pb-3': 'padding-bottom:0.75rem',
  
  // Sizing
  'w-full': 'width:100%',
  'w-8': 'width:2rem',
  'h-8': 'height:2rem',
  'h-9': 'height:2.25rem',
  'h-10': 'height:2.5rem',
  'h-11': 'height:2.75rem',
  'h-12': 'height:3rem',
  'h-14': 'height:3.5rem',
  'h-16': 'height:4rem',
  'h-full': 'height:100%',
  'min-w-[220px]': 'min-width:220px',
  'min-w-[180px]': 'min-width:180px',
  
  // Typography
  'text-xs': 'font-size:0.75rem;line-height:1rem',
  'text-sm': 'font-size:0.875rem;line-height:1.25rem',
  'text-base': 'font-size:1rem;line-height:1.5rem',
  'font-medium': 'font-weight:500',
  'font-semibold': 'font-weight:600',
  'font-bold': 'font-weight:700',
  'uppercase': 'text-transform:uppercase',
  'tracking-wide': 'letter-spacing:0.025em',
  'tracking-wider': 'letter-spacing:0.05em',
  'leading-relaxed': 'line-height:1.625',
  'text-center': 'text-align:center',
  'no-underline': 'text-decoration:none',
  
  // Colors
  'text-white': 'color:#fff',
  'bg-white': 'background-color:#fff',
  'text-gray-400': 'color:#9ca3af',
  'text-gray-500': 'color:#6b7280',
  'text-gray-600': 'color:#4b5563',
  'text-gray-700': 'color:#374151',
  'text-gray-800': 'color:#1f2937',
  'border-gray-200': 'border-color:#e5e7eb',
  'border-gray-300': 'border-color:#d1d5db',
  'border-gray-400': 'border-color:#9ca3af',
  'border-gray-500': 'border-color:#6b7280',
  
  // Borders
  'border': 'border-width:1px;border-style:solid',
  'border-b': 'border-bottom-width:1px;border-bottom-style:solid',
  'border-r': 'border-right-width:1px;border-right-style:solid',
  'rounded-full': 'border-radius:9999px',
  
  // Shadows
  'shadow-sm': 'box-shadow:0 1px 2px 0 rgb(0 0 0/0.05)',
  'shadow-lg': 'box-shadow:0 10px 15px -3px rgb(0 0 0/0.1),0 4px 6px -4px rgb(0 0 0/0.1)',
  
  // Lists
  'list-none': 'list-style-type:none',
  
  // Space utilities
  'space-y-2': '--tw-space-y:0.5rem', // will be handled specially
  'space-y-3': '--tw-space-y:0.75rem',
  'divide-x': '', // handled via border-right
  'divide-gray-400': '',
  'divide-gray-600': '',
  
  // Z-index
  'z-50': 'z-index:50',
  
  // Interactive (for hover menus)
  'group': '',
  'group/sub': '',
};

function convertElement(html) {
  // Regex to find class="..." and style="..." on elements
  return html.replace(/<([a-z][a-z0-9]*)\s([^>]*?)>/gi, (match, tag, attrs) => {
    // Extract existing classes and styles
    const classMatch = attrs.match(/class="([^"]*)"/);
    const styleMatch = attrs.match(/style="([^"]*)"/);
    
    if (!classMatch) return match;
    
    const classes = classMatch[1].split(/\s+/).filter(Boolean);
    let existingStyle = styleMatch ? styleMatch[1].replace(/;$/, '') : '';
    
    const keepClasses = [];
    const inlineStyles = [];
    
    for (const cls of classes) {
      // Skip hover/responsive/group variants — can't inline those
      if (cls.startsWith('hover:') || cls.startsWith('group-hover:') || 
          cls.startsWith('group-hover/sub:') || cls.startsWith('md:') || 
          cls.startsWith('lg:') || cls.startsWith('sm:')) {
        keepClasses.push(cls);
        continue;
      }
      
      if (TW[cls]) {
        if (TW[cls].length > 0) {
          inlineStyles.push(TW[cls]);
        }
        // Don't add to keepClasses (it's been inlined)
      } else {
        // Unknown class — keep it
        keepClasses.push(cls);
      }
    }
    
    // Merge styles
    const allStyles = [existingStyle, ...inlineStyles].filter(Boolean).join(';');
    
    // Rebuild attrs
    let newAttrs = attrs;
    
    if (keepClasses.length > 0) {
      newAttrs = newAttrs.replace(/class="[^"]*"/, `class="${keepClasses.join(' ')}"`);
    } else {
      newAttrs = newAttrs.replace(/\s*class="[^"]*"/, '');
    }
    
    if (allStyles) {
      if (styleMatch) {
        newAttrs = newAttrs.replace(/style="[^"]*"/, `style="${allStyles}"`);
      } else {
        newAttrs += ` style="${allStyles}"`;
      }
    }
    
    return `<${tag} ${newAttrs.trim()}>`;
  });
}

const input = fs.readFileSync(args[0], 'utf8');
const output = convertElement(input);
fs.writeFileSync(args[1], output, 'utf8');

const origClasses = (input.match(/class="[^"]*"/g) || []).join(' ').split(/\s+/).length;
const remainClasses = (output.match(/class="[^"]*"/g) || []).join(' ').split(/\s+/).length;
console.log(`✅ Converted: ${origClasses - remainClasses} classes inlined, ${remainClasses} kept`);
