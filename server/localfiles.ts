import { createReadStream, existsSync, type Stats } from 'node:fs';
import fs from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';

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

const CONTENT_TYPES: Record<string, string> = {
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mkv: 'video/x-matroska',
  mov: 'video/quicktime',
  avi: 'video/x-msvideo',
  ogv: 'video/ogg',
  ts: 'video/mp2t',
  m3u8: 'application/vnd.apple.mpegurl',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  oga: 'audio/ogg',
  opus: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  m4a: 'audio/mp4',
  weba: 'audio/webm',
};

export interface LocalEntry {
  name: string;
  path: string;
  url: string;
  isDir: boolean;
  kind: 'video' | 'audio' | null;
  mimetype?: string;
  size?: number;
  modified?: string;
}

export interface LocalBrowseResponse {
  ok: boolean;
  root?: string;
  path?: string;
  parent?: string | null;
  entries?: LocalEntry[];
  error?: string;
}

function getExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx === -1 ? '' : name.slice(idx + 1).toLowerCase();
}

export function getLocalMediaRoot(): string | null {
  const configured = process.env.LOCAL_MEDIA_ROOT?.trim();
  const root = configured || 'D:\\nextcloudfiles';
  return existsSync(root) ? path.resolve(root) : null;
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Resolves a browser-supplied relative path to an absolute one inside the
 * configured root, following symlinks to make sure the real target stays inside.
 */
async function resolveWithinRoot(
  root: string,
  requested: string,
): Promise<{ absolute: string; relative: string }> {
  const segments = requested
    .split(/[\\/]/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  for (const segment of segments) {
    if (segment === '.' || segment === '..') {
      throw new Error('Invalid path');
    }
  }

  const absolute = path.resolve(root, ...segments);
  if (!isInside(root, absolute)) throw new Error('Path outside of the media root');

  const realRoot = await fs.realpath(root);
  const realTarget = await fs.realpath(absolute);
  if (!isInside(realRoot, realTarget)) {
    throw new Error('Path escapes the media root');
  }

  return { absolute: realTarget, relative: segments.join('/') };
}

function classify(name: string): 'video' | 'audio' | null {
  const ext = getExtension(name);
  if (!MEDIA_EXTENSIONS.has(ext)) return null;
  return AUDIO_EXTENSIONS.has(ext) ? 'audio' : 'video';
}

export async function handleLocalBrowseRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const root = getLocalMediaRoot();
  if (!root) {
    sendJson(res, 400, {
      ok: false,
      error:
        'Local media folder not found. Set LOCAL_MEDIA_ROOT in .env to a folder that exists.',
    });
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  let resolved: { absolute: string; relative: string };
  try {
    resolved = await resolveWithinRoot(root, requestUrl.searchParams.get('path') ?? '');
  } catch {
    sendJson(res, 400, { ok: false, error: 'Invalid folder path.' });
    return;
  }

  let dirents;
  let effectiveRelative = resolved.relative;
  try {
    dirents = await fs.readdir(resolved.absolute, { withFileTypes: true });
  } catch {
    if (resolved.relative) {
      // Requested subfolder is missing (e.g. a not-yet-created "Movies"):
      // fall back to the root folder instead of failing.
      try {
        resolved = await resolveWithinRoot(root, '');
        effectiveRelative = '';
        dirents = await fs.readdir(resolved.absolute, { withFileTypes: true });
      } catch {
        sendJson(res, 404, { ok: false, error: 'That folder could not be read.' });
        return;
      }
    } else {
      sendJson(res, 404, { ok: false, error: 'That folder could not be read.' });
      return;
    }
  }

  const entries: LocalEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.name.startsWith('.')) continue;

    const childPath = effectiveRelative
      ? `${effectiveRelative}/${dirent.name}`
      : dirent.name;

    if (dirent.isDirectory()) {
      entries.push({
        name: dirent.name,
        path: childPath,
        url: '',
        isDir: true,
        kind: null,
      });
      continue;
    }

    const kind = classify(dirent.name);
    if (!kind) continue;

    let stats: Stats | null = null;
    try {
      stats = await fs.stat(path.join(resolved.absolute, dirent.name));
    } catch {
      continue;
    }

    entries.push({
      name: dirent.name,
      path: childPath,
      url: `/api/localstream?path=${encodeURIComponent(childPath)}`,
      isDir: false,
      kind,
      mimetype: CONTENT_TYPES[getExtension(dirent.name)] ?? 'application/octet-stream',
      size: stats.size,
      modified: stats.mtime.toISOString(),
    });
  }

  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  });

  sendJson(res, 200, {
    ok: true,
    root,
    path: effectiveRelative,
    parent: effectiveRelative
      ? effectiveRelative.split('/').slice(0, -1).join('/')
      : null,
    entries,
  } satisfies LocalBrowseResponse);
}

