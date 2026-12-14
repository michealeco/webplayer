import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Cloud,
  PanelRightClose,
  PanelRightOpen,
  Play,
  Settings,
} from 'lucide-react';
import { PlayerControls } from './components/PlayerControls';
import { PlaylistSidebar } from './components/PlaylistSidebar';
import { MediaBrowser } from './components/MediaBrowser';
import { SettingsModal } from './components/SettingsModal';
import { VideoStage } from './components/VideoStage';
import type {
  MediaItem,
  PlayerSettings,
  RepeatMode,
  ServerConfigResponse,
  SubtitleTrack,
} from './types/media';
import {
  createId,
  detectMediaKind,
  parseSrtToVtt,
} from './utils/mediaUtils';

const PLAYLIST_STORAGE_KEY = 'veloceplayer.playlist.v1';
const SETTINGS_STORAGE_KEY = 'veloceplayer.settings.v1';

const DEFAULT_SETTINGS: PlayerSettings = {
  defaultUseProxy: true,
  skipSeconds: 10,
  visualizerEnabled: true,
};

function loadInitialSettings(): PlayerSettings {
  try {
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return DEFAULT_SETTINGS;
    return { ...DEFAULT_SETTINGS, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

function loadInitialPlaylist(): MediaItem[] {
  // Netflix-like: don't persist queue between sessions
  return [];
}

export function App() {
  const playerShellRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const [settings, setSettings] = useState<PlayerSettings>(loadInitialSettings);
  const [playlist, setPlaylist] = useState<MediaItem[]>(loadInitialPlaylist);
  const [currentId, setCurrentId] = useState<string | null>(() => {
    const initial = loadInitialPlaylist();
    return initial[0]?.id ?? null;
  });

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedEnd, setBufferedEnd] = useState(0);
  const [volume, setVolume] = useState(0.9);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [repeatMode, setRepeatMode] = useState<RepeatMode>('off');
  const [shuffle, setShuffle] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [activeSubtitleId, setActiveSubtitleId] = useState<string | null>(null);

  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [nextcloudModalOpen, setNextcloudModalOpen] = useState(false);
  const [hasNextcloud, setHasNextcloud] = useState(false);
  const [nextcloudUser, setNextcloudUser] = useState<string | null>(null);
  const [hasLaunchedBrowser, setHasLaunchedBrowser] = useState(false);

  useEffect(() => {
    fetch('/api/config')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: ServerConfigResponse | null) => {
        if (!data) return;
        if (typeof data.hasNextcloud === 'boolean') {
          setHasNextcloud(data.hasNextcloud);
        }
        if (typeof data.nextcloudUser === 'string') {
          setNextcloudUser(data.nextcloudUser);
        }
      })
      .catch(() => {});
  }, []);

  // Auto-open the Nextcloud browser on first load if configured
  useEffect(() => {
    if (hasNextcloud && !hasLaunchedBrowser) {
      setNextcloudModalOpen(true);
      setHasLaunchedBrowser(true);
    }
  }, [hasNextcloud, hasLaunchedBrowser]);

  const currentIndex = useMemo(
    () => playlist.findIndex((item) => item.id === currentId),
    [playlist, currentId],
  );
  const currentItem = currentIndex >= 0 ? playlist[currentIndex] : null;

  useEffect(() => {
    try {
      localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    } catch {
      // ignore storage quota errors
    }
  }, [settings]);

  useEffect(() => {
    try {
      const persistable = playlist
        .filter((item) => item.sourceKind !== 'local')
        .map((item) => ({ ...item, subtitles: undefined }));
      localStorage.setItem(PLAYLIST_STORAGE_KEY, JSON.stringify(persistable));
    } catch {
      // ignore storage quota errors
    }
  }, [playlist]);

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const selectItem = useCallback((id: string) => {
    setCurrentId(id);
    setCurrentTime(0);
    setDuration(0);
    setBufferedEnd(0);
    setActiveSubtitleId(null);
  }, []);

  const addItems = useCallback(
    (newItems: MediaItem[], playFirst: boolean) => {
      if (newItems.length === 0) return;
      setPlaylist((prev) => [...prev, ...newItems]);
      if (playFirst || !currentId) {
        selectItem(newItems[0].id);
      }
    },
    [currentId, selectItem],
  );

  const createSubtitleTrackFromFile = useCallback(
    async (file: File): Promise<SubtitleTrack> => {
      const lower = file.name.toLowerCase();
      let src: string;
      if (lower.endsWith('.srt')) {
        const text = await file.text();
        const vtt = parseSrtToVtt(text);
        const blob = new Blob([vtt], { type: 'text/vtt' });
        src = URL.createObjectURL(blob);
      } else {
        src = URL.createObjectURL(file);
      }
      return {
        id: createId(),
        label: file.name,
        src,
        srclang: 'en',
      };
    },
    [],
  );

  const handleUploadSubtitle = useCallback(
    async (file: File) => {
      if (!currentItem) return;
      const track = await createSubtitleTrackFromFile(file);
      setPlaylist((prev) =>
        prev.map((item) =>
          item.id === currentItem.id
            ? { ...item, subtitles: [...(item.subtitles ?? []), track] }
            : item,
        ),
      );
      setActiveSubtitleId(track.id);
    },
    [createSubtitleTrackFromFile, currentItem],
  );

  const handleLocalFiles = useCallback(
    async (fileList: FileList) => {
      const files = Array.from(fileList);
      const mediaFiles: File[] = [];
      const subtitleFiles: File[] = [];

      for (const file of files) {
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.srt') || lower.endsWith('.vtt')) {
          subtitleFiles.push(file);
        } else {
          mediaFiles.push(file);
        }
      }

      if (mediaFiles.length > 0) {
        const builtSubtitles = await Promise.all(
          subtitleFiles.map(async (subFile) => ({
            base: subFile.name.replace(/\.(srt|vtt)$/i, '').toLowerCase(),
            track: await createSubtitleTrackFromFile(subFile),
          })),
        );

        const newItems: MediaItem[] = mediaFiles.map((file, idx) => {
          const baseName = file.name.replace(/\.[^.]+$/, '').toLowerCase();
          const matchedSubs = builtSubtitles
            .filter((s) => s.base === baseName || (mediaFiles.length === 1 && idx === 0))
            .map((s) => s.track);

          return {
            id: createId(),
            title: file.name,
            url: URL.createObjectURL(file),
            kind: detectMediaKind(file.name, file.type),
            sourceKind: 'local',
            mimetype: file.type || undefined,
            size: file.size,
            useProxy: false,
            subtitles: matchedSubs.length > 0 ? matchedSubs : undefined,
            addedAt: Date.now(),
          };
        });

        addItems(newItems, true);
        if (newItems[0].subtitles && newItems[0].subtitles.length > 0) {
          setActiveSubtitleId(newItems[0].subtitles[0].id);
        }
      } else if (subtitleFiles.length > 0 && currentItem) {
        for (const subFile of subtitleFiles) {
          await handleUploadSubtitle(subFile);
        }
      }
    },
    [addItems, createSubtitleTrackFromFile, currentItem, handleUploadSubtitle],
  );

  const handleTogglePlay = useCallback(() => {
    const video = videoRef.current;
    if (!video || !currentItem) return;
    if (video.paused) {
      void video.play().catch(() => {});
    } else {
      video.pause();
    }
  }, [currentItem]);

  const handleSeek = useCallback((time: number) => {
    const video = videoRef.current;
    if (!video) return;
    const clamped = Math.max(0, Math.min(video.duration || Infinity, time));
    video.currentTime = clamped;
    setCurrentTime(clamped);
  }, []);

  const handleSkip = useCallback(
    (delta: number) => {
      const video = videoRef.current;
      if (!video) return;
      handleSeek(video.currentTime + delta);
    },
    [handleSeek],
  );

  const handlePrev = useCallback(() => {
    if (playlist.length === 0) return;
    const video = videoRef.current;
    if (video && video.currentTime > 4) {
      handleSeek(0);
      return;
    }
    if (currentIndex > 0) {
      selectItem(playlist[currentIndex - 1].id);
    } else if (repeatMode === 'all') {
      selectItem(playlist[playlist.length - 1].id);
    }
  }, [currentIndex, handleSeek, playlist, repeatMode, selectItem]);

  const handleNext = useCallback(() => {
    if (playlist.length === 0) return;
    if (shuffle && playlist.length > 1) {
      let nextIdx = currentIndex;
      while (nextIdx === currentIndex) {
        nextIdx = Math.floor(Math.random() * playlist.length);
      }
      selectItem(playlist[nextIdx].id);
      return;
    }
    if (currentIndex >= 0 && currentIndex < playlist.length - 1) {
      selectItem(playlist[currentIndex + 1].id);
    } else if (repeatMode === 'all') {
      selectItem(playlist[0].id);
    }
  }, [currentIndex, playlist, repeatMode, selectItem, shuffle]);

  const handleEnded = useCallback(() => {
    const video = videoRef.current;
    if (repeatMode === 'one' && video) {
      video.currentTime = 0;
      void video.play().catch(() => {});
      return;
    }
    if (
      shuffle ||
      repeatMode === 'all' ||
      (currentIndex >= 0 && currentIndex < playlist.length - 1)
    ) {
      handleNext();
    } else {
      setIsPlaying(false);
    }
  }, [currentIndex, handleNext, playlist.length, repeatMode, shuffle]);

  const handleToggleFullscreen = useCallback(() => {
    const shell = playerShellRef.current;
    if (!shell) return;
    if (!document.fullscreenElement) {
      void shell.requestFullscreen().catch(() => {});
    } else {
      void document.exitFullscreen().catch(() => {});
    }
  }, []);

  const handleTogglePip = useCallback(() => {
    const video = videoRef.current;
    if (!video || !document.pictureInPictureEnabled) return;
    if (document.pictureInPictureElement) {
      void document.exitPictureInPicture().catch(() => {});
    } else {
      void video.requestPictureInPicture().catch(() => {});
    }
  }, []);

  const handleRemoveItem = useCallback(
    (id: string) => {
      setPlaylist((prev) => {
        const target = prev.find((item) => item.id === id);
        if (target?.sourceKind === 'local' && target.url.startsWith('blob:')) {
          URL.revokeObjectURL(target.url);
        }
        target?.subtitles?.forEach((sub) => {
          if (sub.src.startsWith('blob:')) URL.revokeObjectURL(sub.src);
        });

        const nextList = prev.filter((item) => item.id !== id);
        if (currentId === id) {
          const oldIdx = prev.findIndex((item) => item.id === id);
          const fallback = nextList[oldIdx] || nextList[oldIdx - 1] || null;
          setCurrentId(fallback?.id ?? null);
          setCurrentTime(0);
          setDuration(0);
        }
        return nextList;
      });
    },
    [currentId],
  );

  const handleMoveItem = useCallback(
    (id: string, direction: 'up' | 'down') => {
      setPlaylist((prev) => {
        const idx = prev.findIndex((i) => i.id === id);
        if (idx === -1) return prev;
        const swapIdx = direction === 'up' ? idx - 1 : idx + 1;
        if (swapIdx < 0 || swapIdx >= prev.length) return prev;
        const copy = [...prev];
        [copy[idx], copy[swapIdx]] = [copy[swapIdx], copy[idx]];
        return copy;
      });
    },
    [],
  );

  const handleClearPlaylist = useCallback(() => {
    playlist.forEach((item) => {
      if (item.sourceKind === 'local' && item.url.startsWith('blob:')) {
        URL.revokeObjectURL(item.url);
      }
      item.subtitles?.forEach((sub) => {
        if (sub.src.startsWith('blob:')) URL.revokeObjectURL(sub.src);
      });
    });
    setPlaylist([]);
    setCurrentId(null);
    setCurrentTime(0);
    setDuration(0);
    setIsPlaying(false);
  }, [playlist]);

  const handleToggleProxyForCurrent = useCallback(() => {
    if (!currentItem || currentItem.sourceKind === 'local') return;
    setPlaylist((prev) =>
      prev.map((item) =>
        item.id === currentItem.id
          ? { ...item, useProxy: !item.useProxy }
          : item,
      ),
    );
  }, [currentItem]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (settingsModalOpen || nextcloudModalOpen) return;

      switch (e.key.toLowerCase()) {
        case ' ':
        case 'k':
          e.preventDefault();
          handleTogglePlay();
          break;
        case 'arrowleft':
        case 'j':
          e.preventDefault();
          handleSkip(-settings.skipSeconds);
          break;
        case 'arrowright':
        case 'l':
          e.preventDefault();
          handleSkip(settings.skipSeconds);
          break;
        case 'arrowup':
          e.preventDefault();
          setIsMuted(false);
          setVolume((v) => Math.min(1, Number((v + 0.05).toFixed(2))));
          break;
        case 'arrowdown':
          e.preventDefault();
          setVolume((v) => Math.max(0, Number((v - 0.05).toFixed(2))));
          break;
        case 'm':
          e.preventDefault();
          setIsMuted((m) => !m);
          break;
        case 'f':
          e.preventDefault();
          handleToggleFullscreen();
          break;
        case 'p':
          e.preventDefault();
          handleTogglePip();
          break;
        case '[':
          e.preventDefault();
          setPlaybackRate((r) => Math.max(0.25, Number((r - 0.25).toFixed(2))));
          break;
        case ']':
          e.preventDefault();
          setPlaybackRate((r) => Math.min(3, Number((r + 0.25).toFixed(2))));
          break;
        case 'c': {
          e.preventDefault();
          const subs = currentItem?.subtitles ?? [];
          if (subs.length === 0) break;
          setActiveSubtitleId((curr) => (curr ? null : subs[0].id));
          break;
        }
        default:
          break;
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    currentItem?.subtitles,
    handleSkip,
    handleToggleFullscreen,
    handleTogglePip,
    handleTogglePlay,
    settings.skipSeconds,
    settingsModalOpen,
    nextcloudModalOpen,
  ]);

  const hasPrev =
    playlist.length > 0 && (currentIndex > 0 || repeatMode === 'all');
  const hasNext =
    playlist.length > 0 &&
    (currentIndex < playlist.length - 1 || repeatMode === 'all' || shuffle);

  return (
    <div className="app-root">
      <header className="top-bar">
        <div className="brand">
          <div className="brand-logo">
            <Play size={16} fill="currentColor" />
          </div>
          <div className="brand-text">
            <span className="brand-name">VelocePlayer</span>
            {currentItem && (
              <span className="now-playing-label" title={currentItem.title}>
                {currentItem.title}
              </span>
            )}
          </div>
        </div>

        <div className="top-actions">
          <button
            type="button"
            className="primary-btn compact"
            onClick={() => setNextcloudModalOpen(true)}
            title="Browse and play videos from your Nextcloud"
          >
            <Cloud size={15} />
            <span>My Nextcloud</span>
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setSettingsModalOpen(true)}
            title="Settings & Shortcuts"
          >
            <Settings size={18} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => setSidebarOpen((o) => !o)}
            title={sidebarOpen ? 'Hide queue' : 'Show queue'}
          >
            {sidebarOpen ? (
              <PanelRightClose size={18} />
            ) : (
              <PanelRightOpen size={18} />
            )}
          </button>
        </div>
      </header>

      <main className={`workspace ${sidebarOpen ? '' : 'theatre'}`}>
        <section ref={playerShellRef} className="player-shell">
          <VideoStage
            currentItem={currentItem}
            videoRef={videoRef}
            isPlaying={isPlaying}
            volume={volume}
            isMuted={isMuted}
            playbackRate={playbackRate}
            activeSubtitleId={activeSubtitleId}
            visualizerEnabled={settings.visualizerEnabled}
            hasNextcloud={hasNextcloud}
            onPlayStateChange={setIsPlaying}
            onTimeUpdate={setCurrentTime}
            onDurationChange={setDuration}
            onBufferedChange={setBufferedEnd}
            onEnded={handleEnded}
            onTogglePlay={handleTogglePlay}
            onToggleFullscreen={handleToggleFullscreen}
            onDropFiles={(files) => void handleLocalFiles(files)}
            onOpenNextcloud={() => setNextcloudModalOpen(true)}
            onToggleProxyForCurrent={handleToggleProxyForCurrent}
          />

          <PlayerControls
            currentItem={currentItem}
            isPlaying={isPlaying}
            currentTime={currentTime}
            duration={duration}
            bufferedEnd={bufferedEnd}
            volume={volume}
            isMuted={isMuted}
            playbackRate={playbackRate}
            repeatMode={repeatMode}
            shuffle={shuffle}
            isFullscreen={isFullscreen}
            activeSubtitleId={activeSubtitleId}
            skipSeconds={settings.skipSeconds}
            hasPrev={hasPrev}
            hasNext={hasNext}
            onTogglePlay={handleTogglePlay}
            onSeek={handleSeek}
            onSkip={handleSkip}
            onPrev={handlePrev}
            onNext={handleNext}
            onVolumeChange={(v) => {
              setIsMuted(false);
              setVolume(v);
            }}
            onToggleMute={() => setIsMuted((m) => !m)}
            onPlaybackRateChange={setPlaybackRate}
            onCycleRepeat={() =>
              setRepeatMode((m) =>
                m === 'off' ? 'all' : m === 'all' ? 'one' : 'off',
              )
            }
            onToggleShuffle={() => setShuffle((s) => !s)}
            onToggleFullscreen={handleToggleFullscreen}
            onTogglePip={handleTogglePip}
            onSelectSubtitle={setActiveSubtitleId}
            onUploadSubtitle={(file) => void handleUploadSubtitle(file)}
            onToggleProxyForCurrent={handleToggleProxyForCurrent}
          />
        </section>

        {sidebarOpen && (
          <PlaylistSidebar
            items={playlist}
            currentId={currentId}
            hasNextcloud={hasNextcloud}
            onSelect={selectItem}
            onRemove={handleRemoveItem}
            onMove={handleMoveItem}
            onClear={handleClearPlaylist}
            onOpenNextcloud={() => setNextcloudModalOpen(true)}
          />
        )}
      </main>

      <MediaBrowser
        isOpen={nextcloudModalOpen}
        hasNextcloud={hasNextcloud}
        user={nextcloudUser}
        onClose={() => setNextcloudModalOpen(false)}
        onAddItems={addItems}
      />

      <SettingsModal
        isOpen={settingsModalOpen}
        settings={settings}
        onClose={() => setSettingsModalOpen(false)}
        onUpdate={setSettings}
      />
    </div>
  );
}

export default App;
