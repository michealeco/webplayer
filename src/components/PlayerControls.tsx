import { useEffect, useRef, useState } from 'react';
import {
  Captions,
  Maximize,
  Minimize,
  Pause,
  PictureInPicture2,
  Play,
  Repeat,
  Repeat1,
  RotateCcw,
  RotateCw,
  ShieldCheck,
  Shuffle,
  SkipBack,
  SkipForward,
  Upload,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { MediaItem, RepeatMode } from '../types/media';
import { formatTime } from '../utils/mediaUtils';

interface PlayerControlsProps {
  currentItem: MediaItem | null;
  isPlaying: boolean;
  currentTime: number;
  duration: number;
  bufferedEnd: number;
  volume: number;
  isMuted: boolean;
  playbackRate: number;
  repeatMode: RepeatMode;
  shuffle: boolean;
  isFullscreen: boolean;
  activeSubtitleId: string | null;
  skipSeconds: number;
  hasPrev: boolean;
  hasNext: boolean;
  onTogglePlay: () => void;
  onSeek: (time: number) => void;
  onSkip: (delta: number) => void;
  onPrev: () => void;
  onNext: () => void;
  onVolumeChange: (volume: number) => void;
  onToggleMute: () => void;
  onPlaybackRateChange: (rate: number) => void;
  onCycleRepeat: () => void;
  onToggleShuffle: () => void;
  onToggleFullscreen: () => void;
  onTogglePip: () => void;
  onSelectSubtitle: (trackId: string | null) => void;
  onUploadSubtitle: (file: File) => void;
  onToggleProxyForCurrent: () => void;
}

const SPEED_OPTIONS = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 2, 3];

