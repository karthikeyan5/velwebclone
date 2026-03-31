#!/usr/bin/env node
/**
 * velbridge-proxy.js — VelBridge proxy server for in-browser website cloning
 * 
 * Usage: node velbridge-proxy.js --port 8080 --target example.com
 * 
 * Creates a transparent proxy that:
 * 1. Serves the target website normally to users
 * 2. Injects VelBridge extraction engine into every page
 * 3. Provides floating "Clone" UI for users to trigger extraction
 * 4. Processes extracted data and generates cloned sites
 * 5. Serves cloned sites alongside the original
 * 
 * The user experience:
 * - Visit localhost:8080 → sees normal website
 * - Floating "Clone This Page" button appears
 * - Click to extract → site gets cloned in real-time
 * - Access cloned version at localhost:8080/cloned/
 * 
 * This replaces Playwright-based extraction with in-browser extraction.
 */

const http = require('http');
const httpProxy = require('http-proxy-middleware');
const express = require('express');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const app = express();
const args = process.argv.slice(2);

function getArg(name, defaultVal) {
  const idx = args.indexOf(`--${name}`);
  if (idx === -1 || idx + 1 >= args.length) return defaultVal;
  return args[idx + 1];
}

const PORT = parseInt(getArg('port', '8080'));
const TARGET = getArg('target');
const SCRIPTS_DIR = path.join(__dirname);

if (!TARGET) {
  console.error('Usage: node velbridge-proxy.js --target example.com [--port 8080]');
  process.exit(1);
}

console.log(`🌉 VelBridge Proxy starting...`);
console.log(`   Target: https://${TARGET}`);
console.log(`   Port: ${PORT}`);

// ═══════════════════════════════════════════════════════════════════════════
// EXTRACTION DATA STORAGE
// ═══════════════════════════════════════════════════════════════════════════

const extractionsDir = path.join(process.cwd(), 'velbridge-extractions');
fs.mkdirSync(extractionsDir, { recursive: true });

// ═══════════════════════════════════════════════════════════════════════════
// MIDDLEWARE: INJECT VELBRIDGE ENGINE
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Middleware to inject VelBridge extraction engine into HTML responses
 */
function injectVelBridge(req, res, next) {
  // Only inject into HTML responses
  const originalSend = res.send;
  
  res.send = function(data) {
    const isHTML = res.get('Content-Type') && res.get('Content-Type').includes('text/html');
    
    if (isHTML && typeof data === 'string' && data.includes('</body>')) {
      // Read the platform extraction engine
      const extractorScript = fs.readFileSync(path.join(SCRIPTS_DIR, 'platform-browser.js'), 'utf8');
      
      // Create VelBridge floating UI
      const velBridgeUI = `
        <div id="velbridge-ui" style="
          position: fixed;
          top: 20px;
          right: 20px;
          z-index: 999999;
          background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
          color: white;
          padding: 12px 20px;
          border-radius: 25px;
          font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
          font-size: 14px;
          font-weight: 600;
          cursor: pointer;
          box-shadow: 0 4px 20px rgba(0,0,0,0.15);
          transition: all 0.3s ease;
          user-select: none;
        " onclick="velBridgeClone()" onmouseover="this.style.transform='scale(1.05)'" onmouseout="this.style.transform='scale(1)'">
          🌉 Clone This Page
        </div>
        
        <script>
          ${extractorScript}
          
          // VelBridge UI interaction
          async function velBridgeClone() {
            const ui = document.getElementById('velbridge-ui');
            ui.innerHTML = '⏳ Cloning...';
            ui.style.cursor = 'not-allowed';
            
            try {
              const result = await window.VelExtractor.clone();
              
              if (result.success) {
                ui.innerHTML = '✅ Cloned!';
                ui.style.background = 'linear-gradient(135deg, #667eea 0%, #48bb78 100%)';
                
                // Show clone access link
                setTimeout(() => {
                  const cloneUrl = '/velbridge/cloned/' + encodeURIComponent(window.location.pathname);
                  ui.innerHTML = '<a href="' + cloneUrl + '" style="color: white; text-decoration: none;">👀 View Clone</a>';
                }, 2000);
              } else {
                throw new Error(result.error || 'Extraction failed');
              }
            } catch (error) {
              console.error('VelBridge clone failed:', error);
              ui.innerHTML = '❌ Failed';
              ui.style.background = 'linear-gradient(135deg, #667eea 0%, #f56565 100%)';
              
              setTimeout(() => {
                ui.innerHTML = '🌉 Clone This Page';
                ui.style.cursor = 'pointer';
                ui.style.background = 'linear-gradient(135deg, #667eea 0%, #764ba2 100%)';
              }, 3000);
            }
          }
        </script>
      `;
      
      // Inject before closing body tag
      data = data.replace('</body>', velBridgeUI + '</body>');
    }
    
    originalSend.call(this, data);
  };
  
  next();
}

