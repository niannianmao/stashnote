import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Plus, Tag, X } from 'lucide-react';
import { api } from '../api';
import type { TranslationKey } from '../i18n';

interface Props {
  tags: string[];
  onChange: (tags: string[]) => void;
  t: (key: TranslationKey) => string;
  mobile?: boolean;
}

export function TagPicker({ tags, onChange, t, mobile = false }: Props) {
  const [available, setAvailable] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!open) return;
    api.listTags().then(setAvailable).catch(() => setAvailable([]));
  }, [open, tags.length]);

  useEffect(() => {
    if (mobile || !open) return;
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [mobile, open]);

  const allCandidates = useMemo(() => {
    const merged = Array.from(new Set([...tags, ...available]));
    const keyword = custom.trim().toLowerCase();
    const filtered = keyword
      ? merged.filter((tag) => tag.toLowerCase().includes(keyword))
      : merged;
    return filtered.sort((a, b) => {
      const aSel = tags.includes(a) ? 0 : 1;
      const bSel = tags.includes(b) ? 0 : 1;
      if (aSel !== bSel) return aSel - bSel;
      return a.localeCompare(b);
    });
  }, [available, tags, custom]);

  const trimmedCustom = custom.trim();
  const canCreate = Boolean(
    trimmedCustom && !available.includes(trimmedCustom) && !tags.includes(trimmedCustom),
  );

  const toggle = (tag: string) => {
    if (tags.includes(tag)) {
      onChange(tags.filter((item) => item !== tag));
    } else {
      onChange([...tags, tag]);
    }
  };

  const add = (tag: string) => {
    const value = tag.trim();
    if (!value) return;
    if (!tags.includes(value)) onChange([...tags, value]);
    if (!available.includes(value)) setAvailable((prev) => [...prev, value]);
    setCustom('');
  };

  const remove = (tag: string) => onChange(tags.filter((item) => item !== tag));

  if (mobile) {
    return (
      <div className="tag-picker is-mobile" ref={rootRef}>
        <div
          className="tag-picker-control"
          onClick={() => {
            setCustom('');
            setOpen(true);
          }}
        >
          <div className="tag-picker-values">
            {tags.length === 0 ? (
              <span className="tag-placeholder">
                <Tag size={13} />{t('addOrSelectTags')}
              </span>
            ) : (
              tags.map((tag) => (
                <span className="tag-chip" key={tag}>
                  #{tag}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      remove(tag);
                    }}
                    aria-label={t('delete')}
                  >
                    <X size={11} />
                  </button>
                </span>
              ))
            )}
          </div>
          <span className="tag-picker-trigger-btn">
            <Plus size={15} />
          </span>
        </div>

        {open && (
          <div className="mobile-sheet-backdrop is-top" onClick={() => setOpen(false)}>
            <div className="mobile-sheet tag-picker-sheet" onClick={(e) => e.stopPropagation()}>
              <div className="sheet-handle" />
              <div className="mobile-sheet-head">
                <h3>
                  {t('tags')}
                  {tags.length > 0 ? ` (${tags.length})` : ''}
                </h3>
                <button
                  type="button"
                  className="icon-btn"
                  onClick={() => setOpen(false)}
                  aria-label="Close"
                >
                  <X size={18} />
                </button>
              </div>

              <form
                className="tag-custom"
                onSubmit={(e) => {
                  e.preventDefault();
                  add(custom);
                }}
              >
                <input
                  value={custom}
                  onChange={(e) => setCustom(e.target.value)}
                  placeholder={t('searchTags')}
                />
                <button type="submit" className="primary" disabled={!trimmedCustom}>
                  <Plus size={15} />
                </button>
              </form>

              {canCreate && (
                <button
                  type="button"
                  className="tag-create-row"
                  onClick={() => add(trimmedCustom)}
                >
                  <Plus size={14} />
                  <span>{t('createTag')} 「{trimmedCustom}」</span>
                </button>
              )}

              <div className="tag-wall">
                {allCandidates.length > 0 ? (
                  allCandidates.map((tag) => {
                    const selected = tags.includes(tag);
                    return (
                      <button
                        type="button"
                        key={tag}
                        className={`tag-wall-chip ${selected ? 'selected' : ''}`}
                        onClick={() => toggle(tag)}
                      >
                        {selected && <Check size={12} />}
                        <span>#{tag}</span>
                      </button>
                    );
                  })
                ) : (
                  <div className="tag-menu-empty">{t('noTags')}</div>
                )}
              </div>

              <div className="tag-sheet-foot">
                <button
                  type="button"
                  className="primary full-btn"
                  onClick={() => setOpen(false)}
                >
                  {t('done')}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="tag-picker" ref={rootRef}>
      <div
        className={`tag-picker-control ${open ? 'focused' : ''}`}
        onClick={() => {
          setOpen(true);
          inputRef.current?.focus();
        }}
      >
        <div className="tag-picker-values">
          {tags.map((tag) => (
            <span className="tag-chip" key={tag}>
              #{tag}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  remove(tag);
                }}
              >
                <X size={11} />
              </button>
            </span>
          ))}
          <input
            ref={inputRef}
            className="tag-inline-input"
            value={custom}
            onFocus={() => setOpen(true)}
            onChange={(e) => setCustom(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                if (trimmedCustom) add(trimmedCustom);
              } else if (e.key === 'Backspace' && !custom && tags.length > 0) {
                remove(tags[tags.length - 1]);
              } else if (e.key === 'Escape') {
                setOpen(false);
                inputRef.current?.blur();
              }
            }}
            placeholder={tags.length === 0 ? t('searchTags') : '+'}
          />
        </div>
      </div>

      {open && (
        <div className="tag-picker-wall-panel">
          {canCreate && (
            <button
              type="button"
              className="tag-create-row"
              onClick={() => add(trimmedCustom)}
            >
              <Plus size={13} />
              <span>{t('createTag')} 「{trimmedCustom}」</span>
            </button>
          )}
          <div className="tag-wall">
            {allCandidates.length > 0 ? (
              allCandidates.map((tag) => {
                const selected = tags.includes(tag);
                return (
                  <button
                    type="button"
                    key={tag}
                    className={`tag-wall-chip ${selected ? 'selected' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      toggle(tag);
                    }}
                  >
                    {selected && <Check size={11} />}
                    <span>#{tag}</span>
                  </button>
                );
              })
            ) : (
              <div className="tag-menu-empty">{t('noTags')}</div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
