import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/** Audio codecs Chromium/Firefox/Safari can decode inside MP4/WebM. */
const BROWSER_AUDIO_CODECS = new Set([
  'aac',
  'mp3',
  'opus',
  'vorbis',
  'flac',
  'pcm_s16le',
  'pcm_f32le',
  'alac',
]);

/** Video codecs browsers can decode without extra help. */
const BROWSER_VIDEO_CODECS = new Set(['h264', 'vp8', 'vp9', 'av1', 'theora']);

export interface MediaProbe {
  durationSeconds: number;
  videoCodec: string | null;
  audioCodec: string | null;
  audioChannels: number | null;
  audioStreamCount: number;
}

interface FfprobeStream {
  codec_type?: string;
  codec_name?: string;
  channels?: number;
  disposition?: { default?: number };
}

interface FfprobeOutput {
  streams?: FfprobeStream[];
  format?: { duration?: string };
}

function findOnPath(binary: string): string | null {
  const exts =
    process.platform === 'win32'
      ? (process.env.PATHEXT ?? '.EXE').split(';')
      : [''];
  const dirs = (process.env.PATH ?? '').split(path.delimiter);

  for (const dir of dirs) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = path.join(dir, `${binary}${ext.toLowerCase()}`);
      if (fs.existsSync(candidate)) return candidate;
      const upper = path.join(dir, `${binary}${ext.toUpperCase()}`);
      if (fs.existsSync(upper)) return upper;
    }
  }
  return null;
}

let cachedBinaries: { ffmpeg: string; ffprobe: string } | null | undefined;

/**
 * Locates ffmpeg/ffprobe. Uses FFMPEG_PATH / FFPROBE_PATH when set, otherwise
 * falls back to the PATH. Results are cached for the process lifetime.
 */
export function getFfmpegBinaries(): { ffmpeg: string; ffprobe: string } | null {
  if (cachedBinaries !== undefined) return cachedBinaries;

  const ffmpeg =
    process.env.FFMPEG_PATH?.trim() || findOnPath('ffmpeg');
  const ffprobe =
    process.env.FFPROBE_PATH?.trim() || findOnPath('ffprobe');

  cachedBinaries =
    ffmpeg && ffprobe && fs.existsSync(ffmpeg) && fs.existsSync(ffprobe)
      ? { ffmpeg, ffprobe }
      : null;

  return cachedBinaries;
}

function run(binary: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      binary,
      args,
      { maxBuffer: 8 * 1024 * 1024, windowsHide: true },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        resolve(stdout);
      },
    );
  });
}

/** Reads stream metadata with ffprobe. Returns null when the file is unreadable. */
export async function probeMedia(filePath: string): Promise<MediaProbe | null> {
  const binaries = getFfmpegBinaries();
  if (!binaries) return null;

  let raw: string;
  try {
    raw = await run(binaries.ffprobe, [
      '-v',
      'error',
      '-print_format',
      'json',
      '-show_streams',
      '-show_format',
      filePath,
    ]);
  } catch {
    return null;
  }

  let parsed: FfprobeOutput;
  try {
    parsed = JSON.parse(raw) as FfprobeOutput;
  } catch {
    return null;
  }

  const streams = parsed.streams ?? [];
  const video = streams.find((stream) => stream.codec_type === 'video');
  const audioStreams = streams.filter((stream) => stream.codec_type === 'audio');
  const audio =
    audioStreams.find((stream) => stream.disposition?.default === 1) ??
    audioStreams[0];

  const duration = Number(parsed.format?.duration);

  return {
    durationSeconds: Number.isFinite(duration) && duration > 0 ? duration : 0,
    videoCodec: video?.codec_name ?? null,
    audioCodec: audio?.codec_name ?? null,
    audioChannels: audio?.channels ?? null,
    audioStreamCount: audioStreams.length,
  };
}

export interface Playability {
  needsAudioFix: boolean;
  unsupportedAudio: string | null;
  unsupportedVideo: string | null;
}

export function assessPlayability(probe: MediaProbe): Playability {
  const audio = probe.audioCodec;
  const video = probe.videoCodec;

  const unsupportedAudio =
    audio && !BROWSER_AUDIO_CODECS.has(audio) ? audio : null;
  const unsupportedVideo =
    video && !BROWSER_VIDEO_CODECS.has(video) ? video : null;

  return {
    needsAudioFix: unsupportedAudio !== null,
    unsupportedAudio,
    unsupportedVideo,
  };
}
