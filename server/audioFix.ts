import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import path from 'node:path';
import {
  assessPlayability,
  getFfmpegBinaries,
  probeMedia,
  type MediaProbe,
} from './ffmpeg.ts';
import {
  getLocalMediaRoot,
  resolveLocalMediaPath,
  streamFileWithRanges,
} from './localfiles.ts';

// Vercel serverless detection
const isVercel = Boolean(process.env.VERCEL);

type JobStatus = 'queued' | 'running' | 'done' | 'error';

interface AudioFixJob {
  id: string;
  sourcePath: string;
  outputPath: string;
  status: JobStatus;
  percent: number;
  error?: string;
  durationSeconds: number;
  startedAt?: number;
  finishedAt?: number;
}

const jobs = new Map<string, AudioFixJob>();
const queue: string[] = [];
let activeId: string | null = null;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
}

/** Where converted files live. Kept outside the sync folder on purpose. */
export function getCacheDir(): string | null {
  const root = getLocalMediaRoot();
  if (!root) return null;
  const configured = process.env.MEDIA_CACHE_DIR?.trim();
  return configured
    ? path.resolve(configured)
    : path.resolve(root, '..', 'webplayer-cache');
}

function cacheKey(sourcePath: string, size: number, mtimeMs: number): string {
  return createHash('sha1')
    .update(`${sourcePath}|${size}|${Math.trunc(mtimeMs)}`)
    .digest('hex')
    .slice(0, 16);
}

export function cacheStreamUrl(jobId: string): string {
  return `/api/cachestream?id=${encodeURIComponent(jobId)}`;
}

function isDone(job: AudioFixJob): boolean {
  return job.status === 'done' && fs.existsSync(job.outputPath);
}

function buildArgs(
  _ffmpeg: string,
  source: string,
  output: string,
  keepSubtitles: boolean,
): string[] {
  const args = [
    '-hide_banner',
    '-nostdin',
    '-loglevel',
    'error',
    '-y',
    '-i',
    source,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0',
  ];

  if (keepSubtitles) {
    args.push('-map', '0:s?', '-c:s', 'mov_text');
  }

  args.push(
    // Video is untouched, so a 10 GB movie converts in about a minute.
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '320k',
    '-ac',
    '2',
    '-map_metadata',
    '0',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    '-f',
    'mp4',
    output,
  );

  return args;
}

function runFfmpeg(
  job: AudioFixJob,
  keepSubtitles: boolean,
): Promise<{ code: number; stderr: string }> {
  const binaries = getFfmpegBinaries();
  if (!binaries) return Promise.resolve({ code: -1, stderr: 'ffmpeg missing' });

  return new Promise((resolve) => {
    const child = spawn(
      binaries.ffmpeg,
      buildArgs(binaries.ffmpeg, job.sourcePath, job.outputPath, keepSubtitles),
      { windowsHide: true },
    );

    let stderr = '';
    let buffer = '';

    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      buffer += chunk;
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const [key, value] = line.trim().split('=');
        if (key !== 'out_time_us' && key !== 'out_time_ms') continue;
        const micros = Number(value);
        if (!Number.isFinite(micros) || job.durationSeconds <= 0) continue;
        const seconds = micros / 1_000_000;
        job.percent = Math.max(
          0,
          Math.min(99, Math.round((seconds / job.durationSeconds) * 100)),
        );
      }
    });

    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr = (stderr + chunk).slice(-4000);
    });

    child.on('error', (error) => {
      resolve({ code: -1, stderr: String(error) });
    });

    child.on('close', (code) => {
      resolve({ code: code ?? -1, stderr });
    });
  });
}

async function executeJob(job: AudioFixJob): Promise<void> {
  job.status = 'running';
  job.percent = 0;
  job.startedAt = Date.now();

  const partPath = `${job.outputPath}.part.mp4`;
  await fsp.mkdir(path.dirname(job.outputPath), { recursive: true });
  await fsp.rm(partPath, { force: true });

  job.outputPath = partPath;

  // Subtitles are nice to keep, but exotic ones (PGS/VOBSUB) cannot be muxed
  // into MP4 and would fail the whole conversion. Retry without them.
  let result = await runFfmpeg(job, true);
  if (result.code !== 0) {
    await fsp.rm(partPath, { force: true });
    result = await runFfmpeg(job, false);
  }

  const finalPath = job.outputPath.replace(/\.part\.mp4$/, '.mp4');

  if (result.code !== 0) {
    await fsp.rm(partPath, { force: true });
    job.status = 'error';
    job.error =
      result.stderr.trim().split('\n').filter(Boolean).slice(-3).join(' ') ||
      'ffmpeg failed';
    job.finishedAt = Date.now();
    return;
  }

  try {
    const stats = await fsp.stat(partPath);
    if (stats.size < 1024) throw new Error('output too small');
    await fsp.rename(partPath, finalPath);
  } catch {
    await fsp.rm(partPath, { force: true });
    job.status = 'error';
    job.error = 'Conversion produced no usable output.';
    job.finishedAt = Date.now();
    return;
  }

  job.outputPath = finalPath;
  job.status = 'done';
  job.percent = 100;
  job.finishedAt = Date.now();
}

