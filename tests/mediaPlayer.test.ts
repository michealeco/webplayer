import { describe, expect, it } from 'vitest';
import {
  buildPlayableUrl,
  detectMediaKind,
  extractGofileContentId,
  formatBytes,
  formatTime,
  isGofileShareUrl,
  isHlsUrl,
  isNextcloudShareUrl,
  parseSrtToVtt,
} from '../src/utils/mediaUtils';
import {
  capRangeHeader,
  extractGofileId,
  extractMediaUrlsFromHtml,
  extractNextcloudShare,
  parseNextcloudWebdavXml,
  rewriteM3u8Manifest,
  sealAuthHeader,
  unsealAuthHeader,
  validatePublicHttpUrl,
} from '../server/mediaProxy';
import { getConfiguredGofileToken } from '../server/gofileConfig';

describe('mediaUtils', () => {
  it('formats timestamps with hours only when needed', () => {
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(65)).toBe('1:05');
    expect(formatTime(3661)).toBe('1:01:01');
    expect(formatTime(-5)).toBe('0:00');
  });

  it('formats byte sizes readably', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(1536)).toBe('1.5 KB');
    expect(formatBytes(1048576 * 25)).toBe('25 MB');
  });

  it('detects audio vs video media types', () => {
    expect(detectMediaKind('song.mp3')).toBe('audio');
    expect(detectMediaKind('track.flac')).toBe('audio');
    expect(detectMediaKind('clip.mp4')).toBe('video');
    expect(detectMediaKind('stream.m3u8')).toBe('video');
    expect(detectMediaKind('unknown', 'audio/ogg')).toBe('audio');
  });

  it('detects Gofile share URLs and extracts IDs', () => {
    expect(isGofileShareUrl('https://gofile.io/d/AbC123')).toBe(true);
    expect(isGofileShareUrl('https://example.com/d/AbC123')).toBe(false);
    expect(extractGofileContentId('https://gofile.io/d/AbC123#anchor')).toBe('AbC123');
    expect(extractGofileId('https://gofile.io/d/xyz999')).toBe('xyz999');
  });

  it('detects HLS URLs and builds proxy stream URLs', () => {
    expect(isHlsUrl('https://cdn.example.com/master.m3u8?token=1')).toBe(true);
    expect(
      buildPlayableUrl({
        url: 'https://store1.gofile.io/download/video.mp4',
        sourceKind: 'gofile',
        useProxy: true,
        gofileToken: 'tok123',
      }),
    ).toBe(
      '/api/stream?url=https%3A%2F%2Fstore1.gofile.io%2Fdownload%2Fvideo.mp4&token=tok123',
    );
    expect(
      buildPlayableUrl({
        url: 'blob:http://localhost:5173/1234',
        sourceKind: 'local',
        useProxy: true,
      }),
    ).toBe('blob:http://localhost:5173/1234');
  });

  it('converts SRT subtitles to valid WebVTT', () => {
    const srt = [
      '1',
      '00:00:01,250 --> 00:00:04,500',
      'Hello world!',
      '',
      '2',
      '00:00:05,000 --> 00:00:07,750',
      'Second line',
    ].join('\n');

    const vtt = parseSrtToVtt(srt);
    expect(vtt).toContain('WEBVTT');
    expect(vtt).toContain('00:00:01.250 --> 00:00:04.500');
    expect(vtt).toContain('Hello world!');
    expect(vtt).toContain('00:00:05.000 --> 00:00:07.750');
  });
});

