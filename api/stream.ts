import type { IncomingMessage, ServerResponse } from 'node:http';
import crypto from 'node:crypto';

const VERCEL_MAX_CHUNK_BYTES = 2 * 1024 * 1024;

function capRangeHeader(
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

function unsealAuthHeader(sealed: string): string | null {
  const secret = process.env.PROXY_SECRET || '';
  if (!secret) return null;

  const key = crypto.createHash('sha256').update(secret).digest();

  try {
    const parts = sealed.split('.');
    if (parts.length !== 4 || parts[0] !== 'v1') return null;

    const iv = Buffer.from(parts[1], 'base64url');
    const encrypted = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');

    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
    return decrypted.toString('utf8');
  } catch {
    return null;
  }
}

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const targetUrl = requestUrl.searchParams.get('url');
  const authKey = requestUrl.searchParams.get('authKey');

  if (!targetUrl) {
    res.statusCode = 400;
    res.end('Missing url parameter');
    return;
  }

  let headers: Record<string, string> = {
    'User-Agent': 'WebPlayer/1.0',
    Accept: '*/*',
    'Accept-Encoding': 'identity',
  };

  // Handle sealed authKey for Nextcloud
  if (authKey) {
    const unsealed = unsealAuthHeader(authKey);
    if (unsealed) {
      headers.Authorization = unsealed;
    } else if (authKey.startsWith('Basic ')) {
      headers.Authorization = authKey;
    }
  }

  // Forward Range header with Vercel chunk limit
  if (req.headers.range) {
    headers.Range = capRangeHeader(req.headers.range);
  }

  try {
    const upstream = await fetch(targetUrl, {
      method: req.method,
      headers,
      redirect: 'follow',
    });

    if (!upstream.ok && upstream.status !== 206) {
      res.statusCode = upstream.status;
      res.end(`Upstream error: ${upstream.statusText}`);
      return;
    }

    // Copy response headers
    const copyHeaders = [
      'content-type',
      'content-length',
      'content-range',
      'accept-ranges',
      'cache-control',
      'last-modified',
      'etag',
    ];

    for (const h of copyHeaders) {
      const v = upstream.headers.get(h);
      if (v) res.setHeader(h, v);
    }

    // Add CORS headers for browser playback
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Range, Authorization');

    res.statusCode = upstream.status;

    if (req.method === 'HEAD') {
      res.end();
      return;
    }

    // Stream the response body
    const reader = upstream.body?.getReader();
    if (!reader) {
      res.end();
      return;
    }

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      res.write(value);
    }
    res.end();
  } catch (error) {
    if (!res.writableEnded) {
      res.statusCode = 502;
      res.end('Proxy error');
    }
  }
}