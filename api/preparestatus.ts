import type { IncomingMessage, ServerResponse } from 'node:http';

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

export default function handler(
  _req: IncomingMessage,
  res: ServerResponse,
): void {
  sendJson(res, 501, {
    ok: false,
    error: 'Audio conversion not available on Vercel',
  });
}