describe('mediaProxy helpers', () => {
  it('blocks loopback and private IP URLs while allowing public URLs', () => {
    expect(() => validatePublicHttpUrl('http://127.0.0.1:8080/x.mp4')).toThrow();
    expect(() => validatePublicHttpUrl('http://localhost/x.mp4')).toThrow();
    expect(() => validatePublicHttpUrl('http://192.168.1.5/x.mp4')).toThrow();
    expect(() => validatePublicHttpUrl('file:///C:/test.mp4')).toThrow();
    expect(validatePublicHttpUrl('https://gofile.io/d/abc123').hostname).toBe('gofile.io');
  });

  it('extracts media URLs from HTML pages', () => {
    const html = `
      <html>
        <head>
          <meta property="og:video" content="https://cdn.example.com/clip.mp4?v=1&amp;t=2" />
        </head>
        <body>
          <video><source src="/media/movie.webm" /></video>
        </body>
      </html>
    `;
    const urls = extractMediaUrlsFromHtml(html, 'https://example.com/watch');
    expect(urls).toContain('https://cdn.example.com/clip.mp4?v=1&t=2');
    expect(urls).toContain('https://example.com/media/movie.webm');
  });

  it('rewrites relative HLS segments to go through /api/stream', () => {
    const m3u8 = [
      '#EXTM3U',
      '#EXT-X-KEY:METHOD=AES-128,URI="key.bin"',
      '#EXTINF:6.0,',
      'seg-001.ts',
    ].join('\n');

    const rewritten = rewriteM3u8Manifest(
      m3u8,
      'https://cdn.example.com/hls/playlist.m3u8',
    );
    expect(rewritten).toContain(
      'URI="/api/stream?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fkey.bin"',
    );
    expect(rewritten).toContain(
      '/api/stream?url=https%3A%2F%2Fcdn.example.com%2Fhls%2Fseg-001.ts',
    );
  });

  it('reads permanent GOFILE_API_TOKEN from environment', () => {
    const prev = process.env.GOFILE_API_TOKEN;
    try {
      delete process.env.GOFILE_API_TOKEN;
      expect(getConfiguredGofileToken()).toBeUndefined();
      process.env.GOFILE_API_TOKEN = '  my-perm-token-123  ';
      expect(getConfiguredGofileToken()).toBe('my-perm-token-123');
    } finally {
      if (prev === undefined) delete process.env.GOFILE_API_TOKEN;
      else process.env.GOFILE_API_TOKEN = prev;
    }
  });

  it('detects Nextcloud share URLs and parses WebDAV XML entries', () => {
    expect(isNextcloudShareUrl('https://cloud.example.com/s/Abc123xyz')).toBe(true);
    expect(isNextcloudShareUrl('https://example.com/nc/index.php/s/Token99')).toBe(true);
    expect(extractNextcloudShare('https://example.com/nc/index.php/s/Token99/')).toEqual({
      baseUrl: 'https://example.com/nc',
      shareToken: 'Token99',
    });

    const xml = `<?xml version="1.0"?>
      <d:multistatus xmlns:d="DAV:">
        <d:response>
          <d:href>/nc/public.php/webdav/</d:href>
          <d:propstat><d:prop><d:resourcetype><d:collection/></d:resourcetype></d:prop></d:propstat>
        </d:response>
        <d:response>
          <d:href>/nc/public.php/webdav/Movie%20Part%201.mp4</d:href>
          <d:propstat><d:prop>
            <d:getcontentlength>4200000</d:getcontentlength>
            <d:getcontenttype>video/mp4</d:getcontenttype>
          </d:prop></d:propstat>
        </d:response>
        <d:response>
          <d:href>/nc/public.php/webdav/notes.txt</d:href>
          <d:propstat><d:prop>
            <d:getcontentlength>120</d:getcontentlength>
            <d:getcontenttype>text/plain</d:getcontenttype>
          </d:prop></d:propstat>
        </d:response>
      </d:multistatus>`;

    const items = parseNextcloudWebdavXml(
      xml,
      'https://example.com/nc',
      'https://example.com/nc/s/Token99',
      'auth-key-1',
    );
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      title: 'Movie Part 1.mp4',
      url: 'https://example.com/nc/public.php/webdav/Movie%20Part%201.mp4',
      kind: 'video',
      sourceKind: 'nextcloud',
      size: 4200000,
      authKey: 'auth-key-1',
    });
  });

  it('allows local/LAN URLs only when ALLOW_LOCAL_MEDIA_HOSTS=true', () => {
    const prev = process.env.ALLOW_LOCAL_MEDIA_HOSTS;
    try {
      delete process.env.ALLOW_LOCAL_MEDIA_HOSTS;
      expect(() => validatePublicHttpUrl('http://192.168.1.10:8080/s/abc')).toThrow();
      process.env.ALLOW_LOCAL_MEDIA_HOSTS = 'true';
      expect(validatePublicHttpUrl('http://192.168.1.10:8080/s/abc').hostname).toBe(
        '192.168.1.10',
      );
    } finally {
      if (prev === undefined) delete process.env.ALLOW_LOCAL_MEDIA_HOSTS;
      else process.env.ALLOW_LOCAL_MEDIA_HOSTS = prev;
    }
  });

  it('seals and unseals stateless Nextcloud auth headers', () => {
    const sealed = sealAuthHeader('Basic dG9rZW46c2VjcmV0');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(sealed).not.toContain('dG9rZW46c2VjcmV0');
    expect(unsealAuthHeader(sealed)).toBe('Basic dG9rZW46c2VjcmV0');
    expect(unsealAuthHeader('tampered.token.value.data')).toBeUndefined();
  });

  it('caps Range headers for chunked Vercel streaming', () => {
    const twoMb = 2 * 1024 * 1024;
    expect(capRangeHeader(undefined, twoMb)).toBe(`bytes=0-${twoMb - 1}`);
    expect(capRangeHeader('bytes=0-', twoMb)).toBe(`bytes=0-${twoMb - 1}`);
    expect(capRangeHeader('bytes=1000-2000', twoMb)).toBe('bytes=1000-2000');
    expect(capRangeHeader(`bytes=100-${twoMb * 5}`, twoMb)).toBe(
      `bytes=100-${100 + twoMb - 1}`,
    );
  });
});
