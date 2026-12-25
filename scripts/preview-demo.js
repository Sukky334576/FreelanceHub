'use strict';
// Local-only preview: the real app files with an in-memory stand-in for Supabase.
// Nothing here is listed in PUBLIC_FILES, so it is never built or deployed, and the
// app itself contains no sample data. Run: node scripts/preview-demo.js
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { handleRequest } = require('../server.js');

const PORT = parseInt(process.env.PORT, 10) || 4180;
const DEMO_DIR = path.join(__dirname, 'preview-demo');
const APP_DIR = process.env.PREVIEW_ROOT ? path.resolve(process.env.PREVIEW_ROOT) : path.resolve(__dirname, '..');
const SUPABASE_TAG = /<script src="https:\/\/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js@2"><\/script>/;

function send(res, type, body) {
  res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const pathname = req.url.split('?')[0];
  if (pathname === '/' ) return send(res, 'text/html', fs.readFileSync(path.join(DEMO_DIR, 'gallery.html')));
  if (pathname === '/__preview/mock-supabase.js') return send(res, 'text/javascript', fs.readFileSync(path.join(DEMO_DIR, 'mock-supabase.js')));
  if (pathname === '/app' || pathname === '/index.html') {
    const html = fs.readFileSync(path.join(APP_DIR, 'index.html'), 'utf8');
    if (!SUPABASE_TAG.test(html)) { res.writeHead(500); return res.end('Supabase script tag not found; refusing to serve the real backend.'); }
    return send(res, 'text/html', html.replace(SUPABASE_TAG, '<script src="/__preview/mock-supabase.js"></script>'));
  }
  const asset = path.join(APP_DIR, decodeURIComponent(pathname));
  if (APP_DIR !== path.resolve(__dirname, '..') && asset.startsWith(APP_DIR + path.sep) && fs.existsSync(asset)) {
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png' }[path.extname(asset)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
    return res.end(fs.readFileSync(asset));
  }
  return handleRequest(req, res);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log(`Preview with sample data: http://127.0.0.1:${PORT}`);
});
