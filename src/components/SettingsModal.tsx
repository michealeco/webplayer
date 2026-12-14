import { Settings, X } from 'lucide-react';
import type { PlayerSettings } from '../types/media';

interface SettingsModalProps {
  isOpen: boolean;
  settings: PlayerSettings;
  onClose: () => void;
  onUpdate: (next: PlayerSettings) => void;
}

export function SettingsModal({
  isOpen,
  settings,
  onClose,
  onUpdate,
}: SettingsModalProps) {
  if (!isOpen) return null;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <div className="modal-title-group">
            <Settings size={18} />
            <h3>Player Settings</h3>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        <div className="modal-body">
          <div className="field-group">
            <label className="field-label" htmlFor="settings-skip">
              Seek Skip Interval
            </label>
            <select
              id="settings-skip"
              className="text-input"
              value={settings.skipSeconds}
              onChange={(e) =>
                onUpdate({ ...settings, skipSeconds: Number(e.target.value) })
              }
            >
              <option value={5}>5 seconds</option>
              <option value={10}>10 seconds</option>
              <option value={15}>15 seconds</option>
              <option value={30}>30 seconds</option>
            </select>
          </div>

          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={settings.defaultUseProxy}
              onChange={(e) =>
                onUpdate({ ...settings, defaultUseProxy: e.target.checked })
              }
            />
            <span>Use built-in media proxy by default for remote URLs</span>
          </label>

          <label className="checkbox-label">
            <input
              type="checkbox"
              checked={settings.visualizerEnabled}
              onChange={(e) =>
                onUpdate({ ...settings, visualizerEnabled: e.target.checked })
              }
            />
            <span>Enable real-time spectrum visualizer in Audio Mode</span>
          </label>

          <div className="shortcuts-box">
            <h4>Keyboard Shortcuts</h4>
            <div className="shortcuts-grid">
              <div><kbd>Space</kbd> / <kbd>K</kbd> Play / Pause</div>
              <div><kbd>←</kbd> / <kbd>→</kbd> Seek ±{settings.skipSeconds}s</div>
              <div><kbd>↑</kbd> / <kbd>↓</kbd> Volume ±5%</div>
              <div><kbd>M</kbd> Mute / Unmute</div>
              <div><kbd>F</kbd> Fullscreen</div>
              <div><kbd>P</kbd> Picture-in-Picture</div>
              <div><kbd>[</kbd> / <kbd>]</kbd> Speed -/+ 0.25x</div>
              <div><kbd>C</kbd> Toggle Subtitles</div>
            </div>
          </div>

          <div className="modal-footer">
            <button type="button" className="primary-btn" onClick={onClose}>
              Done
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
