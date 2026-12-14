import crypto from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { Readable } from 'node:stream';
import type { Plugin } from 'vite';
import { sealAuthHeader, unsealAuthHeader } from './authSeal.ts';
import {
  getConfiguredGofileToken,
  isLocalMediaHostsAllowed,
} from './gofileConfig.ts';
import { handleNextcloudBrowseRequest } from './nextcloud.ts';
import { getNextcloudConfig } from './nextcloudConfig.ts';
import {
  handleLocalBrowseRequest,
  handleLocalStreamRequest,
} from './localfiles.ts';
import {
  handleCacheStreamRequest,
  handlePrepareRequest,
  handlePrepareStatusRequest,
  handleProbeRequest,
  shutdownAudioJobs,
} from './audioFix.ts';

export { sealAuthHeader, unsealAuthHeader };

interface CachedGuestAccount {
  token: string;
  fetchedAt: number;
}

interface ResolvedMediaItem {
  title: string;
  url: string;
  kind: 'video' | 'audio';
  sourceKind: 'direct' | 'gofile' | 'nextcloud' | 'hls';
  mimetype?: string;
  size?: number;
  useProxy: boolean;
  gofileToken?: string;
  authKey?: string;
  originalShareUrl?: string;
}

const GUEST_TOKEN_TTL_MS = 30 * 60 * 1000;
let cachedGuestAccount: CachedGuestAccount | null = null;
const VERCEL_MAX_CHUNK_BYTES = 2 * 1024 * 1024; // 2 MB keeps responses under Vercel's 4.5 MB limit

export function capRangeHeader(
  rangeHeader: string | undefined,
  maxChunkBytes: number = VERCEL_MAX_CHUNK_BYTES,
): string {
  if (!rangeHeader) {
    return `bytes=0-${maxChunkBytes - 1}`;
  }
  const match = rangeHeader.trim().match(/^bytes=(\d+)-(\d*)$/i);
  if (!match) return rangeHeader;
  const start = Number(match[1]);
  const rawEnd = match[2] ? Number(match[2]) : undefined;
  const maxEnd = start + maxChunkBytes - 1;
  const end = rawEnd !== undefined ? Math.min(rawEnd, maxEnd) : maxEnd;
  return `bytes=${start}-${Math.max(start, end)}`;
}

const MEDIA_EXTENSIONS = new Set([
  'mp4',
  'm4v',
  'webm',
  'mkv',
  'mov',
  'avi',
  'ogv',
  'mp3',
  'wav',
  'ogg',
  'oga',
  'opus',
  'flac',
  'aac',
  'm4a',
  'weba',
  'm3u8',
  'ts',
]);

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

export function validatePublicHttpUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are supported.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !isLocalMediaHostsAllowed() &&
    (host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host.endsWith('.local') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^fc00:|^fd00:|^fe80:/i.test(host))
  ) {
    throw new Error(
      'Private or loopback network URLs are blocked. Set ALLOW_LOCAL_MEDIA_HOSTS=true in .env for local/LAN servers.',
    );
  }

  return parsed;
}

export function extractGofileId(rawUrl: string): string | null {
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

export interface NextcloudShareInfo {
  baseUrl: string;
  shareToken: string;
}

export function extractNextcloudShare(rawUrl: string): NextcloudShareInfo | null {
  try {
    const parsed = new URL(rawUrl.trim());
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return null;
    }
    const match = parsed.pathname.match(
      /^(.*?)(?:\/index\.php)?\/s\/([A-Za-z0-9_-]+)(?:\/download)?\/?$/,
    );
    if (!match) return null;
    const prefix = match[1].replace(/\/$/, '');
    return {
      baseUrl: `${parsed.origin}${prefix}`,
      shareToken: match[2],
    };
  } catch {
    return null;
  }
}

