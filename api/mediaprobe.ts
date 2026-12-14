import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleProbeRequest } from '../server/audioFix.ts';

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await handleProbeRequest(req, res);
}