const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { URL } = require('url');
const { Transform } = require('stream');

const PORT = parseInt(process.env.PORT || '7777', 10);
const MAX_CONCURRENT_DOWNLOADS = parseInt(process.env.MAX_CONCURRENT_DOWNLOADS || '4', 10);
const MAX_TOTAL_DOWNLOAD_BPS = parseInt(process.env.MAX_TOTAL_DOWNLOAD_BPS || String(10 * 1000 * 1000), 10); // 80 Mbps = 10 MB/s total
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const SHARED_DIR = path.join(ROOT_DIR, 'shared_files');
const META_FILE = path.join(ROOT_DIR, 'metadata.json');
const SETTINGS_FILE = path.join(ROOT_DIR, 'settings.json');

if (!fs.existsSync(SHARED_DIR)) {
  fs.mkdirSync(SHARED_DIR, { recursive: true });
}

let sharingActive = true;
function loadSettings() {
  try {
    if (fs.existsSync(SETTINGS_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
      if (typeof parsed.sharingActive === 'boolean') {
        sharingActive = parsed.sharingActive;
      }
    }
  } catch {}
}
function saveSettings() {
  fs.promises
    .writeFile(SETTINGS_FILE, JSON.stringify({ sharingActive }, null, 2), 'utf8')
    .catch(() => {});
}
loadSettings();

// Load or initialize metadata
let filesMeta = [];
function loadMetadata() {
  try {
    if (fs.existsSync(META_FILE)) {
      const raw = fs.readFileSync(META_FILE, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        // Keep only entries whose file still exists on disk
        filesMeta = parsed.filter((item) =>
          fs.existsSync(path.join(SHARED_DIR, item.storedName))
        );
      }
    }
  } catch (err) {
    console.error('Failed to load metadata:', err.message);
    filesMeta = [];
  }
}

let saveTimer = null;
function saveMetadata() {
  if (saveTimer) return;
  saveTimer = setTimeout(() => {
    saveTimer = null;
    fs.promises.writeFile(META_FILE, JSON.stringify(filesMeta, null, 2), 'utf8').catch((err) => {
      console.error('Failed to save metadata:', err.message);
    });
  }, 400);
}

loadMetadata();

// SSE clients for real-time updates
const sseClients = new Set();
function broadcastEvent(event, data = {}) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function isVirtualOrVpnAdapter(name, address) {
  const lower = name.toLowerCase();
  if (
    lower.includes('default switch') ||
    lower.includes('wsl') ||
    lower.includes('virtualbox') ||
    lower.includes('vmware') ||
    lower.includes('tailscale') ||
    lower.includes('zerotier') ||
    lower.includes('loopback')
  ) {
    return true;
  }
  // Tailscale / CGNAT 100.64.0.0/10, VirtualBox host-only 192.168.56.x
  if (address.startsWith('192.168.56.')) return true;
  const parts = address.split('.').map(Number);
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return true;
  return false;
}

function getLanUrls() {
  const interfaces = os.networkInterfaces();
  const primary = [];
  const fallback = [];
  for (const name of Object.keys(interfaces)) {
    for (const iface of interfaces[name]) {
      if (iface.family === 'IPv4' && !iface.internal) {
        const url = `http://${iface.address}:${PORT}`;
        if (isVirtualOrVpnAdapter(name, iface.address)) {
          fallback.push(url);
        } else {
          primary.push(url);
        }
      }
    }
  }
  return primary.length > 0 ? primary : fallback;
}

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/csv; charset=utf-8',
  '.zip': 'application/zip',
  '.mp4': 'video/mp4',
  '.mp3': 'audio/mpeg',
};

function getMimeType(filename) {
  const ext = path.extname(filename).toLowerCase();
  return MIME_TYPES[ext] || 'application/octet-stream';
}

function sendJson(res, status, data, extraHeaders = {}) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    ...extraHeaders,
  });
  res.end(body);
}