function getExtension(nameOrUrl: string): string {
  const clean = nameOrUrl.split(/[?#]/)[0];
  const idx = clean.lastIndexOf('.');
  return idx === -1 ? '' : clean.slice(idx + 1).toLowerCase();
}

function inferKind(nameOrUrl: string, mimetype?: string): 'video' | 'audio' {
  if (mimetype) {
    const lower = mimetype.toLowerCase();
    if (lower.startsWith('audio/')) return 'audio';
    if (lower.startsWith('video/')) return 'video';
  }
  return AUDIO_EXTENSIONS.has(getExtension(nameOrUrl)) ? 'audio' : 'video';
}

function isMediaContentType(contentType: string, url: string): boolean {
  const lower = contentType.toLowerCase();
  if (
    lower.startsWith('video/') ||
    lower.startsWith('audio/') ||
    lower.includes('mpegurl')
  ) {
    return true;
  }
  if (lower.includes('application/octet-stream')) {
    return MEDIA_EXTENSIONS.has(getExtension(url));
  }
  return false;
}

function filenameFromDisposition(header: string | null): string | null {
  if (!header) return null;
  const utfMatch = header.match(/filename\*=UTF-8''([^;]+)/i);
  if (utfMatch) {
    try {
      return decodeURIComponent(utfMatch[1].trim());
    } catch {
      return utfMatch[1].trim();
    }
  }
  const plainMatch = header.match(/filename="?([^";]+)"?/i);
  return plainMatch ? plainMatch[1].trim() : null;
}

function filenameFromUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const parts = parsed.pathname.split('/').filter(Boolean);
    const last = parts[parts.length - 1];
    return last ? decodeURIComponent(last) : parsed.hostname;
  } catch {
    return rawUrl;
  }
}

async function getGofileGuestToken(): Promise<string> {
  if (
    cachedGuestAccount &&
    Date.now() - cachedGuestAccount.fetchedAt < GUEST_TOKEN_TTL_MS
  ) {
    return cachedGuestAccount.token;
  }

  const res = await fetch('https://api.gofile.io/accounts', {
    method: 'POST',
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WebPlayer/1.0',
      Accept: 'application/json',
    },
  });

  if (!res.ok) {
    throw new Error(`Gofile account creation failed (HTTP ${res.status}).`);
  }

  const json = (await res.json()) as {
    status?: string;
    data?: { token?: string };
  };

  if (json.status !== 'ok' || !json.data?.token) {
    throw new Error(
      `Gofile did not return a guest token (status: ${json.status ?? 'unknown'}).`,
    );
  }

  cachedGuestAccount = {
    token: json.data.token,
    fetchedAt: Date.now(),
  };

  return json.data.token;
}

interface GofileChild {
  id?: string;
  type?: string;
  name?: string;
  link?: string;
  directLink?: string;
  size?: number;
  mimetype?: string;
  children?: Record<string, GofileChild> | GofileChild[];
}

function collectGofileFiles(
  node: GofileChild,
  acc: GofileChild[],
): void {
  if (!node) return;
  if (node.type === 'file') {
    acc.push(node);
    return;
  }
  const children = node.children;
  if (!children) return;
  const list = Array.isArray(children) ? children : Object.values(children);
  for (const child of list) {
    collectGofileFiles(child, acc);
  }
}

