import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleConfigRequest } from '../server/mediaProxy.ts';

export default function handler(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  handleConfigRequest(req, res);
}
