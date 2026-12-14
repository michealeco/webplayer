export type MediaKind = 'video' | 'audio';

export type MediaSourceKind = 'local' | 'direct' | 'gofile' | 'nextcloud' | 'hls';

export type RepeatMode = 'off' | 'all' | 'one';

export interface SubtitleTrack {
  id: string;
  label: string;
  src: string; // blob URL or remote URL
  srclang?: string;
}

export interface MediaItem {
  id: string;
  title: string;
  url: string;
  kind: MediaKind;
  sourceKind: MediaSourceKind;
  mimetype?: string;
  size?: number;
  duration?: number;
  useProxy?: boolean;
  gofileToken?: string;
  authKey?: string;
  originalShareUrl?: string;
  subtitles?: SubtitleTrack[];
  addedAt: number;
  // For local files with unsupported audio: points to /api/cachestream?id=...
  cacheStreamUrl?: string;
  // Original local path for probing/preparing
  localPath?: string;
}

export interface PlayerSettings {
  defaultUseProxy: boolean;
  skipSeconds: number;
  visualizerEnabled: boolean;
}

export interface ResolveResponse {
  ok: boolean;
  items?: Array<{
    title: string;
    url: string;
    kind: MediaKind;
    sourceKind: MediaSourceKind;
    mimetype?: string;
    size?: number;
    useProxy: boolean;
    gofileToken?: string;
    authKey?: string;
    originalShareUrl?: string;
  }>;
  error?: string;
  needsToken?: boolean;
  needsPassword?: boolean;
}

export interface NextcloudEntry {
  name: string;
  path: string;
  url: string;
  isDir: boolean;
  kind: MediaKind | null;
  mimetype?: string;
  size?: number;
  modified?: string;
}

export type BrowseEntry = NextcloudEntry;

export interface BrowseResponse {
  ok: boolean;
  path?: string;
  parent?: string | null;
  entries?: BrowseEntry[];
  authKey?: string;
  user?: string;
  serverUrl?: string;
  root?: string;
  error?: string;
}

export interface NextcloudBrowseResponse {
  ok: boolean;
  path?: string;
  parent?: string | null;
  user?: string;
  serverUrl?: string;
  entries?: NextcloudEntry[];
  authKey?: string;
  error?: string;
}

export interface ServerConfigResponse {
  hasNextcloud?: boolean;
  nextcloudUrl?: string | null;
  nextcloudUser?: string | null;
  nextcloudRoot?: string | null;
}
