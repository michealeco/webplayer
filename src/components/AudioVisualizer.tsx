import { useEffect, useRef } from 'react';

interface AudioVisualizerProps {
  mediaElement: HTMLVideoElement | null;
  isPlaying: boolean;
  enabled: boolean;
  title: string;
}

const sourceNodeMap = new WeakMap<
  HTMLMediaElement,
  { ctx: AudioContext; analyser: AnalyserNode }
>();

export function AudioVisualizer({
  mediaElement,
  isPlaying,
  enabled,
  title,
}: AudioVisualizerProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !enabled) return;

    const ctx2d = canvas.getContext('2d');
    if (!ctx2d) return;

    let analyser: AnalyserNode | null = null;
    let audioCtx: AudioContext | null = null;

    if (mediaElement) {
      try {
        const existing = sourceNodeMap.get(mediaElement);
        if (existing) {
          audioCtx = existing.ctx;
          analyser = existing.analyser;
        } else {
          const AudioContextCtor =
            window.AudioContext ||
            (window as unknown as { webkitAudioContext: typeof AudioContext })
              .webkitAudioContext;
          if (AudioContextCtor) {
            const createdCtx = new AudioContextCtor();
            const createdAnalyser = createdCtx.createAnalyser();
            createdAnalyser.fftSize = 128;
            createdAnalyser.smoothingTimeConstant = 0.82;
            const source = createdCtx.createMediaElementSource(mediaElement);
            source.connect(createdAnalyser);
            createdAnalyser.connect(createdCtx.destination);
            sourceNodeMap.set(mediaElement, {
              ctx: createdCtx,
              analyser: createdAnalyser,
            });
            audioCtx = createdCtx;
            analyser = createdAnalyser;
          }
        }

        if (isPlaying && audioCtx && audioCtx.state === 'suspended') {
          void audioCtx.resume().catch(() => {});
        }
      } catch {
        analyser = null;
      }
    }

    const bufferLength = analyser ? analyser.frequencyBinCount : 48;
    const dataArray = new Uint8Array(bufferLength);
    let rafId = 0;
    let phase = 0;

    const resize = () => {
      const dpr = window.devicePixelRatio || 1;
      const rect = canvas.getBoundingClientRect();
      canvas.width = Math.max(1, Math.floor(rect.width * dpr));
      canvas.height = Math.max(1, Math.floor(rect.height * dpr));
      ctx2d.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    resize();
    window.addEventListener('resize', resize);

    const draw = () => {
      const rect = canvas.getBoundingClientRect();
      const width = rect.width;
      const height = rect.height;
      ctx2d.clearRect(0, 0, width, height);

      let hasSignal = false;
      if (analyser) {
        analyser.getByteFrequencyData(dataArray);
        for (let i = 0; i < dataArray.length; i += 1) {
          if (dataArray[i] > 2) {
            hasSignal = true;
            break;
          }
        }
      }

      const barCount = Math.min(48, bufferLength);
      const gap = 5;
      const totalGap = gap * (barCount - 1);
      const barWidth = Math.max(3, (width - totalGap) / barCount);
      const gradient = ctx2d.createLinearGradient(0, height, 0, 0);
      gradient.addColorStop(0, '#6366f1');
      gradient.addColorStop(0.55, '#a855f7');
      gradient.addColorStop(1, '#ec4899');

      phase += isPlaying ? 0.06 : 0.015;

      for (let i = 0; i < barCount; i += 1) {
        let normalized = 0.08;
        if (hasSignal) {
          normalized = Math.max(0.06, dataArray[i] / 255);
        } else if (isPlaying) {
          normalized =
            0.16 +
            0.28 *
              Math.abs(
                Math.sin(phase + i * 0.35) * Math.cos(phase * 0.5 + i * 0.12),
              );
        } else {
          normalized = 0.07 + 0.04 * Math.sin(phase + i * 0.3);
        }

        const barHeight = Math.max(6, normalized * (height * 0.82));
        const x = i * (barWidth + gap);
        const y = height - barHeight;

        ctx2d.fillStyle = gradient;
        ctx2d.beginPath();
        const radius = Math.min(barWidth / 2, 6);
        ctx2d.roundRect(x, y, barWidth, barHeight, radius);
        ctx2d.fill();
      }

      rafId = requestAnimationFrame(draw);
    };

    rafId = requestAnimationFrame(draw);

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [mediaElement, isPlaying, enabled]);

  return (
    <div className="audio-stage">
      <div className={`audio-disc ${isPlaying ? 'spinning' : ''}`}>
        <div className="audio-disc-inner">
          <div className="audio-disc-core" />
        </div>
      </div>
      <div className="audio-meta">
        <span className="audio-badge">AUDIO MODE</span>
        <h2 className="audio-title">{title}</h2>
      </div>
      {enabled && <canvas ref={canvasRef} className="audio-canvas" />}
    </div>
  );
}
