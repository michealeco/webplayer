import type { IncomingMessage, ServerResponse } from 'node:http';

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

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default function handler(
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