async function resolveGofileShare(
  rawUrl: string,
  contentId: string,
  userToken?: string,
  password?: string,
): Promise<{
  ok: boolean;
  items?: ResolvedMediaItem[];
  error?: string;
  needsToken?: boolean;
  needsPassword?: boolean;
}> {
  const configuredToken = getConfiguredGofileToken();
  const explicitUserToken = userToken?.trim() || undefined;
  const isUsingServerToken = !explicitUserToken && Boolean(configuredToken);
  const token =
    explicitUserToken || configuredToken || (await getGofileGuestToken());

  const apiUrl = new URL(`https://api.gofile.io/contents/${encodeURIComponent(contentId)}`);
  if (password && password.trim()) {
    const hashed = crypto
      .createHash('sha256')
      .update(password.trim())
      .digest('hex');
    apiUrl.searchParams.set('password', hashed);
  }

  const res = await fetch(apiUrl.toString(), {
    headers: {
      Authorization: `Bearer ${token}`,
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) WebPlayer/1.0',
      Accept: 'application/json',
    },
  });

  const payload = (await res.json().catch(() => null)) as {
    status?: string;
    data?: GofileChild & { passwordStatus?: string };
  } | null;

  if (!payload) {
    return {
      ok: false,
      error: `Gofile returned an invalid response (HTTP ${res.status}).`,
    };
  }

  if (payload.status !== 'ok' || !payload.data) {
    const status = payload.status ?? `HTTP ${res.status}`;
    if (status.includes('passwordRequired') || status.includes('passwordWrong')) {
      return {
        ok: false,
        needsPassword: true,
        error:
          status.includes('passwordWrong')
            ? 'Incorrect folder password for this Gofile link.'
            : 'This Gofile link is password-protected. Enter the password below.',
      };
    }
    if (status.includes('notPremium') || res.status === 401 || res.status === 403) {
      const hasProvidedToken = Boolean(explicitUserToken || configuredToken);
      return {
        ok: false,
        needsToken: true,
        error: hasProvidedToken
          ? `Gofile returned ${status}: Gofile's /contents API requires a Gofile Premium API token to resolve /d/... share links. Either supply a Premium Gofile API token, or open the Gofile page in your browser, copy the direct file download URL (store*.gofile.io/download/...), and paste that direct URL here.`
          : `Gofile rejected the guest lookup (${status}). Paste a Gofile Premium API Token in Settings (or below), or paste the direct media download URL.`,
      };
    }
    return {
      ok: false,
      error: `Gofile lookup failed: ${status}`,
    };
  }

  if (
    payload.data.passwordStatus &&
    payload.data.passwordStatus !== 'passwordOk'
  ) {
    return {
      ok: false,
      needsPassword: true,
      error:
        payload.data.passwordStatus === 'passwordWrong'
          ? 'Incorrect folder password.'
          : 'This Gofile folder requires a password.',
    };
  }

  const allFiles: GofileChild[] = [];
  collectGofileFiles(payload.data, allFiles);

  const playable = allFiles.filter((file) => {
    const link = file.link || file.directLink;
    if (!link) return false;
    const name = file.name || link;
    const mime = file.mimetype || '';
    return (
      mime.startsWith('video/') ||
      mime.startsWith('audio/') ||
      MEDIA_EXTENSIONS.has(getExtension(name))
    );
  });

  if (playable.length === 0) {
    const names = allFiles
      .slice(0, 5)
      .map((f) => f.name)
      .filter(Boolean)
      .join(', ');
    return {
      ok: false,
      error:
        allFiles.length === 0
          ? 'No files were found in this Gofile link.'
          : `Found ${allFiles.length} file(s) (${names || 'unknown'}), but none appear to be playable video/audio files.`,
    };
  }

  const items: ResolvedMediaItem[] = playable.map((file) => {
    const directUrl = (file.link || file.directLink)!;
    const title = file.name || filenameFromUrl(directUrl);
    const kind = inferKind(title, file.mimetype);
    return {
      title,
      url: directUrl,
      kind,
      sourceKind: 'gofile',
      mimetype: file.mimetype,
      size: file.size,
      useProxy: true,
      gofileToken: isUsingServerToken ? undefined : token,
      originalShareUrl: rawUrl,
    };
  });

  return { ok: true, items };
}

