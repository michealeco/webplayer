/**
 * Authenticated Nextcloud connection settings.
 *
 * Set these in the project's .env file:
 *   NEXTCLOUD_URL=https://cloud.example.com
 *   NEXTCLOUD_USER=admin
 *   NEXTCLOUD_APP_PASSWORD=xxxxx   # Settings -> Security -> App passwords
 *   NEXTCLOUD_ROOT=                # optional subfolder to expose, e.g. Videos
 *
 * The credentials stay on the server. The browser only receives sealed
 * Authorization tokens it can pass back to /api/stream.
 */
export interface NextcloudServerConfig {
  /** Base origin, without a trailing slash. */
  url: string;
  user: string;
  appPassword: string;
  /** Optional subfolder that browsing is restricted to ('' = whole account). */
  root: string;
}

function normalizeRoot(raw: string | undefined): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^\/+|\/+$/g, '')
    .split('/')
    .filter((segment) => segment.length > 0 && segment !== '.' && segment !== '..')
    .join('/');
}

export function getNextcloudConfig(): NextcloudServerConfig | null {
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
    root: normalizeRoot(process.env.NEXTCLOUD_ROOT),
  };
}

export function isNextcloudConfigured(): boolean {
  return getNextcloudConfig() !== null;
}