export function PlayerControls({
  currentItem,
  isPlaying,
  currentTime,
  duration,
  bufferedEnd,
  volume,
  isMuted,
  playbackRate,
  repeatMode,
  shuffle,
  isFullscreen,
  activeSubtitleId,
  skipSeconds,
  hasPrev,
  hasNext,
  onTogglePlay,
  onSeek,
  onSkip,
  onPrev,
  onNext,
  onVolumeChange,
  onToggleMute,
  onPlaybackRateChange,
  onCycleRepeat,
  onToggleShuffle,
  onToggleFullscreen,
  onTogglePip,
  onSelectSubtitle,
  onUploadSubtitle,
  onToggleProxyForCurrent,
}: PlayerControlsProps) {
  const progressRef = useRef<HTMLDivElement | null>(null);
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const hideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hoverTime, setHoverTime] = useState<number | null>(null);
  const [hoverPercent, setHoverPercent] = useState(0);
  const [showSpeedMenu, setShowSpeedMenu] = useState(false);
  const [showSubtitleMenu, setShowSubtitleMenu] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);

  // Auto-hide controls in fullscreen when playing
  const showControls = () => {
    setControlsVisible(true);
    if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    if (isFullscreen && isPlaying && duration > 0) {
      hideTimerRef.current = setTimeout(() => setControlsVisible(false), 3000);
    }
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    showControls();
    const { time, pct } = computeTimeFromPointer(e.clientX);
    setHoverTime(duration > 0 ? time : null);
    setHoverPercent(pct);
    if (e.buttons === 1 && duration > 0) {
      onSeek(time);
    }
  };

  useEffect(() => {
    const onMove = () => showControls();
    const onKeyDown = (e: KeyboardEvent) => {
      if ([' ', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'f', 'F', 'm', 'M'].includes(e.key)) {
        showControls();
      }
    };
    const root = controlsRef.current?.ownerDocument;
    root?.addEventListener('pointermove', onMove, { passive: true });
    root?.addEventListener('keydown', onKeyDown);
    if (isFullscreen && isPlaying && duration > 0) showControls();
    return () => {
      root?.removeEventListener('pointermove', onMove);
      root?.removeEventListener('keydown', onKeyDown);
      if (hideTimerRef.current) clearTimeout(hideTimerRef.current);
    };
  }, [isFullscreen, isPlaying, duration]);

  const progressPercent = duration > 0 ? Math.min(100, (currentTime / duration) * 100) : 0;
  const bufferedPercent = duration > 0 ? Math.min(100, (bufferedEnd / duration) * 100) : 0;

  const computeTimeFromPointer = (clientX: number) => {
    const el = progressRef.current;
    if (!el || duration <= 0) return { time: 0, pct: 0 };
    const rect = el.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
    return { time: ratio * duration, pct: ratio * 100 };
  };

  const handleScrubPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!currentItem || duration <= 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { time } = computeTimeFromPointer(e.clientX);
    onSeek(time);
  };

  const handleScrubPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const { time, pct } = computeTimeFromPointer(e.clientX);
    setHoverTime(duration > 0 ? time : null);
    setHoverPercent(pct);
    if (e.buttons === 1 && duration > 0) {
      onSeek(time);
    }
  };

  const subtitles = currentItem?.subtitles ?? [];

  return (
    <div
      ref={controlsRef}
      className={`controls-bar ${controlsVisible ? 'visible' : 'hidden'}`}
      onPointerMove={handlePointerMove}
      onPointerEnter={showControls}
    >
      <div
        ref={progressRef}
        className="seekbar-wrapper"
        onPointerDown={handleScrubPointerDown}
        onPointerMove={handleScrubPointerMove}
        onPointerLeave={() => setHoverTime(null)}
        role="slider"
        aria-label="Seek timeline"
        aria-valuemin={0}
        aria-valuemax={Math.floor(duration || 0)}
        aria-valuenow={Math.floor(currentTime || 0)}
        tabIndex={0}
      >
        {hoverTime !== null && (
          <div
            className="seek-tooltip"
            style={{ left: `${hoverPercent}%` }}
          >
            {formatTime(hoverTime)}
          </div>
        )}
        <div className="seekbar-track">
          <div
            className="seekbar-buffered"
            style={{ width: `${bufferedPercent}%` }}
          />
          <div
            className="seekbar-fill"
            style={{ width: `${progressPercent}%` }}
          />
          <div
            className="seekbar-thumb"
            style={{ left: `${progressPercent}%` }}
          />
        </div>
      </div>

      <div className="controls-row">
        <div className="controls-left">
          <button
            type="button"
            className="icon-btn"
            onClick={onPrev}
            disabled={!hasPrev}
            title="Previous track"
          >
            <SkipBack size={18} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => onSkip(-skipSeconds)}
            disabled={!currentItem}
            title={`Back ${skipSeconds}s (J / Left)`}
          >
            <RotateCcw size={17} />
          </button>

          <button
            type="button"
            className="play-btn"
            onClick={onTogglePlay}
            disabled={!currentItem}
            title="Play / Pause (Space)"
          >
            {isPlaying ? <Pause size={20} fill="currentColor" /> : <Play size={20} fill="currentColor" />}
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() => onSkip(skipSeconds)}
            disabled={!currentItem}
            title={`Forward ${skipSeconds}s (L / Right)`}
          >
            <RotateCw size={17} />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={onNext}
            disabled={!hasNext}
            title="Next track"
          >
            <SkipForward size={18} />
          </button>

          <div className="volume-group">
            <button
              type="button"
              className="icon-btn"
              onClick={onToggleMute}
              title="Mute (M)"
            >
              {isMuted || volume === 0 ? <VolumeX size={18} /> : <Volume2 size={18} />}
            </button>
            <input
              type="range"
              className="volume-slider"
              min={0}
              max={1}
              step={0.01}
              value={isMuted ? 0 : volume}
              onChange={(e) => onVolumeChange(Number(e.target.value))}
              aria-label="Volume"
            />
          </div>

          <span className="time-readout">
            {formatTime(currentTime)} <span className="time-sep">/</span> {formatTime(duration)}
          </span>
        </div>

        <div className="controls-right">
          {currentItem && currentItem.sourceKind !== 'local' && (
            <button
              type="button"
              className={`pill-btn ${currentItem.useProxy ? 'active' : ''}`}
              onClick={onToggleProxyForCurrent}
              title="Toggle built-in media proxy (helps with CORS & Gofile streams)"
            >
              <ShieldCheck size={14} />
              <span>{currentItem.useProxy ? 'Proxy On' : 'Direct'}</span>
            </button>
          )}

          <button
            type="button"
            className={`icon-btn ${shuffle ? 'active-icon' : ''}`}
            onClick={onToggleShuffle}
            title="Shuffle queue"
          >
            <Shuffle size={17} />
          </button>

          <button
            type="button"
            className={`icon-btn ${repeatMode !== 'off' ? 'active-icon' : ''}`}
            onClick={onCycleRepeat}
            title={`Repeat: ${repeatMode}`}
          >
            {repeatMode === 'one' ? <Repeat1 size={17} /> : <Repeat size={17} />}
          </button>

          <div className="menu-anchor">
            <button
              type="button"
              className={`pill-btn ${playbackRate !== 1 ? 'active' : ''}`}
              onClick={() => {
                setShowSpeedMenu((prev) => !prev);
                setShowSubtitleMenu(false);
              }}
              title="Playback speed ([ / ])"
            >
              {playbackRate}x
            </button>
            {showSpeedMenu && (
              <div className="popover-menu">
                <div className="popover-title">Playback Speed</div>
                {SPEED_OPTIONS.map((rate) => (
                  <button
                    key={rate}
                    type="button"
                    className={`popover-item ${playbackRate === rate ? 'selected' : ''}`}
                    onClick={() => {
                      onPlaybackRateChange(rate);
                      setShowSpeedMenu(false);
                    }}
                  >
                    <span>{rate === 1 ? '1x (Normal)' : `${rate}x`}</span>
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="menu-anchor">
            <button
              type="button"
              className={`icon-btn ${activeSubtitleId ? 'active-icon' : ''}`}
              onClick={() => {
                setShowSubtitleMenu((prev) => !prev);
                setShowSpeedMenu(false);
              }}
              disabled={!currentItem}
              title="Subtitles / Captions (C)"
            >
              <Captions size={18} />
            </button>
            {showSubtitleMenu && (
              <div className="popover-menu popover-wide">
                <div className="popover-title">Subtitles (.vtt / .srt)</div>
                <button
                  type="button"
                  className={`popover-item ${activeSubtitleId === null ? 'selected' : ''}`}
                  onClick={() => {
                    onSelectSubtitle(null);
                    setShowSubtitleMenu(false);
                  }}
                >
                  Off
                </button>
                {subtitles.map((sub) => (
                  <button
                    key={sub.id}
                    type="button"
                    className={`popover-item ${activeSubtitleId === sub.id ? 'selected' : ''}`}
                    onClick={() => {
                      onSelectSubtitle(sub.id);
                      setShowSubtitleMenu(false);
                    }}
                  >
                    {sub.label}
                  </button>
                ))}
                <button
                  type="button"
                  className="popover-item upload-sub-btn"
                  onClick={() => subtitleInputRef.current?.click()}
                >
                  <Upload size={14} />
                  <span>Load .srt or .vtt file...</span>
                </button>
              </div>
            )}
            <input
              ref={subtitleInputRef}
              type="file"
              accept=".srt,.vtt"
              hidden
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) {
                  onUploadSubtitle(file);
                  setShowSubtitleMenu(false);
                }
                e.target.value = '';
              }}
            />
          </div>

          {currentItem?.kind === 'video' && (
            <button
              type="button"
              className="icon-btn"
              onClick={onTogglePip}
              title="Picture-in-Picture (P)"
            >
              <PictureInPicture2 size={18} />
            </button>
          )}

          <button
            type="button"
            className="icon-btn"
            onClick={onToggleFullscreen}
            title="Fullscreen (F)"
          >
            {isFullscreen ? <Minimize size={18} /> : <Maximize size={18} />}
          </button>
        </div>
      </div>
    </div>
  );
}