function decodeXmlEntities(text: string): string {
  return text
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlTag(block: string, tagName: string): string | undefined {
  const regex = new RegExp(
    `<(?:[a-z0-9]+:)?${tagName}\\b[^>]*>([\\s\\S]*?)<\\/(?:[a-z0-9]+:)?${tagName}>`,
    'i',
  );
  const match = block.match(regex);
  return match ? decodeXmlEntities(match[1].trim()) : undefined;
}

export function parseNextcloudWebdavXml(
  xml: string,
  originUrl: string,
  shareUrl: string,
  authKey: string,
): ResolvedMediaItem[] {
  const origin = new URL(originUrl).origin;
  const responseRegex =
    /<(?:[a-z0-9]+:)?response\b[^>]*>([\s\S]*?)<\/(?:[a-z0-9]+:)?response>/gi;
  const items: ResolvedMediaItem[] = [];
  let match: RegExpExecArray | null;

  while ((match = responseRegex.exec(xml)) !== null) {
    const block = match[1];
    if (/<(?:[a-z0-9]+:)?collection\b/i.test(block)) {
      continue;
    }

    const href = extractXmlTag(block, 'href');
    if (!href) continue;

    const contentType = extractXmlTag(block, 'getcontenttype') || '';
    const lengthRaw = extractXmlTag(block, 'getcontentlength');
    const size = lengthRaw && /^\d+$/.test(lengthRaw) ? Number(lengthRaw) : undefined;

    const absoluteUrl = new URL(href, origin).toString();
    const title = filenameFromUrl(absoluteUrl);
    const isPlayable =
      contentType.toLowerCase().startsWith('video/') ||
      contentType.toLowerCase().startsWith('audio/') ||
      MEDIA_EXTENSIONS.has(getExtension(title));

    if (!isPlayable) continue;

    items.push({
      title,
      url: absoluteUrl,
      kind: inferKind(title, contentType),
      sourceKind: 'nextcloud',
      mimetype: contentType || undefined,
      size,
      useProxy: true,
      authKey,
      originalShareUrl: shareUrl,
    });
  }

  return items;
}

async function resolveNextcloudShare(
  rawUrl: string,
  share: NextcloudShareInfo,
  password?: string,
): Promise<{
  ok: boolean;
  items?: ResolvedMediaItem[];
  error?: string;
  needsPassword?: boolean;
}> {
  const basicCreds = Buffer.from(
    `${share.shareToken}:${password?.trim() ?? ''}`,
    'utf8',
  ).toString('base64');
  const authHeader = `Basic ${basicCreds}`;
  const webdavUrl = `${share.baseUrl}/public.php/webdav/`;

  const propfindRes = await fetch(webdavUrl, {
    method: 'PROPFIND',
    headers: {
      Authorization: authHeader,
      Depth: '1',
      'X-Requested-With': 'XMLHttpRequest',
      'Content-Type': 'application/xml; charset=utf-8',
    },
    redirect: 'follow',
  }).catch(() => null);

  if (propfindRes?.status === 401) {
    return {
      ok: false,
      needsPassword: true,
      error: password?.trim()
        ? 'Incorrect password for this Nextcloud share.'
        : 'This Nextcloud share is password-protected. Enter the share password below.',
    };
  }

  if (propfindRes && (propfindRes.status === 207 || propfindRes.ok)) {
    const xml = await propfindRes.text();
    const authKey = sealAuthHeader(authHeader);
    const items = parseNextcloudWebdavXml(xml, share.baseUrl, rawUrl, authKey);

    if (items.length > 0) {
      return { ok: true, items };
    }
  }

  // Fallback to direct /download endpoint for single-file shares
  const downloadUrl = new URL(`${share.baseUrl}/s/${share.shareToken}/download`);
  const fallback = await resolveGenericUrl(downloadUrl);
  if (fallback.ok && fallback.items) {
    return {
      ok: true,
      items: fallback.items.map((item) => ({
        ...item,
        sourceKind: 'nextcloud',
        originalShareUrl: rawUrl,
      })),
    };
  }

  return {
    ok: false,
    error:
      'Could not find playable video/audio files in this Nextcloud share link.',
  };
}

export function extractMediaUrlsFromHtml(html: string, baseUrl: string): string[] {
  const candidates = new Set<string>();

  const patterns = [
    /<meta[^>]+property=["']og:(?:video|audio)(?::(?:url|secure_url))?["'][^>]+content=["']([^"']+)["']/gi,
    /<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:(?:video|audio)(?::(?:url|secure_url))?["']/gi,
    /<(?:video|audio|source)[^>]+src=["']([^"']+)["']/gi,
    /["'](https?:\/\/[^"'\s<>]+\.(?:mp4|webm|m4v|mov|m3u8|mp3|m4a|ogg|flac|wav)(?:\?[^"'\s<>]*)?)["']/gi,
  ];

  for (const regex of patterns) {
    let match: RegExpExecArray | null;
    while ((match = regex.exec(html)) !== null) {
      const rawCandidate = match[1]?.replace(/&amp;/g, '&').trim();
      if (!rawCandidate || rawCandidate.startsWith('blob:')) continue;
      try {
        const resolved = new URL(rawCandidate, baseUrl).toString();
        validatePublicHttpUrl(resolved);
        candidates.add(resolved);
      } catch {
        // ignore invalid or private URLs
      }
    }
  }

  return Array.from(candidates);
}

async function resolveGenericUrl(
  parsedUrl: URL,
  userToken?: string,
): Promise<{
  ok: boolean;
  items?: ResolvedMediaItem[];
  error?: string;
}> {
  const headers: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `${parsedUrl.origin}/`,
  };
  const effectiveGofileToken = userToken?.trim() || getConfiguredGofileToken();
  if (effectiveGofileToken && parsedUrl.hostname.includes('gofile.io')) {
    headers.Cookie = `accountToken=${effectiveGofileToken}`;
  }

  let res = await fetch(parsedUrl.toString(), {
    method: 'HEAD',
    headers,
    redirect: 'follow',
  }).catch(() => null);

  if (!res || res.status === 405 || res.status === 501 || !res.ok) {
    res = await fetch(parsedUrl.toString(), {
      method: 'GET',
      headers: {
        ...headers,
        Range: 'bytes=0-65535',
      },
      redirect: 'follow',
    });
  }

  const finalUrl = res.url || parsedUrl.toString();
  const contentType = res.headers.get('content-type') || '';
  const contentDisposition = res.headers.get('content-disposition');
  const contentLengthHeader = res.headers.get('content-length');
  const contentRangeHeader = res.headers.get('content-range');

  let totalSize: number | undefined;
  if (contentRangeHeader) {
    const match = contentRangeHeader.match(/\/(\d+)$/);
    if (match) totalSize = Number(match[1]);
  } else if (contentLengthHeader) {
    const parsedSize = Number(contentLengthHeader);
    if (Number.isFinite(parsedSize)) totalSize = parsedSize;
  }

  if (
    isMediaContentType(contentType, finalUrl) ||
    MEDIA_EXTENSIONS.has(getExtension(finalUrl))
  ) {
    const title = filenameFromDisposition(contentDisposition) || filenameFromUrl(finalUrl);
    const isHls =
      contentType.toLowerCase().includes('mpegurl') ||
      getExtension(finalUrl) === 'm3u8';
    const isGofile = new URL(finalUrl).hostname.includes('gofile.io');

    return {
      ok: true,
      items: [
        {
          title,
          url: finalUrl,
          kind: inferKind(title, contentType),
          sourceKind: isHls ? 'hls' : isGofile ? 'gofile' : 'direct',
          mimetype: contentType || undefined,
          size: totalSize,
          useProxy: true,
          gofileToken: isGofile ? userToken?.trim() || undefined : undefined,
        },
      ],
    };
  }

  if (contentType.toLowerCase().includes('text/html')) {
    const textRes =
      res.status === 206 || res.bodyUsed
        ? await fetch(finalUrl, { headers, redirect: 'follow' })
        : res;
    const html = (await textRes.text()).slice(0, 512 * 1024);
    const foundUrls = extractMediaUrlsFromHtml(html, finalUrl);

    if (foundUrls.length > 0) {
      const items: ResolvedMediaItem[] = foundUrls.slice(0, 20).map((mediaUrl) => {
        const title = filenameFromUrl(mediaUrl);
        const isHls = getExtension(mediaUrl) === 'm3u8';
        return {
          title,
          url: mediaUrl,
          kind: inferKind(title),
          sourceKind: isHls ? 'hls' : 'direct',
          useProxy: true,
          originalShareUrl: finalUrl,
        };
      });
      return { ok: true, items };
    }

    return {
      ok: false,
      error:
        'This webpage did not expose a direct video/audio file in its HTML. Try pasting the direct media URL (.mp4, .webm, .m3u8, .mp3) or a Gofile share link.',
    };
  }

  // Fallback: let the user try direct/proxied playback anyway if extension/type is ambiguous
  const title = filenameFromDisposition(contentDisposition) || filenameFromUrl(finalUrl);
  return {
    ok: true,
    items: [
      {
        title,
        url: finalUrl,
        kind: inferKind(title, contentType),
        sourceKind: 'direct',
        mimetype: contentType || undefined,
        size: totalSize,
        useProxy: true,
      },
    ],
  };
}

export function rewriteM3u8Manifest(
  manifest: string,
  baseUrl: string,
  token?: string,
  authKey?: string,
): string {
  const lines = manifest.split(/\r?\n/);
  const proxify = (target: string): string => {
    const resolved = new URL(target, baseUrl).toString();
    const params = new URLSearchParams({ url: resolved });
    if (token) params.set('token', token);
    if (authKey) params.set('authKey', authKey);
    return `/api/stream?${params.toString()}`;
  };

  return lines
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        return line.replace(/URI="([^"]+)"/g, (_m, uri: string) => {
          try {
            return `URI="${proxify(uri)}"`;
          } catch {
            return `URI="${uri}"`;
          }
        });
      }
      try {
        return proxify(trimmed);
      } catch {
        return line;
      }
    })
    .join('\n');
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const preParsed = (req as IncomingMessage & { body?: unknown }).body;
  if (preParsed && typeof preParsed === 'object' && !Buffer.isBuffer(preParsed)) {
    return preParsed as Record<string, unknown>;
  }
  if (typeof preParsed === 'string') {
    return preParsed ? (JSON.parse(preParsed) as Record<string, unknown>) : {};
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.end(JSON.stringify(body));
}

