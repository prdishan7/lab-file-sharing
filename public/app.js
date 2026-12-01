function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${(bytes / Math.pow(k, i)).toFixed(i === 0 ? 0 : 1)} ${sizes[i]}`;
}

function formatTime(iso) {
  const d = new Date(iso);
  return (
    d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) +
    ' · ' +
    d.toLocaleDateString([], { month: 'short', day: 'numeric' })
  );
}

function getFileCategory(filename) {
  const ext = (filename.split('.').pop() || '').toLowerCase();
  if (ext === 'pdf') return 'documents';
  if (['doc', 'docx', 'txt', 'md', 'rtf', 'ppt', 'pptx', 'xls', 'xlsx', 'csv'].includes(ext)) {
    return 'documents';
  }
  if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) return 'archives';
  if (['py', 'js', 'ts', 'html', 'css', 'java', 'c', 'cpp', 'cs', 'json', 'sql', 'sh'].includes(ext)) {
    return 'code';
  }
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'mkv', 'avi', 'mov', 'webm', 'mp3', 'wav'].includes(ext)) {
    return 'media';
  }
  return 'other';
}

function getExtBadge(filename) {
  const parts = filename.split('.');
  const ext = parts.length > 1 ? parts.pop().toLowerCase() : 'file';
  const label = ext.slice(0, 4).toUpperCase();
  let cls = '';
  if (ext === 'pdf') cls = 'ext-pdf';
  else if (['doc', 'docx', 'txt', 'md', 'ppt', 'pptx', 'xls', 'xlsx', 'csv'].includes(ext)) cls = 'ext-doc';
  else if (['zip', 'rar', '7z', 'tar', 'gz'].includes(ext)) cls = 'ext-zip';
  else if (['py', 'js', 'ts', 'html', 'css', 'java', 'c', 'cpp', 'cs', 'json', 'sql'].includes(ext)) cls = 'ext-code';
  else if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'mp4', 'mp3', 'webm', 'wav'].includes(ext)) cls = 'ext-media';
  return `<span class="ext-badge ${cls}">${escapeHtml(label)}</span>`;
}

function isPreviewable(mimeType, filename) {
  if (!mimeType) return false;
  if (mimeType.startsWith('image/') || mimeType === 'application/pdf' || mimeType.startsWith('text/')) {
    return true;
  }
  const ext = (filename.split('.').pop() || '').toLowerCase();
  return ['mp4', 'mp3', 'webm', 'ogg', 'wav'].includes(ext);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const ICONS = {
  download: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/><polyline points="7 10 12 15 17 10"/><line x1="12" y1="15" x2="12" y2="3"/></svg>`,
  trash: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="3 6 5 6 21 6"/><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/></svg>`,
  eye: `<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z"/><circle cx="12" cy="12" r="3"/></svg>`,
  inbox: `<svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"><polyline points="22 12 16 12 14 15 10 15 8 12 2 12"/><path d="M5.45 5.11L2 12v6a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-6l-3.45-6.89A2 2 0 0 0 16.76 4H7.24a2 2 0 0 0-1.79 1.11z"/></svg>`,
};
