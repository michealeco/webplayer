/**
 * Permanent Gofile API token configuration.
 *
 * You can either:
 *   1. Paste your Gofile API token directly into GOFILE_API_TOKEN below, OR
 *   2. Set GOFILE_API_TOKEN=... in the project's .env file (recommended).
 *
 * When set, the server automatically uses this token for Gofile resolution
 * and media streaming without needing to enter it in the browser UI.
 */
export const GOFILE_API_TOKEN = '';

export function getConfiguredGofileToken(): string | undefined {
  const fromEnv = process.env.GOFILE_API_TOKEN?.trim();
  if (fromEnv) return fromEnv;
  const fromFile = GOFILE_API_TOKEN.trim();
  return fromFile || undefined;
}

export function isLocalMediaHostsAllowed(): boolean {
  return process.env.ALLOW_LOCAL_MEDIA_HOSTS?.trim().toLowerCase() === 'true';
}
