import type { IncomingMessage, ServerResponse } from 'node:http';
import { sealAuthHeader } from './authSeal.ts';
import { getNextcloudConfig, type NextcloudServerConfig } from './nextcloudConfig.ts';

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

export interface NextcloudEntry {
  name: string;
  /** Path relative to the account's files root, e.g. "Videos/Movie.mp4". */
  path: string;
  /** Absolute WebDAV URL for the entry. */
  url: string;
  isDir: boolean;
  kind: 'video' | 'audio' | null;
  mimetype?: string;
  size?: number;
  modified?: string;
}

export interface NextcloudBrowseResponse {
  ok: boolean;
  path?: string;
  parent?: string | null;
  user?: string;
  serverUrl?: string;
  entries?: NextcloudEntry[];
  authKey?: string;
  error?: string;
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
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'");
}

function extractTag(block: string, tagName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[a-z0-9]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9]+:)?${tagName}>`,
    'i',
  );
  const match = block.match(regex);
  return match ? decodeXmlEntities(match[1].trim()) : undefined;
}

function normalizePath(rawPath: string): string {
  const segments = rawPath
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((segment) => segment.length > 0);

  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new Error('Invalid folder path');
    }
  }
  return segments.join('/');
}

function resolveRequestPath(rawPath: string, root: string): string {
  const requested = normalizePath(rawPath);
  if (!root) return requested;
  if (!requested) return root;
  if (requested === root || requested.startsWith(`${root}/`)) return requested;
  throw new Error('Path outside of the configured Nextcloud root');
}

function buildDavUrl(config: NextcloudServerConfig, path: string): string {
  const base = `${config.url}/remote.php/dav/files/${encodeURIComponent(config.user)}`;
  if (!path) return `${base}/`;
  const encoded = path
    .split('/')
    .map((segment) => encodeURIComponent(segment))
    .join('/');
  return `${base}/${encoded}/`;
}

function classify(mimetype: string | undefined, name: string): 'video' | 'audio' | null {
  const lower = (mimetype ?? '').toLowerCase();
  if (lower.startsWith('video/')) return 'video';
  if (lower.startsWith('audio/')) return 'audio';
  const ext = getExtension(name);
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio';
  return null;
}

const PROP_FIND_BODY =
  '<?xml version="1.0"?>' +
  '<d:propfind xmlns:d="DAV:"><d:prop>' +
  '<d:displayname/><d:resourcetype/><d:getcontenttype/>' +
  '<d:getcontentlength/><d:getlastmodified/>' +
  '</d:prop></d:propfind>';

export function parseNextcloudListing(
  xml: string,
  config: NextcloudServerConfig,
  requestedPath: string,
): NextcloudEntry[] {
  const prefix = `/remote.php/dav/files/${config.user}/`;
  const responseRegex =
    /<(?:[a-z0-9]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9]+:)?response>/gi;
  const entries: NextcloudEntry[] = [];
  let match: RegExpExecArray | null;

  while ((match = responseRegex.exec(xml)) !== null) {
    const block = match[1];
    const href = extractTag(block, 'href');
    if (!href) continue;

    let pathname: string;
    try {
      pathname = safeDecode(new URL(href, config.url).pathname);
    } catch {
      continue;
    }
    if (!pathname.startsWith(prefix)) continue;

    const relative = pathname.slice(prefix.length).replace(/\/+$/, '');
    if (relative === requestedPath) continue; // the listed folder itself

    const isDir = /<(?:[a-z0-9]+:)?collection\b/i.test(block);
    const mimetype = extractTag(block, 'getcontenttype') || undefined;
    const lengthRaw = extractTag(block, 'getcontentlength');
    const size =
      lengthRaw && /^\d+$/.test(lengthRaw) ? Number(lengthRaw) : undefined;
    const modified = extractTag(block, 'getlastmodified') || undefined;
    const name =
      extractTag(block, 'displayname') ||
      safeDecode(relative.split('/').pop() ?? '');

    const kind = isDir ? null : classify(mimetype, name);
    if (!isDir && !kind) continue; // only playable files and folders

    const encodedPath = relative
      .split('/')
      .map((segment) => encodeURIComponent(segment))
      .join('/');

    entries.push({
      name,
      path: relative,
      url: `${config.url}/remote.php/dav/files/${encodeURIComponent(config.user)}/${encodedPath}`,
      isDir,
      kind,
      mimetype: isDir ? undefined : mimetype,
      size: isDir ? undefined : size,
      modified,
    });
  }

  return entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export async function handleNextcloudBrowseRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const config = getNextcloudConfig();
  if (!config) {
    sendJson(res, 400, {
      ok: false,
      error:
        'Nextcloud is not configured. Add NEXTCLOUD_URL, NEXTCLOUD_USER and NEXTCLOUD_APP_PASSWORD to the .env file and restart the dev server.',
    });
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  let path: string;
  try {
    path = resolveRequestPath(requestUrl.searchParams.get('path') ?? '', config.root);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid folder path.' });
    return;
  }

  const authHeader = `Basic ${Buffer.from(
    `${config.user}:${config.appPassword}`,
    'utf8',
  ).toString('base64')}`;

  const upstream = await fetch(buildDavUrl(config, path), {
    method: 'PROPFIND',
    headers: {
      Authorization: authHeader,
      Depth: '1',
      'Content-Type': 'application/xml; charset=utf-8',
      'X-Requested-With': 'XMLHttpRequest',
    },
    body: PROP_FIND_BODY,
    redirect: 'follow',
  }).catch(() => null);

  if (!upstream) {
    sendJson(res, 502, {
      ok: false,
      error: 'Could not reach Nextcloud. Check that the server is online and NEXTCLOUD_URL is correct.',
    });
    return;
  }

  if (upstream.status === 401 || upstream.status === 403) {
    sendJson(res, upstream.status, {
      ok: false,
      error:
        'Nextcloud rejected the stored credentials. Check NEXTCLOUD_USER and NEXTCLOUD_APP_PASSWORD.',
    });
    return;
  }

  if (upstream.status === 404) {
    sendJson(res, 404, { ok: false, error: 'That folder does not exist in Nextcloud.' });
    return;
  }

  if (!upstream.ok && upstream.status !== 207) {
    sendJson(res, 502, {
      ok: false,
      error: `Nextcloud responded with HTTP ${upstream.status} while listing the folder.`,
    });
    return;
  }

  const xml = await upstream.text();
  const entries = parseNextcloudListing(xml, config, path);

  sendJson(res, 200, {
    ok: true,
    path,
    parent: path ? path.split('/').slice(0, -1).join('/') : null,
    user: config.user,
    serverUrl: config.url,
    entries,
    authKey: sealAuthHeader(authHeader),
  } satisfies NextcloudBrowseResponse);
}
