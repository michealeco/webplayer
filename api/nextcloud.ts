import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleNextcloudBrowseRequest } from '../server/nextcloud.ts';

export default async function handler(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  await handleNextcloudBrowseRequest(req, res);
}
