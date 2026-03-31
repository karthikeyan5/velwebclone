#!/usr/bin/env node
/**
 * assemble-page.js — Combine template + LLM body output into final page
 * 
 * Usage: node assemble-page.js <convert-dir> <body.html> <output.html>
 * 
 * Takes:
 *   <convert-dir>/template.html — Page shell from tailwind-convert.js
 *   <body.html> — LLM-generated Tailwind body content
 * Outputs:
 *   <output.html> — Complete assembled page
 */

const fs = require('fs');

const convertDir = process.argv[2];
const bodyFile = process.argv[3];
const outputFile = process.argv[4];

if (!convertDir || !bodyFile || !outputFile) {
  console.error('Usage: node assemble-page.js <convert-dir> <body.html> <output.html>');
  process.exit(1);
}

const template = fs.readFileSync(`${convertDir}/template.html`, 'utf8');
const body = fs.readFileSync(bodyFile, 'utf8');

// Replace {{BODY}} placeholder
const output = template.replace('{{BODY}}', body);

// Create output directory if needed
const dir = require('path').dirname(outputFile);
fs.mkdirSync(dir, { recursive: true });

fs.writeFileSync(outputFile, output);

const lines = output.split('\n').length;
console.log(`Assembled: ${outputFile} (${(output.length / 1024).toFixed(1)}KB, ${lines} lines)`);