function sanitizeFilename(name) {
  const base = path.basename(name || 'file').replace(/[\r\n\0<>:"/\\|?*]/g, '_').trim();
  return base || 'file';
}

function serveStatic(res, filePath) {
  if (!fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found');
    return;
  }
  const stat = fs.statSync(filePath);
  res.writeHead(200, {
    'Content-Type': getMimeType(filePath),
    'Content-Length': stat.size,
  });
  fs.createReadStream(filePath).pipe(res);
}

// Concurrency limiter + per-stream throttle so bulk student downloads don't saturate Wi-Fi/NIC
let activeDownloads = 0;
const downloadQueue = [];

function acquireDownloadSlot(res) {
  if (activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    activeDownloads++;
    return Promise.resolve(true);
  }
  return new Promise((resolve) => {
    const entry = { resolve, cancelled: false };
    res.on('close', () => {
      if (!entry.cancelled) {
        entry.cancelled = true;
        resolve(false);
      }
    });
    downloadQueue.push(entry);
  });
}

function releaseDownloadSlot() {
  activeDownloads = Math.max(0, activeDownloads - 1);
  while (downloadQueue.length > 0 && activeDownloads < MAX_CONCURRENT_DOWNLOADS) {
    const next = downloadQueue.shift();
    if (!next.cancelled) {
      activeDownloads++;
      next.resolve(true);
    }
  }
}

// Shared 80 Mbps (10 MB/s) token-bucket rate limiter across all active downloads
let bucketTokens = MAX_TOTAL_DOWNLOAD_BPS;
let lastRefill = Date.now();
const tokenWaiters = [];

function refillTokens() {
  const now = Date.now();
  const elapsedMs = now - lastRefill;
  if (elapsedMs > 0) {
    bucketTokens = Math.min(
      MAX_TOTAL_DOWNLOAD_BPS,
      bucketTokens + (elapsedMs / 1000) * MAX_TOTAL_DOWNLOAD_BPS
    );
    lastRefill = now;
  }
}

setInterval(() => {
  if (tokenWaiters.length === 0) return;
  refillTokens();
  while (tokenWaiters.length > 0 && bucketTokens > 0) {
    const waiter = tokenWaiters[0];
    if (bucketTokens >= waiter.needed) {
      bucketTokens -= waiter.needed;
      tokenWaiters.shift();
      waiter.cb();
    } else {
      break;
    }
  }
}, 25).unref();

function createThrottleStream() {
  return new Transform({
    transform(chunk, _enc, cb) {
      refillTokens();
      if (bucketTokens >= chunk.length) {
        bucketTokens -= chunk.length;
        cb(null, chunk);
      } else {
        tokenWaiters.push({ needed: chunk.length, cb: () => cb(null, chunk) });
      }
    },
  });
}

function streamFileToResponse(req, res, fullPath, opts = {}) {
  let released = false;
  const cleanup = () => {
    if (!released) {
      released = true;
      releaseDownloadSlot();
    }
    readStream.destroy();
    throttle.destroy();
  };

  const readStream = fs.createReadStream(fullPath, opts);
  const throttle = createThrottleStream();

  readStream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
    }
    res.end();
    cleanup();
  });

  res.on('close', cleanup);
  res.on('finish', cleanup);

  readStream.pipe(throttle).pipe(res);
}