// ═══════════════════════════════════════════════════════════════════════════
// ROUTES: VELBRIDGE API ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════

app.use(express.json({ limit: '50mb' }));

/**
 * POST /velbridge/extract — Receive extraction data from browser
 */
app.post('/velbridge/extract', async (req, res) => {
  try {
    const extractionData = req.body;
    console.log(`📦 VelBridge: Received extraction for ${extractionData.url}`);
    
    // Generate unique extraction ID
    const extractionId = Date.now() + '-' + Math.random().toString(36).substring(2);
    const extractionPath = path.join(extractionsDir, extractionId);
    
    fs.mkdirSync(extractionPath, { recursive: true });
    
    // Save raw extraction data
    fs.writeFileSync(
      path.join(extractionPath, 'extraction.json'), 
      JSON.stringify(extractionData, null, 2)
    );
    
    // Process extraction into cloned website
    await processExtraction(extractionData, extractionPath);
    
    res.json({ 
      success: true, 
      extractionId,
      message: 'Extraction processed successfully' 
    });
    
  } catch (error) {
    console.error('❌ VelBridge: Extraction processing failed:', error);
    res.status(500).json({ 
      success: false, 
      error: error.message 
    });
  }
});

/**
 * GET /velbridge/cloned/* — Serve cloned websites
 */
app.get('/velbridge/cloned/*', (req, res) => {
  const requestedPath = req.params[0] || 'index.html';
  
  // Find the latest extraction for the requested path
  const extractions = fs.readdirSync(extractionsDir)
    .filter(dir => fs.statSync(path.join(extractionsDir, dir)).isDirectory())
    .sort((a, b) => parseInt(b) - parseInt(a)); // Latest first
  
  for (const extractionId of extractions) {
    const extractionPath = path.join(extractionsDir, extractionId);
    const metaPath = path.join(extractionPath, 'extraction.json');
    
    if (fs.existsSync(metaPath)) {
      try {
        const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
        const originalPath = new URL(meta.url).pathname || '/';
        
        if (originalPath === ('/' + requestedPath) || (requestedPath === 'index.html' && originalPath === '/')) {
          // Serve the cloned version
          const clonedHtmlPath = path.join(extractionPath, 'cloned.html');
          if (fs.existsSync(clonedHtmlPath)) {
            const clonedHtml = fs.readFileSync(clonedHtmlPath, 'utf8');
            res.setHeader('Content-Type', 'text/html');
            return res.send(clonedHtml);
          }
        }
      } catch (error) {
        console.error('Error reading extraction meta:', error);
      }
    }
  }
  
  res.status(404).send('Cloned page not found. Clone the original page first.');
});

/**
 * GET /velbridge/status — Show extraction status
 */