export function handleConfigRequest(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (req.method !== 'GET') {
    sendJson(res, 405, { error: 'Method not allowed' });
    return;
  }
  const nextcloud = getNextcloudConfig();
  sendJson(res, 200, {
    hasNextcloud: nextcloud !== null,
    nextcloudUrl: nextcloud?.url ?? null,
    nextcloudUser: nextcloud?.user ?? null,
    nextcloudRoot: nextcloud?.root ?? null,
  });
}

export async function handleResolveRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  let body: Record<string, unknown>;
  try {
    body = await readJsonBody(req);
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid JSON body' });
    return;
  }

  const rawUrl = typeof body.url === 'string' ? body.url.trim() : '';
  const token = typeof body.token === 'string' ? body.token.trim() : undefined;
  const password =
    typeof body.password === 'string' ? body.password.trim() : undefined;

  if (!rawUrl) {
    sendJson(res, 400, { ok: false, error: 'Please provide a URL.' });
    return;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = validatePublicHttpUrl(rawUrl);
  } catch (err) {
    sendJson(res, 400, {
      ok: false,
      error: err instanceof Error ? err.message : 'Invalid URL',
    });
    return;
  }

  try {
    const gofileId = extractGofileId(rawUrl);
    if (gofileId) {
      const result = await resolveGofileShare(rawUrl, gofileId, token, password);
      sendJson(res, result.ok ? 200 : 422, result);
      return;
    }

    const ncShare = extractNextcloudShare(rawUrl);
    if (ncShare) {
      const result = await resolveNextcloudShare(rawUrl, ncShare, password);
      sendJson(res, result.ok ? 200 : 422, result);
      return;
    }

    const result = await resolveGenericUrl(parsedUrl, token);
    sendJson(res, result.ok ? 200 : 422, result);
  } catch (err) {
    sendJson(res, 502, {
      ok: false,
      error:
        err instanceof Error
          ? `Failed to resolve URL: ${err.message}`
          : 'Failed to resolve URL.',
    });
  }
}

