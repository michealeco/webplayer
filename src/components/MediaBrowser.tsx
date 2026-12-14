import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Cloud,
  Film,
  Folder,
  Home,
  Loader2,
  Music,
  Play,
  PlusCircle,
  RefreshCw,
  X,
} from 'lucide-react';
import type { BrowseEntry, BrowseResponse, MediaItem } from '../types/media';
import { createId, formatBytes } from '../utils/mediaUtils';

interface MediaBrowserProps {
  isOpen: boolean;
  hasNextcloud: boolean;
  user: string | null;
  onClose: () => void;
  onAddItems: (items: MediaItem[], playFirst: boolean) => void;
}

function toMediaItem(
  entry: BrowseEntry,
  authKey: string | null,
): MediaItem {
  return {
    id: createId(),
    title: entry.name,
    url: entry.url,
    kind: entry.kind ?? 'video',
    sourceKind: 'nextcloud',
    mimetype: entry.mimetype,
    size: entry.size,
    useProxy: true,
    authKey: authKey ?? undefined,
    originalShareUrl: entry.url,
    addedAt: Date.now(),
  };
}

export function MediaBrowser({
  isOpen,
  hasNextcloud,
  user,
  onClose,
  onAddItems,
}: MediaBrowserProps) {
  const [path, setPath] = useState('');
  const [currentPath, setCurrentPath] = useState('');
  const [serverUrl, setServerUrl] = useState<string | null>(null);
  const [entries, setEntries] = useState<BrowseEntry[]>([]);
  const [authKey, setAuthKey] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    if (!isOpen) return;
    setPath('');
    setCurrentPath('');
    setError(null);
    setEntries([]);
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !hasNextcloud) return;
    let cancelled = false;

    setIsLoading(true);
    setError(null);

    const params = new URLSearchParams();
    if (path) params.set('path', path);
    const query = params.toString();

    fetch(`/api/nextcloud${query ? `?${query}` : ''}`)
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as BrowseResponse | null;
        if (cancelled) return;
        if (!res.ok || !body?.ok) {
          setError(body?.error || `Request failed (HTTP ${res.status}).`);
          setEntries([]);
          setAuthKey(null);
          return;
        }
        setEntries(body.entries ?? []);
        setAuthKey(body.authKey ?? null);
        setServerUrl(body.serverUrl ?? null);
        setCurrentPath(body.path ?? '');
      })
      .catch(() => {
        if (!cancelled) {
          setError('Could not reach the player server. Is the dev server running?');
          setEntries([]);
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [hasNextcloud, isOpen, path, reloadNonce]);

  const mediaEntries = useMemo(
    () => entries.filter((entry) => !entry.isDir),
    [entries],
  );

  const host = useMemo(() => {
    if (!serverUrl) return null;
    try {
      return new URL(serverUrl).hostname;
    } catch {
      return serverUrl;
    }
  }, [serverUrl]);

  const breadcrumbs = useMemo(() => {
    const crumbs: Array<{ label: string; target: string }> = [
      { label: user ?? 'Nextcloud', target: '' },
    ];
    if (!currentPath) return crumbs;
    const segments = currentPath.split('/').filter(Boolean);
    let prefix = '';
    for (const segment of segments) {
      prefix = prefix ? `${prefix}/${segment}` : segment;
      crumbs.push({ label: segment, target: prefix });
    }
    return crumbs;
  }, [currentPath, user]);

  const playEntry = (entry: BrowseEntry) => {
    if (!authKey) {
      setError('Missing Nextcloud authorization token. Reload the folder and try again.');
      return;
    }
    onAddItems([toMediaItem(entry, authKey)], true);
    onClose();
  };

  const addAll = () => {
    if (mediaEntries.length === 0) return;
    if (!authKey) return;
    onAddItems(
      mediaEntries.map((entry) => toMediaItem(entry, authKey)),
      true,
    );
    onClose();
  };

  if (!isOpen) return null;

  const subtitle = `${user ?? 'Nextcloud'}${host ? ` · ${host}` : ''}`;

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div
        className="modal-card nc-browser"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="modal-header">
          <div className="modal-title-group">
            <Cloud size={18} />
            <div className="nc-title-text">
              <h3>My Nextcloud</h3>
              <span className="nc-subtitle">{subtitle}</span>
            </div>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={18} />
          </button>
        </div>

        {!hasNextcloud ? (
          <div className="modal-body">
            <div className="form-error">
              <AlertTriangle size={16} />
              <span>Nextcloud is not configured on the player server.</span>
            </div>
            <p className="nc-setup-hint">
              Add these lines to <code>.env</code> in the WebPlayer folder, then
              restart <code>npm run dev</code>:
            </p>
            <pre className="nc-setup-code">{`NEXTCLOUD_URL=https://your-nextcloud-host
NEXTCLOUD_USER=admin
NEXTCLOUD_APP_PASSWORD=<app password from Settings → Security>`}</pre>
            <p className="nc-setup-hint">
              Nextcloud credentials stay on the server; the browser only receives
              sealed tokens for streaming.
            </p>
          </div>
        ) : (
          <>
            <div className="nc-toolbar">
              <button
                type="button"
                className="icon-btn"
                title="Reload folder"
                onClick={() => setReloadNonce((n) => n + 1)}
              >
                <RefreshCw size={15} />
              </button>
              <nav className="nc-breadcrumbs" aria-label="Media folders">
                {breadcrumbs.map((crumb, index) => (
                  <span key={`${crumb.target}-${index}`} className="nc-crumb-wrap">
                    {index === 0 && <Home size={13} />}
                    <button
                      type="button"
                      className={`nc-crumb ${index === breadcrumbs.length - 1 ? 'current' : ''}`}
                      onClick={() => setPath(crumb.target)}
                    >
                      {crumb.label}
                    </button>
                    {index < breadcrumbs.length - 1 && (
                      <span className="nc-crumb-sep">/</span>
                    )}
                  </span>
                ))}
              </nav>
            </div>

            <div className="nc-list">
              {isLoading && (
                <div className="nc-state">
                  <Loader2 size={22} className="spin" />
                  <span>Loading folder…</span>
                </div>
              )}

              {!isLoading && error && (
                <div className="form-error">
                  <AlertTriangle size={16} />
                  <span>{error}</span>
                </div>
              )}

              {!isLoading && !error && entries.length === 0 && (
                <div className="nc-state">
                  <Folder size={22} />
                  <span>This folder has no subfolders or playable media.</span>
                </div>
              )}

              {!isLoading &&
                !error &&
                entries.map((entry) => (
                  <button
                    key={entry.path}
                    type="button"
                    className={`nc-row ${entry.isDir ? 'is-dir' : 'is-media'}`}
                    onClick={() => {
                      if (entry.isDir) {
                        setPath(entry.path);
                      } else {
                        playEntry(entry);
                      }
                    }}
                    title={entry.isDir ? `Open ${entry.name}` : `Play ${entry.name}`}
                  >
                    <span className="nc-icon">
                      {entry.isDir ? (
                        <Folder size={17} />
                      ) : entry.kind === 'audio' ? (
                        <Music size={17} />
                      ) : (
                        <Film size={17} />
                      )}
                    </span>
                    <span className="nc-name">{entry.name}</span>
                    <span className="nc-meta">
                      {entry.isDir ? 'Folder' : formatBytes(entry.size)}
                    </span>
                    {!entry.isDir && <Play size={14} className="nc-play" />}
                  </button>
                ))}
            </div>

            <div className="modal-footer nc-footer">
              <span className="nc-count">
                {mediaEntries.length} playable file
                {mediaEntries.length === 1 ? '' : 's'} in this folder
              </span>
              <div className="nc-footer-actions">
                <button type="button" className="secondary-btn" onClick={onClose}>
                  Close
                </button>
                <button
                  type="button"
                  className="primary-btn"
                  disabled={mediaEntries.length === 0 || isLoading}
                  onClick={addAll}
                >
                  <PlusCircle size={16} />
                  <span>Add all</span>
                </button>
              </div>
            </div>
          </>
        )}
      </div>
    </div>
  );
}