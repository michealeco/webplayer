import type { IncomingMessage, ServerResponse } from 'node:http';
import { handlePrepareStatusRequest } from '../server/audioFix.ts';

export default function handler(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  handlePrepareStatusRequest(req, res);
}