export async function handleStreamRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const reqUrl = new URL(req.url || '/', 'http://localhost');
  const targetRaw = reqUrl.searchParams.get('url');
  const queryToken = reqUrl.searchParams.get('token')?.trim() || undefined;
  const authKey = reqUrl.searchParams.get('authKey')?.trim() || undefined;

  if (!targetRaw) {
    res.statusCode = 400;
    res.end('Missing url query parameter');
    return;
  }

  let targetUrl: URL;
  try {
    targetUrl = validatePublicHttpUrl(targetRaw);
  } catch (err) {
    res.statusCode = 400;
    res.end(err instanceof Error ? err.message : 'Invalid URL');
    return;
  }

  const token =
    queryToken ||
    (targetUrl.hostname.toLowerCase().includes('gofile.io')
      ? getConfiguredGofileToken()
      : undefined);

  const upstreamHeaders: Record<string, string> = {
    'User-Agent':
      'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    Referer: `${targetUrl.origin}/`,
  };

  const isVercelEnv = Boolean(process.env.VERCEL);
  const isM3u8Target = getExtension(targetUrl.toString()) === 'm3u8';

  if (req.method === 'GET' && isVercelEnv && !isM3u8Target) {
    upstreamHeaders.Range = capRangeHeader(req.headers.range);
  } else if (req.headers.range) {
    upstreamHeaders.Range = req.headers.range;
  }
  if (token) {
    upstreamHeaders.Cookie = `accountToken=${token}`;
  }
  if (authKey) {
    const storedAuth = unsealAuthHeader(authKey);
    if (storedAuth) {
      upstreamHeaders.Authorization = storedAuth;
    }
  }

  const controller = new AbortController();
  res.on('close', () => {
    controller.abort();
  });

  try {
    const upstream = await fetch(targetUrl.toString(), {
      method: req.method,
      headers: upstreamHeaders,
      redirect: 'follow',
      signal: controller.signal,
    });

    const contentType =
      upstream.headers.get('content-type') || 'application/octet-stream';
    const isM3u8 =
      contentType.toLowerCase().includes('mpegurl') ||
      getExtension(upstream.url || targetUrl.toString()) === 'm3u8';

    if (isM3u8 && req.method === 'GET' && upstream.ok) {
      const manifestText = await upstream.text();
      const rewritten = rewriteM3u8Manifest(
        manifestText,
        upstream.url || targetUrl.toString(),
        token,
        authKey,
      );
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.end(rewritten);
      return;
    }

    res.statusCode = upstream.status;
    res.setHeader('Content-Type', contentType);
    res.setHeader('Access-Control-Allow-Origin', '*');

    const passthroughHeaders = [
      'content-length',
      'content-range',
      'accept-ranges',
      'cache-control',
      'etag',
      'last-modified',
    ];
    for (const key of passthroughHeaders) {
      const value = upstream.headers.get(key);
      if (value) res.setHeader(key, value);
    }
    if (!upstream.headers.get('accept-ranges')) {
      res.setHeader('Accept-Ranges', 'bytes');
    }

    if (req.method === 'HEAD' || !upstream.body) {
      res.end();
      return;
    }

    const nodeStream = Readable.fromWeb(
      upstream.body as unknown as import('node:stream/web').ReadableStream,
    );
    nodeStream.on('error', () => {
      if (!res.writableEnded) res.end();
    });
    nodeStream.pipe(res);
  } catch (err) {
    if (controller.signal.aborted) return;
    res.statusCode = 502;
    res.end(err instanceof Error ? err.message : 'Upstream stream error');
  }
}

