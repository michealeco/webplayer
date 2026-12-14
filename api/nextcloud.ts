import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';

interface NextcloudServerConfig {
  url: string;
  user: string;
  appPassword: string;
  root: string;
}

function getNextcloudConfig(): NextcloudServerConfig | null {
  const url = process.env.NEXTCLOUD_URL?.trim();
  const user = process.env.NEXTCLOUD_USER?.trim();
  const appPassword =
    process.env.NEXTCLOUD_APP_PASSWORD?.trim() ||
    process.env.NEXTCLOUD_PASSWORD?.trim();

  if (!url || !user || !appPassword) return null;

  return {
    url: url.replace(/\/+$/, ''),
    user,
    appPassword,
    root: '',
  };
}

const PROXY_SECRET = process.env.PROXY_SECRET || '';
const ENC_KEY = crypto
  .createHash('sha256')
  .update(PROXY_SECRET || 'fallback-key-change-in-production')
  .digest();

function sealAuthHeader(authHeader: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', ENC_KEY, iv);
  const encrypted = Buffer.concat([cipher.update(authHeader, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return 'v1.' + iv.toString('base64url') + '.' + encrypted.toString('base64url') + '.' + tag.toString('base64url');
}

const AUDIO_EXTENSIONS = new Set([
  'mp3', 'wav', 'ogg', 'oga', 'opus', 'flac', 'aac', 'm4a', 'weba',
]);

const VIDEO_EXTENSIONS = new Set([
  'mp4', 'm4v', 'webm', 'mkv', 'mov', 'avi', 'ogv', 'ts', 'm3u8',
]);

interface NextcloudEntry {
  name: string;
  path: string;
  url: string;
  isDir: boolean;
  kind: 'video' | 'audio' | null;
  mimetype?: string;
  size?: number;
  modified?: string;
}



function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function getExtension(nameOrPath: string): string {
  const clean = nameOrPath.split(/[?#]/)[0];
  const idx = clean.lastIndexOf('.');
  return idx === -1 ? '' : clean.slice(idx + 1).toLowerCase();
}

function safeDecode(value: string): string {
  try { return decodeURIComponent(value); } catch { return value; }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

const PROP_FIND_BODY = `<?xml version="1.0" encoding="utf-8"?>
<D:propfind xmlns:D="DAV:" xmlns:OC="http://owncloud.org/ns">
  <D:prop>
    <D:resourcetype />
    <D:getcontentlength />
    <D:getcontenttype />
    <D:getetag />
    <D:getlastmodified />
    <OC:fileid />
  </D:prop>
</D:propfind>`;

function buildDavUrl(baseUrl: string, user: string, relativePath: string): string {
  const root = baseUrl.replace(/\/+$/, '');
  const encoded = relativePath
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
  return `${root}/remote.php/dav/files/${encodeURIComponent(user)}/${encoded}`;
}

function isInsideRoot(requestedPath: string): boolean {
  const normalized = requestedPath.replace(/\\/g, '/');
  return !normalized.startsWith('..') && !normalized.includes('../');
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const config = getNextcloudConfig();
  if (!config) {
    sendJson(res, 200, { ok: false, error: 'Nextcloud not configured' });
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const rawPath = requestUrl.searchParams.get('path') ?? '';
  const relativePath = safeDecode(rawPath);

  if (!isInsideRoot(relativePath)) {
    sendJson(res, 400, { ok: false, error: 'Invalid path' });
    return;
  }

  const davUrl = buildDavUrl(config.url, config.user, relativePath);
  const authHeader = 'Basic ' + Buffer.from(`${config.user}:${config.appPassword}`).toString('base64');
  const sealedAuth = sealAuthHeader(authHeader);

  let response: Response;
  try {
    response = await fetch(davUrl, {
      method: 'PROPFIND',
      headers: {
        Authorization: authHeader,
        Depth: '1',
        'Content-Type': 'application/xml',
      },
      body: PROP_FIND_BODY,
    });
  } catch {
    sendJson(res, 502, { ok: false, error: 'Failed to reach Nextcloud' });
    return;
  }

  if (!response.ok) {
    sendJson(res, response.status, { ok: false, error: `Nextcloud error: ${response.statusText}` });
    return;
  }

  const xmlText = await response.text();
  const entries: NextcloudEntry[] = [];

  // Simple XML parsing for PROPFIND response
  const multistatusMatch = xmlText.match(/<d:multistatus[^>]*>([\s\S]*)<\/d:multistatus>/i);
  if (!multistatusMatch) {
    sendJson(res, 200, { ok: true, path: relativePath, parent: null, entries: [], authKey: sealedAuth, user: config.user, serverUrl: config.url });
    return;
  }

  const responseBlocks = multistatusMatch[1].split(/<d:response>/i).slice(1);

  for (const block of responseBlocks) {
    const hrefMatch = block.match(/<d:href>([^<]+)<\/d:href>/i);
    if (!hrefMatch) continue;

    let href = decodeXmlEntities(hrefMatch[1]);
    const prefix = `/remote.php/dav/files/${config.user}/`;
    const idx = href.indexOf(prefix);
    if (idx === -1) continue;
    const entryPath = href.slice(idx + prefix.length);
    if (!entryPath || entryPath === relativePath) continue;

    const isDir = /<d:resourcetype[^>]*><d:collection\/>/i.test(block);
    const name = entryPath.split('/').pop() || entryPath;

    let size: number | undefined;
    const sizeMatch = block.match(/<d:getcontentlength>([^<]+)<\/d:getcontentlength>/i);
    if (sizeMatch) size = parseInt(sizeMatch[1], 10);

    let mimetype: string | undefined;
    const typeMatch = block.match(/<d:getcontenttype>([^<]+)<\/d:getcontenttype>/i);
    if (typeMatch) mimetype = typeMatch[1];

    let modified: string | undefined;
    const modMatch = block.match(/<d:getlastmodified>([^<]+)<\/d:getlastmodified>/i);
    if (modMatch) modified = modMatch[1];

    let kind: 'video' | 'audio' | null = null;
    if (!isDir) {
      const ext = getExtension(name);
      if (VIDEO_EXTENSIONS.has(ext)) kind = 'video';
      else if (AUDIO_EXTENSIONS.has(ext)) kind = 'audio';
    }

    entries.push({
      name,
      path: entryPath,
      url: buildDavUrl(config.url, config.user, entryPath),
      isDir,
      kind,
      mimetype,
      size,
      modified,
    });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  const parent = relativePath
    ? relativePath.split('/').slice(0, -1).join('/')
    : null;

  sendJson(res, 200, {
    ok: true,
    path: relativePath,
    parent,
    entries,
    authKey: sealedAuth,
    user: config.user,
    serverUrl: config.url,
  });
}