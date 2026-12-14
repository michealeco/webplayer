import type { MediaItem, MediaKind, MediaSourceKind } from '../types/media';

const AUDIO_EXTENSIONS = new Set([
  'mp3',
  'wav',
  'ogg',
  'oga',
  'opus',
  'flac',
  'aac',
  'm4a',
  'weba',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4',
  'm4v',
  'webm',
  'mkv',
  'mov',
  'avi',
  'ogv',
  'ts',
  'm3u8',
]);

export function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '0:00';
  const totalSeconds = Math.floor(seconds);
  const hrs = Math.floor(totalSeconds / 3600);
  const mins = Math.floor((totalSeconds % 3600) / 60);
  const secs = totalSeconds % 60;
  if (hrs > 0) {
    return `${hrs}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }
  return `${mins}:${String(secs).padStart(2, '0')}`;
}

export function formatBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes <= 0) return '';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = bytes;
  let idx = 0;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 10 || idx === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[idx]}`;
}

export function getExtensionFromUrl(urlOrName: string): string {
  const cleaned = urlOrName.split(/[?#]/)[0];
  const lastDot = cleaned.lastIndexOf('.');
  if (lastDot === -1) return '';
  return cleaned.slice(lastDot + 1).toLowerCase();
}

export function detectMediaKind(
  urlOrName: string,
  mimetype?: string,
): MediaKind {
  if (mimetype) {
    const lower = mimetype.toLowerCase();
    if (lower.startsWith('audio/')) return 'audio';
    if (lower.startsWith('video/')) return 'video';
  }
  const ext = getExtensionFromUrl(urlOrName);
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  return 'video';
}

export function isHlsUrl(url: string, mimetype?: string): boolean {
  if (mimetype) {
    const lower = mimetype.toLowerCase();
    if (
      lower.includes('mpegurl') ||
      lower.includes('application/vnd.apple.mpegurl') ||
      lower.includes('application/x-mpegurl')
    ) {
      return true;
    }
  }
  return getExtensionFromUrl(url) === 'm3u8';
}

export function isGofileShareUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      (parsed.hostname === 'gofile.io' || parsed.hostname.endsWith('.gofile.io')) &&
      /^\/d\/[A-Za-z0-9_-]+/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function extractGofileContentId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (
      parsed.hostname !== 'gofile.io' &&
      !parsed.hostname.endsWith('.gofile.io')
    ) {
      return null;
    }
    const match = parsed.pathname.match(/^\/d\/([A-Za-z0-9_-]+)/);
    return match ? match[1] : null;
  } catch {
    return null;
  }
}

export function isNextcloudShareUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl.trim());
    return (
      (parsed.protocol === 'http:' || parsed.protocol === 'https:') &&
      /(?:\/index\.php)?\/s\/[A-Za-z0-9_-]+\/?$/.test(parsed.pathname)
    );
  } catch {
    return false;
  }
}

export function extractFilenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const segments = parsed.pathname.split('/').filter(Boolean);
    const last = segments[segments.length - 1];
    return last ? decodeURIComponent(last) : parsed.hostname;
  } catch {
    return rawUrl;
  }
}

export function buildPlayableUrl(
  item: Pick<MediaItem, 'url' | 'sourceKind' | 'useProxy' | 'gofileToken' | 'authKey' | 'cacheStreamUrl'>,
): string {
  if (item.cacheStreamUrl) {
    return item.cacheStreamUrl;
  }
  if (item.sourceKind === 'local' || !item.useProxy) {
    return item.url;
  }
  const params = new URLSearchParams({ url: item.url });
  if (item.gofileToken) {
    params.set('token', item.gofileToken);
  }
  if (item.authKey) {
    params.set('authKey', item.authKey);
  }
  return `/api/stream?${params.toString()}`;
}

export function parseSrtToVtt(srtText: string): string {
  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  const blocks = normalized.split(/\n{2,}/);
  const vttLines: string[] = ['WEBVTT', ''];

  for (const block of blocks) {
    const lines = block.split('\n');
    if (lines.length === 0) continue;

    let timeLineIndex = 0;
    if (/^\d+$/.test(lines[0].trim()) && lines.length > 1) {
      timeLineIndex = 1;
    }

    const timeLine = lines[timeLineIndex];
    if (!timeLine || !timeLine.includes('-->')) continue;

    const convertedTime = timeLine.replace(/(\d{2}:\d{2}:\d{2}),(\d{3})/g, '$1.$2');
    vttLines.push(convertedTime);
    for (let i = timeLineIndex + 1; i < lines.length; i += 1) {
      vttLines.push(lines[i]);
    }
    vttLines.push('');
  }

  return vttLines.join('\n');
}

export function detectSourceKind(url: string, mimetype?: string): MediaSourceKind {
  if (url.startsWith('blob:') || url.startsWith('data:')) return 'local';
  if (isHlsUrl(url, mimetype)) return 'hls';
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'gofile.io' || host.endsWith('.gofile.io')) {
      return 'gofile';
    }
    if (
      /(?:\/index\.php)?\/s\/[A-Za-z0-9_-]+/.test(parsed.pathname) ||
      parsed.pathname.includes('/public.php/webdav')
    ) {
      return 'nextcloud';
    }
  } catch {
    // ignore invalid URL
  }
  return 'direct';
}

export function createId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