function parseRange(
  header: string | undefined,
  size: number,
): { start: number; end: number } | null | 'invalid' {
  if (!header) return null;
  const match = header.match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) return 'invalid';

  const [, startRaw, endRaw] = match;
  if (!startRaw && !endRaw) return 'invalid';

  if (!startRaw) {
    const suffix = Number(endRaw);
    if (!Number.isFinite(suffix) || suffix <= 0) return 'invalid';
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(startRaw);
  const end = endRaw ? Number(endRaw) : size - 1;
  if (!Number.isFinite(start) || start >= size) return 'invalid';
  return { start, end: Math.min(end, size - 1) };
}

/** Serves an on-disk file over HTTP with byte-range support. */
export async function streamFileWithRanges(
  req: IncomingMessage,
  res: ServerResponse,
  absolutePath: string,
): Promise<void> {
  let stats: Stats;
  try {
    stats = await fs.stat(absolutePath);
  } catch {
    res.statusCode = 404;
    res.end('File not found');
    return;
  }

  if (!stats.isFile()) {
    res.statusCode = 404;
    res.end('Not a file');
    return;
  }

  const ext = getExtension(absolutePath);
  const contentType = CONTENT_TYPES[ext] ?? 'application/octet-stream';
  const range = parseRange(req.headers.range, stats.size);

  res.setHeader('Content-Type', contentType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Last-Modified', stats.mtime.toUTCString());

  if (range === 'invalid') {
    res.statusCode = 416;
    res.setHeader('Content-Range', `bytes */${stats.size}`);
    res.end();
    return;
  }

  if (!range) {
    res.statusCode = 200;
    res.setHeader('Content-Length', String(stats.size));
    if (req.method === 'HEAD') {
      res.end();
      return;
    }
    await pipeline(createReadStream(absolutePath), res).catch(() => {
      if (!res.writableEnded) res.end();
    });
    return;
  }

  res.statusCode = 206;
  res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${stats.size}`);
  res.setHeader('Content-Length', String(range.end - range.start + 1));

  if (req.method === 'HEAD') {
    res.end();
    return;
  }

  await pipeline(
    createReadStream(absolutePath, { start: range.start, end: range.end }),
    res,
  ).catch(() => {
    if (!res.writableEnded) res.end();
  });
}

export async function handleLocalStreamRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const root = getLocalMediaRoot();
  if (!root) {
    res.statusCode = 400;
    res.end('Local media folder is not configured');
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  let resolved: { absolute: string; relative: string };
  try {
    resolved = await resolveWithinRoot(root, requestUrl.searchParams.get('path') ?? '');
  } catch {
    res.statusCode = 400;
    res.end('Invalid path');
    return;
  }

  await streamFileWithRanges(req, res, resolved.absolute);
}

/** Resolves a request path to an absolute file inside the media root. */
export async function resolveLocalMediaPath(
  relativePath: string,
): Promise<string | null> {
  const root = getLocalMediaRoot();
  if (!root) return null;
  try {
    const resolved = await resolveWithinRoot(root, relativePath);
    return resolved.absolute;
  } catch {
    return null;
  }
}
