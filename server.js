const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { URL } = require('node:url');

const PORT = Number(process.env.PORT) || 3000;
// Render routes traffic to the service through its public interface. Binding
// to loopback makes the process healthy locally but invisible to Render.
const HOST = process.env.HOST || '0.0.0.0';
const ROOT = __dirname;
const TOKEN_TTL_SECONDS = 10 * 60;
const WALKTHROUGH_VIDEO_ID = process.env.WALKTHROUGH_VIDEO_ID || '97HbX-e1ix4';
const tokens = new Map();
const PLAYER_TEMPLATES = new Map(['wistia', 'vimeo', 'viddler', 'vzaar', 'tara']
  .map(theme => [theme, fs.readFileSync(path.join(ROOT, 'public', 'player-templates', theme + '.html'), 'utf8')]));

const THEMES = new Set(['wistia', 'vimeo', 'viddler', 'vzaar', 'tara']);
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const UUID = /^[A-Za-z0-9-]{36}$/;

function send(res, status, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(status, {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value), 'application/json; charset=utf-8');
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', chunk => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('request body too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function createToken(videoId) {
  const exp = Math.floor(Date.now() / 1000) + TOKEN_TTL_SECONDS;
  const token = crypto.randomBytes(32).toString('base64url');
  tokens.set(token, { videoId, exp });
  return { token, exp };
}

function validToken(token, videoId) {
  const record = tokens.get(token);
  if (!record || record.videoId !== videoId || record.exp <= Math.floor(Date.now() / 1000)) {
    if (record && record.exp <= Math.floor(Date.now() / 1000)) tokens.delete(token);
    return false;
  }
  return true;
}

function playerHtml({ videoId, playerId, token, theme, color, preview, baseUrl, showLogo = true }) {
  const selectedTheme = theme || 'vimeo';
  const selectedColor = String(color || 'b0ff00').toLowerCase();
  // The production player receives an absolute application URL. The bundled
  // player uses it when it builds its progress/analytics requests and when it
  // determines the YouTube iframe origin. A relative URL leaves the shell
  // visible but can strand the YouTube engine at 0:00 on localhost.
  const appUrl = String(baseUrl || ('http://' + HOST + ':' + PORT)).replace(/\/+$/, '');
  const progressColors = {
    wistia: '#54bbff',
    vimeo: '#64b6ff',
    viddler: '#b0ff00',
    vzaar: '#ff8a3d',
    tara: '#f4f6ef'
  };
  const settings = {
    autoplay: 'no',
    showcontrol: 'yes',
    allowpause: 'yes',
    controlcolor: '#' + selectedColor,
    progresscolor: progressColors[selectedTheme] || '#64b6ff',
    quality: 'no',
    url: appUrl + '/watch/',
    id: playerId,
    type: selectedTheme,
    subtitles: 'https://video.google.com/timedtext?lang=en&format=vtt&v=' + videoId,
    snackview: false,
    loop: false,
    rounded: false,
    chapters: null,
    range: null
  };

  let html = (PLAYER_TEMPLATES.get(selectedTheme) || PLAYER_TEMPLATES.get('vimeo')).replaceAll('__KP_VIDEO_ID__', escapeHtml(videoId));
  // The production demo sends logo=0/1. The downloaded templates contain the
  // clickable YouTube watermark unconditionally, so apply that setting before
  // serving the player document.
  html = html.replace(/<div class="watermark">/g, showLogo
    ? '<div class="watermark">'
    : '<div class="watermark" style="display:none">');
  html = html.replace(/var settings = \{.*?\} ;/s, 'var settings = ' + JSON.stringify(settings) + ' ;');
  html = html.replace(/settings\.playToken = null;/, 'settings.playToken = ' + (preview ? 'null' : JSON.stringify(token || '')) + ';');
  html = html.replace(/settings\.preview = \{.*?\};/, 'settings.preview = ' + (preview ? JSON.stringify({ static: false, start: 0, play: false }) : 'null') + ';');
  return html;
}

function errorPlayer(code, message) {
  return '<!doctype html><html><body data-kpdm-error="' + escapeHtml(code) + '"><p>' + escapeHtml(message) + '</p></body></html>';
}

function staticFile(res, file, contentType) {
  fs.readFile(file, (error, data) => {
    if (error) return send(res, 404, 'Not found');
    send(res, 200, data, contentType);
  });
}

async function handle(req, res) {
  const requestUrl = new URL(req.url, 'http://' + (req.headers.host || (HOST + ':' + PORT)));
  const pathname = requestUrl.pathname;

  if (req.method === 'OPTIONS') {
    res.writeHead(204, { 'Access-Control-Allow-Methods': 'GET,POST,OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type,X-KPDM' });
    return res.end();
  }

  if (req.method === 'GET' || req.method === 'HEAD') {
    if (pathname === '/' || pathname === '/index.html') {
      return staticFile(res, path.join(ROOT, 'index.html'), 'text/html; charset=utf-8');
    }
    if (pathname === '/wp-content/plugins/cp-demo/assets/cp-demo.js') {
      return staticFile(res, path.join(ROOT, 'public', 'cp-demo.js'), 'application/javascript; charset=utf-8');
    }
    if (pathname === '/watch/embed.js') {
      return staticFile(res, path.join(ROOT, 'public', 'embed.js'), 'application/javascript; charset=utf-8');
    }
    if (pathname.startsWith('/watch/assets/')) {
      const relative = pathname.slice('/watch/assets/'.length);
      if (relative.includes('..')) return send(res, 400, 'Invalid asset path');
      const contentType = relative.endsWith('.css')
        ? 'text/css; charset=utf-8'
        : relative.endsWith('.js')
          ? 'application/javascript; charset=utf-8'
          : relative.endsWith('.svg')
            ? 'image/svg+xml'
            : 'application/octet-stream';
      return staticFile(res, path.join(ROOT, 'public', 'watch', 'assets', relative), contentType);
    }
    if (pathname === '/watch/demo/play') {
      const videoId = requestUrl.searchParams.get('v') || '';
      const token = requestUrl.searchParams.get('tk') || '';
      const theme = requestUrl.searchParams.get('theme') || 'vimeo';
      const color = requestUrl.searchParams.get('color') || 'b0ff00';
      const quality = requestUrl.searchParams.get('q') || 'hq';
      const showLogo = requestUrl.searchParams.get('logo') !== '0';
      if (!VIDEO_ID.test(videoId) || !THEMES.has(theme) || !/^[0-9a-f]{6}$/i.test(color) || !/^(?:max|hq)$/.test(quality)) {
        return send(res, 400, errorPlayer('bad', 'Invalid preview parameters'), 'text/html; charset=utf-8');
      }
      if (!validToken(token, videoId)) {
        return send(res, 410, errorPlayer('expired', 'This preview token has expired'), 'text/html; charset=utf-8');
      }
      return send(res, 200, playerHtml({ videoId, playerId: 'demo', token, theme, color, preview: true, baseUrl: requestUrl.origin, showLogo }), 'text/html; charset=utf-8');
    }
    const videoMatch = pathname.match(/^\/watch\/video\/([^/]+)$/);
    if (videoMatch && UUID.test(videoMatch[1])) {
      return send(res, 200, playerHtml({ videoId: WALKTHROUGH_VIDEO_ID, playerId: videoMatch[1], theme: 'vimeo', color: 'b0ff00', preview: false, baseUrl: requestUrl.origin }), 'text/html; charset=utf-8');
    }
    return send(res, 404, 'Not found');
  }

  if (req.method === 'POST' && (pathname === '/watch/demo/token' || pathname === '/match/demo/token')) {
    let payload;
    try { payload = JSON.parse(await readBody(req)); } catch { return sendJson(res, 400, { error: 'invalid_json' }); }
    if (!payload || !VIDEO_ID.test(String(payload.v || ''))) return sendJson(res, 400, { error: 'invalid_video_id' });
    return sendJson(res, 200, createToken(String(payload.v)));
  }

  if (req.method === 'POST' && pathname === '/wp-admin/admin-ajax.php') {
    try { await readBody(req); } catch { return sendJson(res, 413, { success: false }); }
    return sendJson(res, 200, { success: true, data: {} });
  }

  if (req.method === 'POST' && pathname === '/watch/ajax/video_play') {
    try { await readBody(req); } catch { return sendJson(res, 413, { ok: false, error: 'body_too_large' }); }
    return sendJson(res, 200, { ok: true });
  }

  if (req.method === 'POST' && pathname === '/watch/video/progress.php') {
    try { await readBody(req); } catch { return send(res, 413, ''); }
    return send(res, 204, '');
  }

  return send(res, 404, 'Not found');
}

const server = http.createServer((req, res) => {
  handle(req, res).catch(error => {
    console.error(error);
    if (!res.headersSent) sendJson(res, 500, { error: 'internal_server_error' });
    else res.end();
  });
});

server.listen(PORT, HOST, () => {
  console.log('CustomPlayer local server running at http://' + HOST + ':' + PORT);
});
