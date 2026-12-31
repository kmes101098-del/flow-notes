// 本機試用：node dev/server.js → http://localhost:5178
// 後端是記憶體模擬，重開就清空。POST /line {"text":"…"} 或 {"image":true} 可模擬傳 LINE 訊息。
const http = require('http');
const fs = require('fs');
const path = require('path');
const { createBackend } = require('./fake-gas');

const PORT = 5178;
const ROOT = path.join(__dirname, '../docs');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json' };
const origin = `http://localhost:${PORT}`;
const backend = createBackend({ WEB_APP_URL: origin + '/exec', APP_URL: origin + '/' });
const source = { type: 'user', userId: 'Udev' };
let messageId = Date.now();
backend.line({ type: 'message', replyToken: 'r', timestamp: Date.now(), source, message: { id: '1', type: 'text', text: '綁定 ' + backend.props.ACCESS_KEY } });

http.createServer(async (req, res) => {
  const url = new URL(req.url, origin);
  if (req.method === 'POST') {
    const chunks = [];
    for await (const c of req) chunks.push(c);
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    if (url.pathname === '/exec') return res.end(backend.post(body, Object.fromEntries(url.searchParams)));
    if (url.pathname === '/line') {
      const id = String(++messageId);
      if (body.image) backend.lineContent.set(id, fs.readFileSync(path.join(ROOT, 'icon-512.png')));
      backend.line({ type: 'message', replyToken: 'r', timestamp: Date.now(), source,
        message: body.image ? { id, type: 'image' } : { id, type: 'text', text: body.text } });
      return res.end(JSON.stringify(backend.replies.at(-1)));
    }
  }
  const file = path.join(ROOT, url.pathname === '/' ? 'index.html' : url.pathname);
  if (!file.startsWith(ROOT + path.sep) || !fs.existsSync(file)) { res.statusCode = 404; return res.end(); }
  res.setHeader('Content-Type', (TYPES[path.extname(file)] || 'application/octet-stream') + '; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(fs.readFileSync(file));
}).listen(PORT, '127.0.0.1', () => {
  console.log('連線連結：' + JSON.parse(JSON.stringify(backend.line({
    type: 'message', replyToken: 'r', timestamp: Date.now(), source, message: { id: '2', type: 'text', text: '登入' }
  }) && backend.replies.at(-1).text)));
});
