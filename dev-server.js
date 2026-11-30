'use strict';

// Local dev server: serves the static app and /api/game with an in-memory store,
// so live sharing works without an Upstash database. Usage: node dev-server.js

process.env.TALLYHO_MEMORY_STORE = '1';

const http = require('http');
const fs = require('fs');
const path = require('path');
const game = require('./api/game');

const ROOT = __dirname;
const PORT = Number(process.env.PORT) || 4173;
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/api/game') {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    // mimic the req/res helpers Vercel's Node runtime provides
    req.query = Object.fromEntries(url.searchParams);
    req.body = raw;
    res.status = code => { res.statusCode = code; return res; };
    res.json = obj => { res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify(obj)); };
    return game(req, res);
  }

  const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^[\\/]+/, '') || 'index.html';
  const file = path.join(ROOT, rel);
  if (!file.startsWith(ROOT + path.sep) || rel.startsWith('.') || rel.startsWith('api')) {
    res.statusCode = 404;
    return res.end('Not found');
  }
  fs.readFile(file, (err, data) => {
    if (err) { res.statusCode = 404; return res.end('Not found'); }
    res.setHeader('Content-Type', TYPES[path.extname(file)] || 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    res.end(data);
  });
}).listen(PORT, () => console.log(`TallyHo dev server: http://localhost:${PORT}`));
