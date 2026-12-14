import { useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronUp,
  Cloud,
  Film,
  Music,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import type { MediaItem } from '../types/media';
import { formatBytes } from '../utils/mediaUtils';

interface PlaylistSidebarProps {
  items: MediaItem[];
  currentId: string | null;
  hasNextcloud: boolean;
  onSelect: (id: string) => void;
  onRemove: (id: string) => void;
  onMove: (id: string, direction: 'up' | 'down') => void;
  onClear: () => void;
  onOpenNextcloud: () => void;
}

export function PlaylistSidebar({
  items,
  currentId,
  hasNextcloud,
  onSelect,
  onRemove,
  onMove,
  onClear,
  onOpenNextcloud,
}: PlaylistSidebarProps) {
  const [query, setQuery] = useState('');

  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (item) =>
        item.title.toLowerCase().includes(q) ||
        item.sourceKind.toLowerCase().includes(q),
    );
  }, [items, query]);

  return (
    <aside className="playlist-sidebar">
      <div className="sidebar-header">
        <div className="sidebar-title-row">
          <h3>Queue</h3>
          <span className="queue-count">{items.length}</span>
        </div>
        <div className="sidebar-actions">
          {hasNextcloud && (
            <button
              type="button"
              className="mini-btn"
              onClick={onOpenNextcloud}
              title="Browse Nextcloud"
            >
              <Cloud size={14} />
              <span>Cloud</span>
            </button>
          )}
          {items.length > 0 && (
            <button
              type="button"
              className="icon-btn danger-hover"
              onClick={onClear}
              title="Clear queue"
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      </div>

      {items.length > 3 && (
        <div className="sidebar-search">
          <Search size={14} />
          <input
            type="text"
            placeholder="Filter queue..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          {query && (
            <button
              type="button"
              className="icon-btn"
              onClick={() => setQuery('')}
            >
              <X size={13} />
            </button>
          )}
        </div>
      )}

      <div className="playlist-list">
        {filteredItems.length === 0 ? (
          <div className="playlist-empty">
            {items.length === 0
              ? 'Your queue is empty. Add local media or paste a Gofile / video URL.'
              : 'No matching items.'}
          </div>
        ) : (
          filteredItems.map((item, idx) => {
            const isActive = item.id === currentId;
            const sizeText = formatBytes(item.size);
            return (
              <div
                key={item.id}
                className={`playlist-item ${isActive ? 'active' : ''}`}
                onClick={() => onSelect(item.id)}
              >
                <div className="item-icon">
                  {item.kind === 'audio' ? <Music size={16} /> : <Film size={16} />}
                </div>
                <div className="item-info">
                  <div className="item-title" title={item.title}>
                    {item.title}
                  </div>
                  <div className="item-meta">
                    <span className={`source-tag source-${item.sourceKind}`}>
                      {item.sourceKind.toUpperCase()}
                    </span>
                    {sizeText && <span>{sizeText}</span>}
                    {item.subtitles && item.subtitles.length > 0 && (
                      <span>CC</span>
                    )}
                  </div>
                </div>
                <div
                  className="item-controls"
                  onClick={(e) => e.stopPropagation()}
                >
                  {!query && (
                    <>
                      <button
                        type="button"
                        className="tiny-icon-btn"
                        disabled={idx === 0}
                        onClick={() => onMove(item.id, 'up')}
                        title="Move up"
                      >
                        <ChevronUp size={13} />
                      </button>
                      <button
                        type="button"
                        className="tiny-icon-btn"
                        disabled={idx === filteredItems.length - 1}
                        onClick={() => onMove(item.id, 'down')}
                        title="Move down"
                      >
                        <ChevronDown size={13} />
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="tiny-icon-btn danger-hover"
                    onClick={() => onRemove(item.id)}
                    title="Remove from queue"
                  >
                    <X size={13} />
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