async function serveSharedFile(req, res, fileId, inline = false) {
  if (!sharingActive && !isLocalhost(req)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('File sharing is currently paused by the teacher.');
    return;
  }
  const entry = filesMeta.find((f) => f.id === fileId);
  if (!entry) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('File not found');
    return;
  }
  const fullPath = path.join(SHARED_DIR, entry.storedName);
  if (!fs.existsSync(fullPath)) {
    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('File missing on disk');
    return;
  }

  const granted = await acquireDownloadSlot(res);
  if (!granted || res.writableEnded) return;

  const stat = fs.statSync(fullPath);
  const dispositionType = inline ? 'inline' : 'attachment';
  const asciiFallback = entry.originalName.replace(/[^\x20-\x7E]/g, '_').replace(/"/g, '\\"');
  const encodedName = encodeURIComponent(entry.originalName);

  // Support Range requests for large files / video seeking
  const range = req.headers.range;
  if (range) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(range);
    if (match) {
      const start = match[1] ? parseInt(match[1], 10) : 0;
      const end = match[2] ? parseInt(match[2], 10) : stat.size - 1;
      if (start >= stat.size || end >= stat.size || start > end) {
        releaseDownloadSlot();
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        res.end();
        return;
      }
      if (!inline && start === 0) {
        entry.downloads = (entry.downloads || 0) + 1;
        saveMetadata();
        broadcastEvent('download-count', { id: entry.id, downloads: entry.downloads });
      }
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${stat.size}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': end - start + 1,
        'Content-Type': entry.mimeType || getMimeType(entry.originalName),
        'Content-Disposition': `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
      });
      streamFileToResponse(req, res, fullPath, { start, end });
      return;
    }
  }

  // Increment download count on full attachment download without triggering student /api/files refetch
  if (!inline) {
    entry.downloads = (entry.downloads || 0) + 1;
    saveMetadata();
    broadcastEvent('download-count', { id: entry.id, downloads: entry.downloads });
  }

  res.writeHead(200, {
    'Content-Type': entry.mimeType || getMimeType(entry.originalName),
    'Content-Length': stat.size,
    'Accept-Ranges': 'bytes',
    'Content-Disposition': `${dispositionType}; filename="${asciiFallback}"; filename*=UTF-8''${encodedName}`,
  });
  streamFileToResponse(req, res, fullPath);
}

function isLocalhost(req) {
  const addr = req.socket?.remoteAddress || '';
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;

  // Static pages
  if (req.method === 'GET' && pathname === '/') {
    return serveStatic(res, path.join(PUBLIC_DIR, 'index.html'));
  }
  if (req.method === 'GET' && (pathname === '/teacher' || pathname === '/teacher.html')) {
    if (!isLocalhost(req)) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    return serveStatic(res, path.join(PUBLIC_DIR, 'teacher.html'));
  }
  if (req.method === 'GET' && pathname.startsWith('/public/')) {
    const rel = path.normalize(pathname.slice('/public/'.length)).replace(/^(\.\.[/\\])+/, '');
    if (rel === 'teacher.html' && !isLocalhost(req)) {
      res.writeHead(302, { Location: '/' });
      res.end();
      return;
    }
    return serveStatic(res, path.join(PUBLIC_DIR, rel));
  }

  // SSE endpoint for live file list updates
  if (req.method === 'GET' && pathname === '/api/events') {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
    });
    res.write('event: connected\ndata: {}\n\n');
    sseClients.add(res);
    req.on('close', () => sseClients.delete(res));
    return;
  }

  // Server info (LAN URLs, etc.) - host only
  if (req.method === 'GET' && pathname === '/api/info') {
    if (!isLocalhost(req)) {
      return sendJson(res, 403, { error: 'Teacher host only' });
    }
    return sendJson(res, 200, {
      port: PORT,
      lanUrls: getLanUrls(),
      hostname: os.hostname(),
      sharingActive,
    });
  }

  // Toggle or set sharing state (host PC only)
  if (req.method === 'POST' && pathname === '/api/sharing') {
    if (!isLocalhost(req)) {
      return sendJson(res, 403, { error: 'Only the teacher host PC can change sharing state' });
    }
    let body = '';
    req.on('data', (chunk) => {
      if (body.length < 1024) body += chunk.toString('utf8');
    });
    req.on('end', () => {
      try {
        const parsed = body ? JSON.parse(body) : {};
        sharingActive = typeof parsed.active === 'boolean' ? parsed.active : !sharingActive;
      } catch {
        sharingActive = !sharingActive;
      }
      saveSettings();
      broadcastEvent('files-updated', { reason: 'sharing', sharingActive });
      sendJson(res, 200, { sharingActive });
    });
    return;
  }

  // List shared files
  if (req.method === 'GET' && pathname === '/api/files') {
    if (!sharingActive && !isLocalhost(req)) {
      return sendJson(res, 200, { files: [], sharingActive: false });
    }
    const sorted = [...filesMeta].sort(
      (a, b) => new Date(b.uploadedAt) - new Date(a.uploadedAt)
    );
    return sendJson(res, 200, { files: sorted, sharingActive });
  }

  // Streamed file upload (host PC only)
  if (req.method === 'POST' && pathname === '/api/upload') {
    if (!isLocalhost(req)) {
      return sendJson(res, 403, { error: 'Only the teacher host PC can upload files' });
    }
    const rawName = req.headers['x-file-name'];
    if (!rawName) {
      return sendJson(res, 400, { error: 'Missing X-File-Name header' });
    }

    let originalName;
    try {
      originalName = sanitizeFilename(decodeURIComponent(rawName));
    } catch {
      originalName = sanitizeFilename(rawName);
    }

    let note = '';
    if (req.headers['x-file-note']) {
      try {
        note = decodeURIComponent(req.headers['x-file-note']).slice(0, 200);
      } catch {
        note = String(req.headers['x-file-note']).slice(0, 200);
      }
    }

    const id = crypto.randomBytes(8).toString('hex');
    const storedName = `${id}_${originalName}`;
    const destPath = path.join(SHARED_DIR, storedName);
    const writeStream = fs.createWriteStream(destPath);
    let bytesWritten = 0;

    req.on('data', (chunk) => {
      bytesWritten += chunk.length;
    });

    req.pipe(writeStream);

    writeStream.on('finish', () => {
      const entry = {
        id,
        originalName,
        storedName,
        size: bytesWritten,
        mimeType: getMimeType(originalName),
        note,
        uploadedAt: new Date().toISOString(),
        downloads: 0,
      };
      filesMeta.push(entry);
      saveMetadata();
      broadcastEvent('files-updated', { reason: 'upload', file: entry });
      sendJson(res, 201, { file: entry });
    });

    const onError = (err) => {
      writeStream.destroy();
      fs.unlink(destPath, () => {});
      if (!res.headersSent) {
        sendJson(res, 500, { error: err.message || 'Upload failed' });
      }
    };

    req.on('error', onError);
    writeStream.on('error', onError);
    return;
  }

  // Delete single file (host PC only)
  if (req.method === 'DELETE' && pathname.startsWith('/api/files/')) {
    if (!isLocalhost(req)) {
      return sendJson(res, 403, { error: 'Only the teacher host PC can delete files' });
    }
    const id = pathname.slice('/api/files/'.length);
    const idx = filesMeta.findIndex((f) => f.id === id);
    if (idx === -1) {
      return sendJson(res, 404, { error: 'File not found' });
    }
    const [removed] = filesMeta.splice(idx, 1);
    const fullPath = path.join(SHARED_DIR, removed.storedName);
    fs.unlink(fullPath, () => {});
    saveMetadata();
    broadcastEvent('files-updated', { reason: 'delete', id });
    return sendJson(res, 200, { ok: true });
  }

  // Clear all files (host PC only)
  if (req.method === 'DELETE' && pathname === '/api/files') {
    if (!isLocalhost(req)) {
      return sendJson(res, 403, { error: 'Only the teacher host PC can delete files' });
    }
    for (const f of filesMeta) {
      fs.unlink(path.join(SHARED_DIR, f.storedName), () => {});
    }
    filesMeta = [];
    saveMetadata();
    broadcastEvent('files-updated', { reason: 'clear' });
    return sendJson(res, 200, { ok: true });
  }

  // Download or preview file
  if (req.method === 'GET' && pathname.startsWith('/download/')) {
    const id = pathname.slice('/download/'.length);
    return serveSharedFile(req, res, id, false);
  }
  if (req.method === 'GET' && pathname.startsWith('/preview/')) {
    const id = pathname.slice('/preview/'.length);
    return serveSharedFile(req, res, id, true);
  }

  res.writeHead(404, { 'Content-Type': 'text/plain' });
  res.end('Not found');
});

server.listen(PORT, '0.0.0.0', () => {
  const lanUrls = getLanUrls();
  console.log('\n==================================================');
  console.log('  LAB FILE SHARING SERVER IS RUNNING');
  console.log('==================================================');
  console.log(`  Teacher Dashboard : http://localhost:${PORT}/teacher`);
  console.log('--------------------------------------------------');
  console.log('  Share this URL with Students:');
  if (lanUrls.length > 0) {
    lanUrls.forEach((u) => console.log(`    -> ${u}`));
  } else {
    console.log(`    -> http://localhost:${PORT}`);
  }
  console.log('==================================================\n');
});