export function mediaProxyPlugin(): Plugin {
  const attachMiddleware = (
    middlewares: {
      use: (
        route: string,
        handler: (
          req: IncomingMessage,
          res: ServerResponse,
          next: () => void,
        ) => void,
      ) => void;
    },
  ) => {
    middlewares.use('/api/config', (req, res) => {
      handleConfigRequest(req, res);
    });
    middlewares.use('/api/stream', (req, res) => {
      void handleStreamRequest(req, res);
    });
    middlewares.use('/api/nextcloud', (req, res) => {
      void handleNextcloudBrowseRequest(req, res);
    });
    middlewares.use('/api/localfiles', (req, res) => {
      void handleLocalBrowseRequest(req, res);
    });
    middlewares.use('/api/localstream', (req, res) => {
      void handleLocalStreamRequest(req, res);
    });
    middlewares.use('/api/mediaprobe', (req, res) => {
      void handleProbeRequest(req, res);
    });
    middlewares.use('/api/prepare', (req, res) => {
      void handlePrepareRequest(req, res);
    });
    middlewares.use('/api/preparestatus', (req, res) => {
      void handlePrepareStatusRequest(req, res);
    });
    middlewares.use('/api/cachestream', (req, res) => {
      void handleCacheStreamRequest(req, res);
    });
  };

// Cleanup on process exit
if (typeof process !== 'undefined' && process.on) {
  const cleanup = () => {
    shutdownAudioJobs();
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
  process.on('exit', cleanup);
}

return {
  name: 'webplayer-media-proxy',
  configureServer(server) {
    attachMiddleware(server.middlewares);
  },
  configurePreviewServer(server) {
    attachMiddleware(server.middlewares);
  },
};
}
