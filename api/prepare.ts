import type { IncomingMessage, ServerResponse } from 'node:http';
import { handlePrepareRequest } from '../server/audioFix.ts';

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await handlePrepareRequest(req, res);
}