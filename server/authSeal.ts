import crypto from 'node:crypto';

/**
 * Seals an upstream Authorization header so the browser can hold an opaque
 * token instead of raw credentials. The key never leaves the server.
 */
function getAuthSealKey(): Buffer {
  const secret =
    process.env.PROXY_SECRET?.trim() ||
    process.env.GOFILE_API_TOKEN?.trim() ||
    process.env.VERCEL_PROJECT_ID?.trim() ||
    'veloceplayer-sealed-auth-v1';
  return crypto.createHash('sha256').update(secret).digest();
}

export function sealAuthHeader(value: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', getAuthSealKey(), iv);
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1.${iv.toString('base64url')}.${tag.toString('base64url')}.${encrypted.toString('base64url')}`;
}

export function unsealAuthHeader(token: string): string | undefined {
  const parts = token.split('.');
  if (parts.length !== 4 || parts[0] !== 'v1') return undefined;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = Buffer.from(parts[2], 'base64url');
    const encrypted = Buffer.from(parts[3], 'base64url');
    const decipher = crypto.createDecipheriv('aes-256-gcm', getAuthSealKey(), iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
  } catch {
    return undefined;
  }
}
