import { useEffect, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertCircle,
  Cloud,
  Film,
  FolderOpen,
  Loader2,
  RefreshCw,
  ShieldCheck,
} from 'lucide-react';
import type { MediaItem } from '../types/media';
import { buildPlayableUrl, isHlsUrl } from '../utils/mediaUtils';
import { AudioVisualizer } from './AudioVisualizer';

interface VideoStageProps {
  currentItem: MediaItem | null;
  videoRef: React.RefObject<HTMLVideoElement | null>;
  isPlaying: boolean;
  volume: number;
  isMuted: boolean;
  playbackRate: number;
  activeSubtitleId: string | null;
  visualizerEnabled: boolean;
  hasNextcloud: boolean;
  onPlayStateChange: (playing: boolean) => void;
  onTimeUpdate: (time: number) => void;
  onDurationChange: (duration: number) => void;
  onBufferedChange: (bufferedEnd: number) => void;
  onEnded: () => void;
  onTogglePlay: () => void;
  onToggleFullscreen: () => void;
  onDropFiles: (files: FileList) => void;
  onOpenNextcloud: () => void;
  onToggleProxyForCurrent: () => void;
}

export function VideoStage({
  currentItem,
  videoRef,
  isPlaying,
  volume,
  isMuted,
  playbackRate,
  activeSubtitleId,
  visualizerEnabled,
  hasNextcloud,
  onPlayStateChange,
  onTimeUpdate,
  onDurationChange,
  onBufferedChange,
  onEnded,
  onTogglePlay,
  onToggleFullscreen,
  onDropFiles,
  onOpenNextcloud,
  onToggleProxyForCurrent,
}: VideoStageProps) {
  const [isBuffering, setIsBuffering] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isDraggingOver, setIsDraggingOver] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);
  const hlsRef = useRef<Hls | null>(null);

  const playableUrl = currentItem ? buildPlayableUrl(currentItem) : '';
  const shouldUseCorsAttr =
    !currentItem || currentItem.sourceKind === 'local' || Boolean(currentItem.useProxy);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;

    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }

    setErrorMessage(null);

    if (!currentItem || !playableUrl) {
      video.removeAttribute('src');
      video.load();
      setIsBuffering(false);
      return;
    }

    setIsBuffering(true);

    const hlsSource = isHlsUrl(currentItem.url, currentItem.mimetype);

    if (hlsSource && Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;
      hls.loadSource(playableUrl);
      hls.attachMedia(video);

      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        setIsBuffering(false);
        void video.play().catch(() => {});
      });

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          setIsBuffering(false);
          setErrorMessage(
            `HLS playback error (${data.details || 'network/media error'}).`,
          );
        }
      });

      return () => {
        hls.destroy();
        hlsRef.current = null;
      };
    }

    video.src = playableUrl;
    video.load();
    void video.play().catch(() => {
      // Autoplay might be blocked if user hasn't interacted yet; ready to play on click
    });

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
    };
  }, [currentItem?.id, playableUrl, reloadNonce]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.volume = volume;
    video.muted = isMuted;
  }, [volume, isMuted, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    video.playbackRate = playbackRate;
  }, [playbackRate, videoRef]);

  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const tracks = video.textTracks;
    const subtitles = currentItem?.subtitles ?? [];
    for (let i = 0; i < tracks.length; i += 1) {
      const matchingSub = subtitles[i];
      tracks[i].mode =
        matchingSub && matchingSub.id === activeSubtitleId ? 'showing' : 'hidden';
    }
  }, [activeSubtitleId, currentItem?.subtitles, videoRef]);

  const handleDragOver = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    e.preventDefault();
    if (!e.currentTarget.contains(e.relatedTarget as Node)) {
      setIsDraggingOver(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDraggingOver(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      onDropFiles(e.dataTransfer.files);
    }
  };

  const isAudio = currentItem?.kind === 'audio';

  return (
    <div
      className={`video-stage ${isDraggingOver ? 'dragging' : ''}`}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      <video
        ref={videoRef}
        className={`media-element ${isAudio ? 'audio-hidden' : ''}`}
        playsInline
        preload="metadata"
        crossOrigin={shouldUseCorsAttr ? 'anonymous' : undefined}
        onClick={() => {
          if (currentItem && !isAudio) onTogglePlay();
        }}
        onDoubleClick={() => {
          if (currentItem && !isAudio) onToggleFullscreen();
        }}
        onPlay={() => onPlayStateChange(true)}
        onPause={() => onPlayStateChange(false)}
        onWaiting={() => setIsBuffering(true)}
        onCanPlay={() => setIsBuffering(false)}
        onPlaying={() => {
          setIsBuffering(false);
          setErrorMessage(null);
        }}
        onTimeUpdate={(e) => {
          const el = e.currentTarget;
          onTimeUpdate(el.currentTime);
          if (el.buffered.length > 0) {
            onBufferedChange(el.buffered.end(el.buffered.length - 1));
          }
        }}
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration)) {
            onDurationChange(el.duration);
          }
          el.playbackRate = playbackRate;
          el.volume = volume;
          el.muted = isMuted;
        }}
        onEnded={onEnded}
        onError={() => {
          setIsBuffering(false);
          const video = videoRef.current;
          const code = video?.error?.code;
          let detail = 'Could not decode or load this media stream.';
          if (code === MediaError.MEDIA_ERR_NETWORK) {
            detail = 'Network error while streaming this media.';
          } else if (code === MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED) {
            detail =
              'Format not supported by this browser or source blocked the request (CORS/hotlink protection).';
          }
          setErrorMessage(detail);
        }}
      >
        {(currentItem?.subtitles ?? []).map((sub) => (
          <track
            key={sub.id}
            kind="subtitles"
            label={sub.label}
            src={sub.src}
            srcLang={sub.srclang || 'en'}
            default={sub.id === activeSubtitleId}
          />
        ))}
      </video>

      {currentItem && isAudio && (
        <div className="stage-audio-overlay" onClick={onTogglePlay}>
          <AudioVisualizer
            mediaElement={videoRef.current}
            isPlaying={isPlaying}
            enabled={visualizerEnabled}
            title={currentItem.title}
          />
        </div>
      )}

      {!currentItem && (
        <div className="empty-stage">
          <div className="empty-icon-wrap">
            <Film size={40} />
          </div>
          <h2>Drop a video or audio file, or browse your Nextcloud</h2>
          <p>
            Play anything from your Nextcloud library — MP4, WebM, MKV, MP3,
            FLAC, HLS. Drag files onto this window or pick them from Nextcloud.
          </p>
          <div className="empty-actions">
            {hasNextcloud && (
              <button
                type="button"
                className="primary-btn"
                onClick={onOpenNextcloud}
              >
                <Cloud size={17} />
                <span>Browse Nextcloud</span>
              </button>
            )}
          </div>
        </div>
      )}

      {currentItem && isBuffering && !errorMessage && (
        <div className="stage-status-overlay">
          <Loader2 size={36} className="spin" />
        </div>
      )}

      {errorMessage && (
        <div className="stage-error-overlay">
          <AlertCircle size={32} className="error-icon" />
          <h3>Playback Issue</h3>
          <p>{errorMessage}</p>
          <div className="error-actions">
            <button
              type="button"
              className="secondary-btn"
              onClick={() => {
                setErrorMessage(null);
                setReloadNonce((n) => n + 1);
              }}
            >
              <RefreshCw size={15} />
              <span>Retry</span>
            </button>
            {currentItem && currentItem.sourceKind !== 'local' && (
              <button
                type="button"
                className="primary-btn"
                onClick={() => {
                  setErrorMessage(null);
                  onToggleProxyForCurrent();
                }}
              >
                <ShieldCheck size={15} />
                <span>
                  {currentItem.useProxy
                    ? 'Try Direct (No Proxy)'
                    : 'Retry via Media Proxy'}
                </span>
              </button>
            )}
          </div>
        </div>
      )}

      {isDraggingOver && (
        <div className="drop-overlay">
          <FolderOpen size={44} />
          <span>Drop media or .srt / .vtt subtitle files to load</span>
        </div>
      )}
    </div>
  );
}
