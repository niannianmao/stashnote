import { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X } from 'lucide-react';
import { api } from '../api';
import type { TranslationKey } from '../i18n';

interface Props {
  tags: string[];
  onChange: (tags: string[]) => void;
  t: (key: TranslationKey) => string;
}

export function TagPicker({ tags, onChange, t }: Props) {
  const [available, setAvailable] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    api.listTags().then(setAvailable).catch(() => setAvailable([]));
  }, [open, tags.length]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, []);

  const options = useMemo(() => {
    const keyword = custom.trim().toLowerCase();
    return available.filter(
      (tag) => !tags.includes(tag) && (!keyword || tag.toLowerCase().includes(keyword)),
    );
  }, [available, tags, custom]);

  const add = (tag: string) => {
    const value = tag.trim();
    if (!value || tags.includes(value)) return;
    onChange([...tags, value]);
    setCustom('');
  };

  const remove = (tag: string) => onChange(tags.filter((item) => item !== tag));

  return (
    <div className="tag-picker" ref={rootRef}>
      <div className="tag-picker-control" onClick={() => setOpen(!open)}>
        <div className="tag-picker-values">
          {tags.length === 0 && <span className="tag-placeholder">{t('tags')}</span>}
          {tags.map((tag) => (
            <span className="tag-chip" key={tag}>
              {tag}
              <button type="button" onClick={(e) => { e.stopPropagation(); remove(tag); }}><X size={11} /></button>
            </span>
          ))}
        </div>
        <ChevronDown size={14} className={open ? 'rotated' : ''} />
      </div>
      {open && (
        <div className="tag-picker-menu">
          {options.length > 0 ? options.map((tag) => (
            <button type="button" key={tag} onClick={(e) => { e.stopPropagation(); add(tag); }}>{tag}</button>
          )) : <div className="tag-menu-empty">{t('noResult')}</div>}
          <form className="tag-custom" onSubmit={(e) => { e.preventDefault(); add(custom); }}>
            <input value={custom} onChange={(e) => setCustom(e.target.value)} placeholder={t('customTag')} />
            <button type="submit">+</button>
          </form>
        </div>
      )}
    </div>
  );
}