app.get('/velbridge/status', (req, res) => {
  const extractions = fs.readdirSync(extractionsDir)
    .filter(dir => fs.statSync(path.join(extractionsDir, dir)).isDirectory())
    .map(extractionId => {
      const metaPath = path.join(extractionsDir, extractionId, 'extraction.json');
      if (fs.existsSync(metaPath)) {
        try {
          const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
          return {
            id: extractionId,
            url: meta.url,
            title: meta.title,
            timestamp: meta.timestamp,
            stats: meta.stats
          };
        } catch (error) {
          return { id: extractionId, error: 'Invalid extraction data' };
        }
      }
      return { id: extractionId, error: 'No metadata found' };
    })
    .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  
  res.json({
    target: TARGET,
    port: PORT,
    totalExtractions: extractions.length,
    extractions: extractions.slice(0, 10) // Show latest 10
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// EXTRACTION PROCESSING
// ═══════════════════════════════════════════════════════════════════════════

/**
 * Process raw extraction data into a cloned website
 */
async function processExtraction(extractionData, outputPath) {
  console.log(`🔄 VelBridge: Processing extraction for ${extractionData.url}`);
  
  try {
    // Save extracted images
    const imagesDir = path.join(outputPath, 'images');
    fs.mkdirSync(imagesDir, { recursive: true });
    
    for (const image of extractionData.images) {
      if (image.src && image.src.startsWith('http')) {
        try {
          // Download and save image (simplified for demo)
          const imageFilename = path.basename(new URL(image.src).pathname) || `img-${image.index}.jpg`;
          const imagePath = path.join(imagesDir, imageFilename);
          
          // Note: In production, implement proper image downloading
          console.log(`   📷 Would download: ${image.src} → ${imageFilename}`);
        } catch (error) {
          console.warn(`   ⚠️  Could not process image: ${image.src}`);
        }
      }
    }
    
    // Generate cloned HTML
    let clonedHtml = extractionData.dom.html;
    
    // Apply mobile responsiveness fixes (strip JS-set heights)
    clonedHtml = clonedHtml.replace(/\\sstyle=["']([^"']*?)["']/gi, (match, styleContent) => {
      const cleanedStyle = styleContent
        .replace(/\\s*height\\s*:\\s*[^;]+;?/gi, '')
        .replace(/\\s*min-height\\s*:\\s*[^;]+;?/gi, '')
        .replace(/\\s*max-height\\s*:\\s*[^;]+;?/gi, '')
        .replace(/^\\s*;\\s*/, '')
        .replace(/\\s*;\\s*$/, '')
        .trim();
      
      return cleanedStyle ? ` style="${cleanedStyle}"` : '';
    });
    
    // Inject metadata comment
    const metadata = `
    <!-- 
    VelBridge Clone Generated: ${new Date(extractionData.timestamp).toISOString()}
    Original URL: ${extractionData.url}
    Stats: ${JSON.stringify(extractionData.stats)}
    -->
    `;
    clonedHtml = clonedHtml.replace('<html', metadata + '<html');
    
    // Save cloned HTML
    fs.writeFileSync(path.join(outputPath, 'cloned.html'), clonedHtml, 'utf8');
    
    console.log(`✅ VelBridge: Clone generated at ${outputPath}`);
    
  } catch (error) {
    console.error('❌ VelBridge: Processing failed:', error);
    throw error;
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// PROXY SETUP
// ═══════════════════════════════════════════════════════════════════════════

// Apply VelBridge injection middleware
app.use(injectVelBridge);

// Create proxy to target website
const proxy = httpProxy.createProxyMiddleware({
  target: `https://${TARGET}`,
  changeOrigin: true,
  ws: true, // WebSocket support
  
  onProxyReq: (proxyReq, req, res) => {
    // Modify request headers to appear as if coming from original domain
    proxyReq.setHeader('Host', TARGET);
    proxyReq.setHeader('Referer', `https://${TARGET}`);
  },
  
  onProxyRes: (proxyRes, req, res) => {
    // Allow cross-origin requests for VelBridge API
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  }
});

// Use proxy for all non-VelBridge routes
app.use('/', proxy);

// ═══════════════════════════════════════════════════════════════════════════
// START SERVER
// ═══════════════════════════════════════════════════════════════════════════

app.listen(PORT, () => {
  console.log(`🚀 VelBridge Proxy running on http://localhost:${PORT}`);
  console.log(`   Visit http://localhost:${PORT} to browse ${TARGET} with clone functionality`);
  console.log(`   Status: http://localhost:${PORT}/velbridge/status`);
  console.log(`   Clones: http://localhost:${PORT}/velbridge/cloned/`);
});

// Handle graceful shutdown
process.on('SIGINT', () => {
  console.log('\\n🛑 VelBridge Proxy shutting down...');
  process.exit(0);
});

process.on('uncaughtException', (error) => {
  console.error('❌ VelBridge Proxy crashed:', error);
  process.exit(1);
});