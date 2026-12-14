import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleCacheStreamRequest } from '../server/audioFix.ts';

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await handleCacheStreamRequest(req, res);
}