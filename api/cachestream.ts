import type { IncomingMessage, ServerResponse } from 'node:http';

export default function handler(
  _req: IncomingMessage,
  res: ServerResponse,
): void {
  res.statusCode = 501;
  res.end('Cached streaming not available on Vercel');
}