function pump(): void {
  if (activeId) return;
  const nextId = queue.shift();
  if (!nextId) return;
  const job = jobs.get(nextId);
  if (!job) {
    pump();
    return;
  }
  activeId = nextId;
  void executeJob(job).finally(() => {
    activeId = null;
    pump();
  });
}

function jobPayload(job: AudioFixJob) {
  return {
    ok: true,
    id: job.id,
    status: job.status,
    percent: job.percent,
    error: job.error,
    durationSeconds: Math.round(job.durationSeconds),
    streamUrl: job.status === 'done' ? cacheStreamUrl(job.id) : null,
  };
}

async function startJob(
  sourcePath: string,
  probe: MediaProbe,
): Promise<AudioFixJob> {
  const stats = await fsp.stat(sourcePath);
  const id = cacheKey(sourcePath, stats.size, stats.mtimeMs);
  const cacheDir = getCacheDir();
  if (!cacheDir) throw new Error('No media folder configured.');

  const existing = jobs.get(id);
  if (existing) {
    if (isDone(existing)) existing.status = 'done';
    return existing;
  }

  const job: AudioFixJob = {
    id,
    sourcePath,
    outputPath: path.join(cacheDir, `${id}.mp4`),
    status: 'queued',
    percent: 0,
    durationSeconds: probe.durationSeconds,
  };

  jobs.set(id, job);
  queue.push(id);
  pump();
  return job;
}

export async function handleProbeRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (isVercel) {
    sendJson(res, 501, { ok: false, error: 'Media probing not available on Vercel (ffmpeg not installed)' });
    return;
  }
  if (req.method !== 'GET') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const absolute = await resolveLocalMediaPath(
    requestUrl.searchParams.get('path') ?? '',
  );
  if (!absolute) {
    sendJson(res, 400, { ok: false, error: 'Invalid file path.' });
    return;
  }

  const probe = await probeMedia(absolute);
  if (!probe) {
    sendJson(res, 200, {
      ok: true,
      path: requestUrl.searchParams.get('path') ?? '',
      needsAudioFix: false,
      canFix: getFfmpegBinaries() !== null,
      audioCodec: null,
      videoCodec: null,
      durationSeconds: 0,
      reason: 'Could not inspect this file; playing it as-is.',
    });
    return;
  }

  const playability = assessPlayability(probe);
  sendJson(res, 200, {
    ok: true,
    path: requestUrl.searchParams.get('path') ?? '',
    audioCodec: probe.audioCodec,
    audioChannels: probe.audioChannels,
    videoCodec: probe.videoCodec,
    durationSeconds: probe.durationSeconds,
    needsAudioFix: playability.needsAudioFix,
    unsupportedVideo: playability.unsupportedVideo,
    canFix: getFfmpegBinaries() !== null,
  });
}

export async function handlePrepareRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (isVercel) {
    sendJson(res, 501, { ok: false, error: 'Audio conversion not available on Vercel (ffmpeg not installed)' });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'POST') {
    sendJson(res, 405, { ok: false, error: 'Method not allowed' });
    return;
  }

  if (!getFfmpegBinaries()) {
    sendJson(res, 200, {
      ok: false,
      error:
        'ffmpeg was not found. Install it (winget install Gyan.FFmpeg) or set FFMPEG_PATH in .env.',
    });
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const absolute = await resolveLocalMediaPath(
    requestUrl.searchParams.get('path') ?? '',
  );
  if (!absolute) {
    sendJson(res, 400, { ok: false, error: 'Invalid file path.' });
    return;
  }

  const probe = await probeMedia(absolute);
  if (!probe) {
    sendJson(res, 400, { ok: false, error: 'Could not read this file.' });
    return;
  }

  try {
    const job = await startJob(absolute, probe);
    sendJson(res, 200, jobPayload(job));
  } catch (error) {
    sendJson(res, 500, { ok: false, error: String(error) });
  }
}

export function handlePrepareStatusRequest(
  req: IncomingMessage,
  res: ServerResponse,
): void {
  if (isVercel) {
    sendJson(res, 501, { ok: false, error: 'Audio conversion not available on Vercel' });
    return;
  }
  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const id = requestUrl.searchParams.get('id') ?? '';
  const job = jobs.get(id);
  if (!job) {
    sendJson(res, 404, { ok: false, error: 'Unknown job.' });
    return;
  }
  if (job.status === 'done' && !isDone(job)) {
    job.status = 'error';
    job.error = 'Converted file disappeared from the cache.';
  }
  sendJson(res, 200, jobPayload(job));
}

export async function handleCacheStreamRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<void> {
  if (isVercel) {
    res.statusCode = 501;
    res.end('Cached streaming not available on Vercel');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.statusCode = 405;
    res.end('Method not allowed');
    return;
  }

  const requestUrl = new URL(req.url || '/', 'http://localhost');
  const job = jobs.get(requestUrl.searchParams.get('id') ?? '');
  if (!job || !isDone(job)) {
    res.statusCode = 404;
    res.end('Converted file not ready');
    return;
  }

  await streamFileWithRanges(req, res, job.outputPath);
}

export function shutdownAudioJobs(): void {
  for (const job of jobs.values()) {
    if (job.status === 'running') job.status = 'error';
  }
  jobs.clear();
  queue.length = 0;
}
