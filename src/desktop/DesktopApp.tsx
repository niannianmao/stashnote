import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';
import {
  Home, Settings as SettingsIcon, Pin, PinOff, Trash2,
  RotateCcw, Download, Upload, Languages, Sun, Moon, Search, Plus, X,
  AlertTriangle, Check, Info, Copy, ExternalLink, Pencil, Cloud, RefreshCw, FolderOpen,
  SlidersHorizontal, Tag, Eye, ArrowUpDown,
} from 'lucide-react';
import { api } from '../api';
import { RecordEditor } from '../components/RecordEditor';
import { AccountCard } from '../components/AccountCard';
import { TypeIcon } from '../components/TypeIcon';
import { HighlightText } from '../components/HighlightText';
import { NotePreview } from '../components/NotePreview';
import {
  arr, base64ToBytes, bytesToBase64, copyText, EMPTY_SYNC, formatDate, getCredentials,
  htmlToText, makeTranslator, newCredential, normalizeSync, notePreview, openExternalUrl, str,
} from '../shared';
import type {
  Lang, RecordInput, RecordType, SortMode, StashRecord, Stats, SyncPreview, SyncSettings, SyncStatus, TagStat, Theme,
} from '../types';
import './desktop.css';

type Page = 'home' | 'settings';
type Filter = 'all' | RecordType;
type Modal =
  | { kind: 'import'; data: string }
  | { kind: 'recycle' }
  | { kind: 'tags' }
  | { kind: 'new' }
  | null;

type ConfirmState = {
  title: string;
  message: string;
  danger?: boolean;
  action: () => Promise<void>;
} | null;

interface Props {
  lang: Lang;
  theme: Theme;
  onLang: (lang: Lang) => void;
  onTheme: (theme: Theme) => void;
}

function buildRecordInput(rec: StashRecord): RecordInput {
  return {
    id: rec.id,
    type: rec.type as RecordType,
    title: rec.title,
    tags: rec.tags,
    payload: rec.payload,
    search_text: rec.type === 'note'
      ? (str(rec.payload, 'text') || htmlToText(str(rec.payload, 'html')))
      : [
          str(rec.payload, 'site'),
          str(rec.payload, 'url'),
          str(rec.payload, 'remark'),
          ...getCredentials(rec.payload).flatMap((c) => [c.label, c.username]),
        ].join(' '),
  };
}

export function DesktopApp({ lang, theme, onLang, onTheme }: Props) {
  const t = useMemo(() => makeTranslator(lang), [lang]);

  const [page, setPage] = useState<Page>('home');
  const [records, setRecords] = useState<StashRecord[]>([]);
  const [deleted, setDeleted] = useState<StashRecord[]>([]);
  const [tagStats, setTagStats] = useState<TagStat[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    const saved = localStorage.getItem('stashnote-sort');
    return saved === 'created' || saved === 'title' ? saved : 'updated';
  });
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [tagFilterOpen, setTagFilterOpen] = useState(false);
  const [tagSearch, setTagSearch] = useState('');
  const [editingTag, setEditingTag] = useState<{ name: string; value: string } | null>(null);
  const [detail, setDetail] = useState<StashRecord | null>(null);
  const [accountEditing, setAccountEditing] = useState(false);
  const [notePreviewMode, setNotePreviewMode] = useState(false);
  const [recycleRetention, setRecycleRetention] = useState<number>(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [stats, setStats] = useState<Stats | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [syncForm, setSyncForm] = useState<SyncSettings>(EMPTY_SYNC);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [conflict, setConflict] = useState<{
    preview: SyncPreview;
    choices: Record<string, string>;
  } | null>(null);

  const skipSaveRef = useRef(false);
  const isDirtyRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const detailRef = useRef<StashRecord | null>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const tagFilterRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('stashnote-theme', theme);
  }, [theme]);

  useEffect(() => {
    localStorage.setItem('stashnote-lang', lang);
  }, [lang]);

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => setDebouncedQuery(query), 150);
    return () => window.clearTimeout(timer);
  }, [query]);

  const refresh = useCallback(async () => {
    try {
      const [list, stat, deletedList, tagsList] = await Promise.all([
        api.listRecords(filter === 'all' ? null : filter, debouncedQuery || null),
        api.getStats(),
        api.listDeletedRecords(),
        api.listTagStats(),
      ]);
      setRecords(list);
      setStats(stat);
      setDeleted(deletedList);
      setTagStats(tagsList);
      setActiveTags((prev) => {
        const next = prev.filter((tag) => tagsList.some((item) => item.name === tag));
        return next.length === prev.length ? prev : next;
      });
    } catch (e) {
      notify(String(e), true);
    }
  }, [filter, debouncedQuery, notify]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    localStorage.setItem('stashnote-sort', sortMode);
  }, [sortMode]);

  useEffect(() => {
    api.getDeviceId().then(setDeviceId).catch(() => setDeviceId('—'));
    api.getRecycleRetentionDays().then(setRecycleRetention).catch(() => setRecycleRetention(0));
  }, []);

  const flushSave = useCallback(async (target?: StashRecord | null) => {
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current);
      saveTimerRef.current = null;
    }
    const rec = target ?? detailRef.current;
    if (!rec?.id || !isDirtyRef.current) return;
    isDirtyRef.current = false;
    setSaveState('saving');
    try {
      await api.saveRecord(buildRecordInput(rec));
      setSaveState('saved');
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [refresh, notify]);

  const openRecord = useCallback(async (id: string, startEditing = false) => {
    if (detailRef.current?.id === id && !startEditing) return;
    try {
      await flushSave();
      const rec = await api.getRecord(id);
      if (!rec) return;
      skipSaveRef.current = true;
      isDirtyRef.current = false;
      setDetail(rec);
      setAccountEditing(rec.type === 'account' ? startEditing : false);
      setNotePreviewMode(false);
      setSaveState('idle');
    } catch (e) {
      notify(String(e), true);
    }
  }, [flushSave, notify]);

  const createRecord = useCallback(async (type: RecordType) => {
    try {
      await flushSave();
      const payload = type === 'note'
        ? { text: '' }
        : {
            site: '', url: '', remark: '', customFields: [],
            credentials: [newCredential()],
          };
      const record = await api.saveRecord({
        id: null,
        type,
        title: t('untitled'),
        tags: [...activeTags],
        payload,
        search_text: type === 'note' ? '' : t('untitled'),
      });
      skipSaveRef.current = true;
      isDirtyRef.current = false;
      setDetail(record);
      setAccountEditing(type === 'account');
      setNotePreviewMode(false);
      setPage('home');
      setModal(null);
      setSaveState('idle');
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [flushSave, t, refresh, notify, activeTags]);

  useEffect(() => {
    if (!detail?.id) return;
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return;
    }
    isDirtyRef.current = true;
    setSaveState('saving');
    if (saveTimerRef.current) window.clearTimeout(saveTimerRef.current);
    const snapshot = detail;
    saveTimerRef.current = window.setTimeout(async () => {
      saveTimerRef.current = null;
      if (!isDirtyRef.current) return;
      isDirtyRef.current = false;
      try {
        await api.saveRecord(buildRecordInput(snapshot));
        setSaveState('saved');
        await refresh();
      } catch (e) {
        notify(String(e), true);
      }
    }, 600);
    return () => {
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
    };
  }, [detail, refresh, notify]);

  const updateDetail = useCallback((patch: Partial<StashRecord>) => {
    setDetail((prev) => (prev ? { ...prev, ...patch } : prev));
  }, []);

  const updatePayload = useCallback((patch: Record<string, unknown>) => {
    setDetail((prev) => (prev ? { ...prev, payload: { ...prev.payload, ...patch } } : prev));
  }, []);

  const handleDelete = useCallback((target?: StashRecord) => {
    const rec = target ?? detail;
    if (!rec) return;
    setConfirm({
      title: t('delete'),
      message: t('confirmDelete'),
      danger: true,
      action: async () => {
        try {
          await api.deleteRecord(rec.id);
          if (detail?.id === rec.id) {
            isDirtyRef.current = false;
            setDetail(null);
            setAccountEditing(false);
          }
          await refresh();
          notify(t('deletedDone'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [detail, t, refresh, notify]);

  const togglePin = useCallback(async (record: StashRecord) => {
    try {
      await api.setPinned(record.id, !record.pinned);
      if (detail?.id === record.id) {
        if (!isDirtyRef.current) skipSaveRef.current = true;
        updateDetail({ pinned: !record.pinned });
      }
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [detail, refresh, notify, updateDetail]);

  const restore = useCallback((id: string) => {
    setConfirm({
      title: t('restore'),
      message: t('confirmRestore'),
      action: async () => {
        try {
          await api.restoreRecord(id);
          await refresh();
          notify(t('success'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [refresh, t, notify]);

  const permanentDelete = useCallback((id: string) => {
    setConfirm({
      title: t('permanentDelete'),
      message: t('confirmPermanentDelete'),
      danger: true,
      action: async () => {
        try {
          await api.permanentlyDeleteRecord(id);
          await refresh();
          notify(t('success'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [refresh, t, notify]);

  const emptyRecycleBin = useCallback(() => {
    if (deleted.length === 0) return;
    setConfirm({
      title: t('emptyRecycleBin'),
      message: t('confirmEmptyRecycleBin'),
      danger: true,
      action: async () => {
        try {
          await api.emptyRecycleBin();
          await refresh();
          notify(t('recycleBinEmptied'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [deleted.length, refresh, t, notify]);

  const syncOpenDetail = useCallback(async () => {
    const current = detailRef.current;
    if (!current?.id) return;
    const latest = await api.getRecord(current.id);
    if (latest && latest.deleted_at === null) {
      skipSaveRef.current = true;
      isDirtyRef.current = false;
      setDetail(latest);
    } else {
      isDirtyRef.current = false;
      setDetail(null);
      setAccountEditing(false);
    }
  }, []);

  const handleRenameTag = useCallback(async (oldTag: string, nextValue: string) => {
    const trimmed = nextValue.trim();
    if (!trimmed) {
      notify(t('tagEmptyError'), true);
      return;
    }
    if (trimmed === oldTag) {
      setEditingTag(null);
      return;
    }
    try {
      await flushSave();
      await api.renameTag(oldTag, trimmed);
      setEditingTag(null);
      setActiveTags((prev) => Array.from(new Set(prev.map((tag) => (tag === oldTag ? trimmed : tag)))));
      await syncOpenDetail();
      await refresh();
      notify(t('tagRenamed'));
    } catch (e) {
      notify(String(e), true);
    }
  }, [flushSave, syncOpenDetail, refresh, notify, t]);

  const handleDeleteTag = useCallback((tag: string) => {
    setConfirm({
      title: t('delete'),
      message: t('confirmDeleteTag').replace('{tag}', tag),
      danger: true,
      action: async () => {
        try {
          await flushSave();
          await api.deleteTag(tag);
          if (editingTag?.name === tag) setEditingTag(null);
          setActiveTags((prev) => prev.filter((item) => item !== tag));
          await syncOpenDetail();
          await refresh();
          notify(t('tagDeleted'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [flushSave, editingTag, syncOpenDetail, refresh, notify, t]);

  const handleExport = useCallback(async () => {
    try {
      const path = await save({
        title: t('chooseSave'),
        defaultPath: 'stashnote.stashnote',
        filters: [{ name: 'StashNote', extensions: ['stashnote'] }],
      });
      if (!path) return;
      await writeFile(path, base64ToBytes(await api.exportArchiveBytes()));
      notify(t('exportDone'));
    } catch (e) {
      notify(String(e), true);
    }
  }, [t, notify]);

  const handleImport = useCallback(async () => {
    try {
      const path = await open({
        title: t('chooseArchive'),
        multiple: false,
        filters: [{ name: 'StashNote', extensions: ['stashnote'] }],
      });
      if (typeof path !== 'string') return;
      const bytes = await readFile(path);
      setModal({ kind: 'import', data: bytesToBase64(bytes) });
    } catch (e) {
      notify(String(e), true);
    }
  }, [t, notify]);

  const applyImport = useCallback((mode: string) => {
    if (!modal || modal.kind !== 'import') return;
    const data = modal.data;
    const run = async () => {
      try {
        await api.importArchiveBytes(data, mode);
        setModal(null);
        if (saveTimerRef.current) {
          window.clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        isDirtyRef.current = false;
        setDetail(null);
        setAccountEditing(false);
        await refresh();
        notify(t('importDone'));
      } catch (e) {
        notify(String(e), true);
      }
    };
    if (mode === 'replace') {
      setConfirm({
        title: t('importTitle'),
        message: t('importHint'),
        danger: true,
        action: run,
      });
    } else {
      void run();
    }
  }, [modal, refresh, t, notify]);

  const copyValue = useCallback(async (value: string, label?: string, sensitive = false) => {
    if (!value) return;
    await copyText(value);
    if (sensitive) {
      notify(`${t('copied')}: ${label || t('password')}`);
    } else {
      notify(label ? `${t('copied')} ${label}` : `${t('copied')}: ${value}`);
    }
  }, [notify, t]);

  const goToPage = useCallback((next: Page) => {
    if (next !== page) {
      void flushSave();
      setPage(next);
    }
  }, [page, flushSave]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (mod && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setModal({ kind: 'new' });
      } else if (mod && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setPage('home');
        window.setTimeout(() => searchInputRef.current?.focus(), 0);
      } else if (mod && e.key.toLowerCase() === 's') {
        if (detailRef.current) {
          e.preventDefault();
          void flushSave();
        }
      } else if (e.key === 'Escape') {
        if (confirm) { setConfirm(null); return; }
        if (conflict) { setConflict(null); return; }
        if (modal) { setModal(null); setEditingTag(null); return; }
        if (tagFilterOpen) { setTagFilterOpen(false); return; }
        if (document.activeElement === searchInputRef.current) {
          if (query) {
            setQuery('');
          } else {
            searchInputRef.current?.blur();
          }
          return;
        }
        if (accountEditing) {
          void flushSave().then(() => setAccountEditing(false));
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [confirm, conflict, modal, tagFilterOpen, query, accountEditing, flushSave]);

  useEffect(() => {
    if (!tagFilterOpen) return;
    const onDown = (e: PointerEvent) => {
      if (tagFilterRef.current && !tagFilterRef.current.contains(e.target as Node)) {
        setTagFilterOpen(false);
      }
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [tagFilterOpen]);

  const toggleFilterTag = useCallback((tag: string) => {
    setActiveTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
  }, []);

  const sortedTagStats = useMemo(
    () => [...tagStats].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    [tagStats],
  );

  const filteredTagStats = useMemo(() => {
    const keyword = tagSearch.trim().toLowerCase();
    return keyword
      ? sortedTagStats.filter((item) => item.name.toLowerCase().includes(keyword))
      : sortedTagStats;
  }, [sortedTagStats, tagSearch]);

  const visibleRecords = useMemo(() => {
    const filtered = activeTags.length > 0
      ? records.filter((r) => activeTags.every((tag) => r.tags.includes(tag)))
      : records;
    const labelOf = (r: StashRecord) => (
      r.type === 'account' ? (str(r.payload, 'site') || r.title || '') : (r.title || '')
    );
    return [...filtered].sort((a, b) => {
      if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
      if (sortMode === 'created') return b.created_at - a.created_at;
      if (sortMode === 'title') return labelOf(a).localeCompare(labelOf(b));
      return b.updated_at - a.updated_at;
    });
  }, [records, activeTags, sortMode]);

  const pinnedRecords = useMemo(() => visibleRecords.filter((r) => r.pinned), [visibleRecords]);
  const regularRecords = useMemo(() => visibleRecords.filter((r) => !r.pinned), [visibleRecords]);

  const renderRecordEntry = (record: StashRecord) => {
    const isAccount = record.type === 'account';
    const title = isAccount
      ? str(record.payload, 'site') || record.title || t('untitled')
      : record.title || t('untitled');
    const url = isAccount ? str(record.payload, 'url') : '';
    const snippet = !isAccount ? notePreview(record.payload) : '';
    const isSelected = detail?.id === record.id;

    return (
      <div
        key={record.id}
        className={`record-entry ${isSelected ? 'selected' : ''} ${record.pinned ? 'is-pinned' : ''}`}
        onClick={() => void openRecord(record.id)}
      >
        <div className="record-entry-head">
          <span className="record-icon">
            <TypeIcon kind={isAccount ? 'account' : 'note'} size={17} />
          </span>
          <div className="record-main">
            <div className="record-title">
              <HighlightText text={title} query={query} />
            </div>
            {isAccount && url ? (
              <button
                type="button"
                className="record-url-link"
                onClick={(e) => { e.stopPropagation(); void openExternalUrl(url); }}
              >
                <span>{url}</span>
                <ExternalLink size={10} />
              </button>
            ) : (
              <div className="record-meta">{formatDate(record.updated_at)}</div>
            )}
          </div>
          <div className="record-entry-actions">
            <button
              type="button"
              className={`icon-btn pin-btn ${record.pinned ? 'always' : ''}`}
              title={record.pinned ? t('unpin') : t('pin')}
              onClick={(e) => { e.stopPropagation(); void togglePin(record); }}
            >
              {record.pinned ? <Pin size={13} className="pinned" /> : <PinOff size={13} />}
            </button>
            <button
              type="button"
              className="icon-btn hover-danger"
              title={t('delete')}
              onClick={(e) => { e.stopPropagation(); handleDelete(record); }}
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>

        {!isAccount && snippet && (
          <div className="record-snippet">
            <HighlightText text={snippet} query={query} />
          </div>
        )}

        {isAccount && (
          <AccountCard record={record} t={t} compact hideHeader onCopied={notify} />
        )}

        {record.tags.length > 0 && (
          <div className="record-entry-tags">
            {record.tags.slice(0, 3).map((tag) => (
              <button
                type="button"
                key={tag}
                className={`mini-tag ${activeTags.includes(tag) ? 'active' : ''}`}
                onClick={(e) => {
                  e.stopPropagation();
                  toggleFilterTag(tag);
                }}
              >
                #{tag}
              </button>
            ))}
            {record.tags.length > 3 && <span className="mini-tag">+{record.tags.length - 3}</span>}
          </div>
        )}
      </div>
    );
  };

  const renderAccountView = (rec: StashRecord) => {
    const site = str(rec.payload, 'site') || rec.title || t('untitled');
    const url = str(rec.payload, 'url');
    const remark = str(rec.payload, 'remark');
    const customFields = arr(rec.payload, 'customFields');

    return (
      <div className="pc-account-view">
        <div className="pc-account-hero">
          <div className="pc-account-hero-icon">
            <TypeIcon kind="account" size={28} />
          </div>
          <div className="pc-account-hero-main">
            <h2>{site}</h2>
            {rec.title && rec.title !== site && <div className="pc-account-subtitle">{rec.title}</div>}
            {url && (
              <div className="pc-account-url-row">
                <button type="button" className="pc-url-btn" onClick={() => void openExternalUrl(url)}>
                  <ExternalLink size={13} />
                  <span>{url}</span>
                </button>
                <button type="button" className="icon-btn" title={t('copyUrl')} onClick={() => void copyValue(url, t('url'))}>
                  <Copy size={13} />
                </button>
              </div>
            )}
            {rec.tags.length > 0 && (
              <div className="pc-account-tags">
                {rec.tags.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className={`mini-tag ${activeTags.includes(tag) ? 'active' : ''}`}
                    onClick={() => toggleFilterTag(tag)}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>

        <AccountCard record={rec} t={t} onCopied={notify} />

        {remark && (
          <div className="pc-detail-section">
            <div className="pc-detail-section-head">
              <span>{t('remark')}</span>
              <button type="button" className="icon-btn" title={t('copy')} onClick={() => void copyValue(remark, t('remark'))}>
                <Copy size={13} />
              </button>
            </div>
            <p className="pc-remark-text">{remark}</p>
          </div>
        )}

        {customFields.length > 0 && (
          <div className="pc-detail-section">
            <div className="pc-detail-section-head">
              <span>{t('customFields')}</span>
            </div>
            <div className="pc-custom-list">
              {customFields.map((field, idx) => (
                <div className="pc-custom-row" key={idx}>
                  <span className="pc-custom-name">{field.name || t('fieldName')}</span>
                  <span className="pc-custom-val">{field.value || '—'}</span>
                  {field.value && (
                    <button
                      type="button"
                      className="icon-btn"
                      title={t('copy')}
                      onClick={() => void copyValue(field.value, field.name || t('fieldValue'))}
                    >
                      <Copy size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    );
  };

  const home = (
    <div className="home-page">
      <div className="workspace-topbar">
        <div className="topbar-left">
          <h1>{t('home')}</h1>
          {syncStatus?.configured && (
            <button
              type="button"
              className={`topbar-sync-pill ${syncBusy ? 'pushing' : syncStatus.status}`}
              onClick={() => void runQuickSync(false)}
              disabled={syncBusy}
              title={t('quickSync')}
            >
              <RefreshCw size={12} className={syncBusy ? 'spin' : ''} />
              <span>
                {syncBusy
                  ? t('syncPushing')
                  : syncStatus.status === 'pending_conflict'
                    ? t('syncConflicts')
                    : syncStatus.status === 'failed'
                      ? t('syncFailed')
                      : syncStatus.pending
                        ? t('syncPending')
                        : t('syncIdle')}
              </span>
            </button>
          )}
        </div>
        <div className="topbar-right">
          <span className="shortcut-tip">{t('shortcutsHint')}</span>
          <button type="button" className="primary" onClick={() => setModal({ kind: 'new' })}>
            <Plus size={14} />{t('newRecord')}
          </button>
        </div>
      </div>

      <section className="workspace">
        <div className="list-panel">
          <div className="panel-head">
            <div className="search-wrap">
              <Search size={15} />
              <input
                ref={searchInputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('search')}
              />
              {query && (
                <button type="button" className="search-clear-btn" onClick={() => setQuery('')} title={t('clear')}>
                  <X size={13} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="sort-cycle-btn"
              title={sortMode === 'updated' ? t('sortUpdated') : sortMode === 'created' ? t('sortCreated') : t('sortTitle')}
              onClick={() => setSortMode((prev) => (prev === 'updated' ? 'created' : prev === 'created' ? 'title' : 'updated'))}
            >
              <ArrowUpDown size={13} />
              <span>{sortMode === 'updated' ? t('sortUpdated') : sortMode === 'created' ? t('sortCreated') : t('sortTitle')}</span>
            </button>
          </div>

          <div className="filter-row">
            {([
              { key: 'all', label: t('all'), count: stats?.total ?? records.length },
              { key: 'note', label: t('notes'), count: stats?.notes ?? 0 },
              { key: 'account', label: t('accounts'), count: stats?.accounts ?? 0 },
            ] as const).map((item) => (
              <button
                type="button"
                key={item.key}
                className={filter === item.key ? 'active' : ''}
                onClick={() => setFilter(item.key)}
              >
                <span>{item.label}</span>
                <small>{item.count}</small>
              </button>
            ))}
          </div>

          {tagStats.length > 0 && (
            <div className="tag-filter-wrap" ref={tagFilterRef}>
              <div className="tag-bar">
                <div className="tag-row">
                  {activeTags.length > 0 ? (
                    activeTags.map((tag) => (
                      <button
                        type="button"
                        key={tag}
                        className="active removable"
                        onClick={() => toggleFilterTag(tag)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setEditingTag({ name: tag, value: tag });
                          setModal({ kind: 'tags' });
                        }}
                      >
                        <span>#{tag}</span>
                        <X size={10} />
                      </button>
                    ))
                  ) : (
                    sortedTagStats.slice(0, 5).map((item) => (
                      <button
                        type="button"
                        key={item.name}
                        onClick={() => toggleFilterTag(item.name)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          setEditingTag({ name: item.name, value: item.name });
                          setModal({ kind: 'tags' });
                        }}
                      >
                        #{item.name}
                      </button>
                    ))
                  )}
                </div>
                <div className="tag-bar-actions">
                  {activeTags.length > 0 && (
                    <button
                      type="button"
                      className="icon-btn tag-clear-icon"
                      title={t('clearFilter')}
                      onClick={() => setActiveTags([])}
                    >
                      <X size={12} />
                    </button>
                  )}
                  <button
                    type="button"
                    className={`tag-filter-trigger ${tagFilterOpen || activeTags.length > 0 ? 'active' : ''}`}
                    onClick={() => {
                      setTagSearch('');
                      setTagFilterOpen((prev) => !prev);
                    }}
                  >
                    <SlidersHorizontal size={12} />
                    <span>{activeTags.length > 0 ? activeTags.length : t('filterByTag')}</span>
                  </button>
                  <button
                    type="button"
                    className="icon-btn tag-manage-btn"
                    title={t('manageTags')}
                    onClick={() => {
                      setTagFilterOpen(false);
                      setEditingTag(null);
                      setModal({ kind: 'tags' });
                    }}
                  >
                    <Tag size={13} />
                  </button>
                </div>
              </div>

              {tagFilterOpen && (
                <div className="tag-filter-popover">
                  <div className="tag-popover-search">
                    <Search size={13} />
                    <input
                      autoFocus
                      value={tagSearch}
                      onChange={(e) => setTagSearch(e.target.value)}
                      placeholder={t('searchTagFilter')}
                    />
                    {tagSearch && (
                      <button type="button" className="icon-btn" onClick={() => setTagSearch('')}>
                        <X size={12} />
                      </button>
                    )}
                  </div>
                  <div className="tag-popover-meta">
                    <span>{t('allSelectedMatch')}</span>
                    <strong>{t('matchedCount').replace('{count}', String(visibleRecords.length))}</strong>
                  </div>
                  <div className="tag-popover-wall">
                    {filteredTagStats.length > 0 ? (
                      filteredTagStats.map((item) => {
                        const selected = activeTags.includes(item.name);
                        return (
                          <button
                            type="button"
                            key={item.name}
                            className={`tag-popover-chip ${selected ? 'selected' : ''}`}
                            onClick={() => toggleFilterTag(item.name)}
                            onContextMenu={(e) => {
                              e.preventDefault();
                              setTagFilterOpen(false);
                              setEditingTag({ name: item.name, value: item.name });
                              setModal({ kind: 'tags' });
                            }}
                          >
                            {selected && <Check size={11} />}
                            <span>#{item.name}</span>
                            <small>{item.count}</small>
                          </button>
                        );
                      })
                    ) : (
                      <div className="tag-popover-empty">{t('noResult')}</div>
                    )}
                  </div>
                  <div className="tag-popover-foot">
                    <button
                      type="button"
                      disabled={activeTags.length === 0}
                      onClick={() => setActiveTags([])}
                    >
                      {t('clearFilter')}
                    </button>
                    <div className="tag-popover-foot-right">
                      <button
                        type="button"
                        onClick={() => {
                          setTagFilterOpen(false);
                          setEditingTag(null);
                          setModal({ kind: 'tags' });
                        }}
                      >
                        <Tag size={12} />{t('manageTags')}
                      </button>
                      <button type="button" className="primary" onClick={() => setTagFilterOpen(false)}>
                        {t('done')}
                      </button>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="record-list">
            {visibleRecords.length === 0 ? (
              <div className="empty-hint">
                <p>{t('noResult')}</p>
                {(query || activeTags.length > 0 || filter !== 'all') && (
                  <button
                    type="button"
                    onClick={() => { setQuery(''); setActiveTags([]); setFilter('all'); }}
                  >
                    {t('clearFilter')}
                  </button>
                )}
              </div>
            ) : pinnedRecords.length > 0 ? (
              <>
                <div className="list-section-title">
                  <Pin size={11} /><span>{t('pinnedSection')}</span>
                </div>
                {pinnedRecords.map(renderRecordEntry)}
                {regularRecords.length > 0 && (
                  <>
                    <div className="list-section-title">{t('allRecords')}</div>
                    {regularRecords.map(renderRecordEntry)}
                  </>
                )}
              </>
            ) : (
              regularRecords.map(renderRecordEntry)
            )}
          </div>
        </div>

        <div className="editor-panel">
          {detail ? (
            <>
              <div className="editor-actions">
                <div className="editor-meta-left">
                  <span className="editor-type-badge">
                    <TypeIcon kind={detail.type === 'account' ? 'account' : 'note'} size={14} />
                    <span>{detail.type === 'account' ? t('accounts') : t('notes')}</span>
                  </span>
                  <span className="editor-timestamp">
                    {t('updatedAt')} {formatDate(detail.updated_at)}
                  </span>
                  {detail.type === 'note' && (
                    <span className="editor-char-count">
                      {(str(detail.payload, 'text') || str(detail.payload, 'html')).length} {t('chars')}
                    </span>
                  )}
                  <span className={`save-state ${saveState}`}>
                    {saveState === 'saving' ? t('saving') : t('saved')}
                  </span>
                </div>

                <div className="editor-meta-right">
                  {detail.type === 'note' && (
                    <button
                      type="button"
                      className={notePreviewMode ? 'edit-toggle-btn' : ''}
                      onClick={() => {
                        if (!notePreviewMode) void flushSave();
                        setNotePreviewMode((prev) => !prev);
                      }}
                    >
                      {notePreviewMode ? <><Pencil size={13} />{t('edit')}</> : <><Eye size={13} />{t('preview')}</>}
                    </button>
                  )}
                  {detail.type === 'note' && (str(detail.payload, 'text') || str(detail.payload, 'html')) && (
                    <button
                      type="button"
                      onClick={() => void copyValue(str(detail.payload, 'text') || htmlToText(str(detail.payload, 'html')), t('notes'))}
                    >
                      <Copy size={13} />{t('copyText')}
                    </button>
                  )}
                  {detail.type === 'account' && (
                    accountEditing ? (
                      <button
                        type="button"
                        className="primary"
                        onClick={() => { void flushSave().then(() => setAccountEditing(false)); }}
                      >
                        <Check size={14} />{t('done')}
                      </button>
                    ) : (
                      <button type="button" className="edit-toggle-btn" onClick={() => setAccountEditing(true)}>
                        <Pencil size={13} />{t('edit')}
                      </button>
                    )
                  )}
                  <button
                    type="button"
                    className="icon-btn"
                    title={detail.pinned ? t('unpin') : t('pin')}
                    onClick={() => void togglePin(detail)}
                  >
                    {detail.pinned ? <Pin size={15} className="pinned" /> : <PinOff size={15} />}
                  </button>
                  <button type="button" className="danger" onClick={() => handleDelete(detail)}>
                    <Trash2 size={14} />{t('delete')}
                  </button>
                </div>
              </div>

              {detail.type === 'account' && !accountEditing ? (
                <div className="pc-account-scroll">
                  {renderAccountView(detail)}
                </div>
              ) : detail.type === 'note' && notePreviewMode ? (
                <div className="pc-note-preview-scroll">
                  <div className="pc-note-preview-head">
                    <h2>{detail.title || t('untitled')}</h2>
                    {detail.tags.length > 0 && (
                      <div className="pc-account-tags">
                        {detail.tags.map((tag) => (
                          <button
                            type="button"
                            key={tag}
                            className={`mini-tag ${activeTags.includes(tag) ? 'active' : ''}`}
                            onClick={() => toggleFilterTag(tag)}
                          >
                            #{tag}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  {(str(detail.payload, 'text') || str(detail.payload, 'html')) ? (
                    <NotePreview
                      content={str(detail.payload, 'text') || htmlToText(str(detail.payload, 'html'))}
                      t={t}
                      onToggleTask={(next) => updatePayload({ text: next, html: '' })}
                      onCopied={notify}
                    />
                  ) : (
                    <p className="pc-note-preview-empty">{t('emptyNoteBody')}</p>
                  )}
                </div>
              ) : (
                <RecordEditor record={detail} t={t} onPatch={updateDetail} onPayload={updatePayload} />
              )}
            </>
          ) : (
            <div className="editor-empty">
              <div className="empty-mark"><TypeIcon kind="brand" size={30} /></div>
              <p>{t('noSelection')}</p>
              <div className="empty-actions">
                <button type="button" onClick={() => void createRecord('note')}>
                  <TypeIcon kind="note" size={15} />{t('newNote')}
                </button>
                <button type="button" onClick={() => void createRecord('account')}>
                  <TypeIcon kind="account" size={15} />{t('newAccount')}
                </button>
              </div>
              <span className="empty-shortcut">{t('shortcutsHint')}</span>
            </div>
          )}
        </div>
      </section>
    </div>
  );

  const loadSync = useCallback(async () => {
    try {
      const [form, status] = await Promise.all([api.getSyncSettings(), api.getSyncStatus()]);
      setSyncForm(normalizeSync(form));
      setSyncStatus(status);
    } catch {
      /* 未配置时忽略 */
    }
  }, []);

  const refreshSyncStatus = useCallback(async () => {
    try {
      const next = await api.getSyncStatus();
      setSyncStatus((prev) => (
        prev
        && prev.status === next.status
        && prev.last_sync_at === next.last_sync_at
        && prev.record_count === next.record_count
        && prev.last_error === next.last_error
        && prev.configured === next.configured
        && prev.auto_push === next.auto_push
        && prev.pending === next.pending
          ? prev
          : next
      ));
    } catch {
      /* 忽略 */
    }
  }, []);

  const runQuickSync = useCallback(async (silent = false) => {
    setSyncBusy(true);
    try {
      await flushSave();
      const out = await api.cloudQuickSync();
      if (!out.configured) return;
      if (out.conflicts > 0) {
        if (!silent) {
          const preview = await api.cloudPreview();
          const choices: Record<string, string> = {};
          for (const c of preview.conflicts) choices[c.id] = 'remote';
          setConflict({ preview, choices });
        } else {
          notify(t('syncConflictPending'), true);
        }
      } else {
        if (out.added > 0 || out.updated > 0) {
          await syncOpenDetail();
          await refresh();
          notify(`${t('syncIdle')} · +${out.added} ~${out.updated}`);
        } else if (!silent) {
          notify(t('syncUpToDate'));
        }
      }
      await refreshSyncStatus();
    } catch (e) {
      if (!silent) notify(String(e), true);
      await refreshSyncStatus();
    } finally {
      setSyncBusy(false);
    }
  }, [flushSave, syncOpenDetail, refresh, refreshSyncStatus, notify, t]);

  const startupSyncedRef = useRef(false);
  useEffect(() => {
    if (startupSyncedRef.current) return;
    startupSyncedRef.current = true;
    api.getSyncStatus()
      .then((status) => {
        setSyncStatus(status);
        if (status.configured) void runQuickSync(true);
      })
      .catch(() => {});
  }, [runQuickSync]);

  const updateRetention = useCallback(async (days: number) => {
    try {
      const purged = await api.setRecycleRetentionDays(days);
      setRecycleRetention(days);
      if (purged > 0) {
        await refresh();
        notify(t('recyclePurged').replace('{count}', String(purged)));
      }
    } catch (e) {
      notify(String(e), true);
    }
  }, [refresh, notify, t]);

  // 只轮询状态，不动表单，避免把正在输入的内容刷掉。
  useEffect(() => {
    if (page !== 'settings') return;
    void loadSync();
    const timer = window.setInterval(() => {
      void refreshSyncStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [page, loadSync, refreshSyncStatus]);

  const patchSync = useCallback((patch: Partial<SyncSettings>) => {
    setSyncForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const persistSync = useCallback(async (next: SyncSettings) => {
    await api.saveSyncSettings(next);
    setSyncStatus(await api.getSyncStatus());
  }, []);

  const pickSyncFolder = useCallback(async () => {
    const dir = await open({ directory: true });
    if (typeof dir === 'string') {
      const next = { ...syncForm, sync_dir: dir };
      setSyncForm(next);
      await persistSync(next);
    }
  }, [syncForm, persistSync]);

  const runSyncTest = useCallback(async () => {
    setSyncBusy(true);
    try {
      await persistSync(syncForm);
      const info = await api.testSyncConnection(syncForm);
      notify(
        info.exists
          ? `${t('syncConnected')} · ${info.record_count} ${t('records')}`
          : t('syncRemoteEmpty'),
      );
    } catch (e) {
      notify(String(e), true);
    } finally {
      setSyncBusy(false);
    }
  }, [syncForm, persistSync, notify, t]);

  const pushNow = useCallback(async () => {
    setSyncBusy(true);
    try {
      await persistSync(syncForm);
      const out = await api.syncPushNow();
      if (!out.pushed && out.conflicts > 0) notify(t('syncConflictPending'), true);
      else notify(t('syncPushed'));
      await loadSync();
    } catch (e) {
      notify(String(e), true);
      await loadSync();
    } finally {
      setSyncBusy(false);
    }
  }, [syncForm, persistSync, notify, t, loadSync]);

  const applyPull = useCallback(
    async (resolutions: { id: string; choice: string }[]) => {
      try {
        await flushSave();
        const res = await api.cloudPull(resolutions);
        notify(`${t('syncIdle')} · +${res.added} ~${res.updated}`);
        await syncOpenDetail();
        await refresh();
        await loadSync();
      } catch (e) {
        notify(String(e), true);
        await loadSync();
      }
    },
    [flushSave, notify, t, syncOpenDetail, refresh, loadSync],
  );

  const startPull = useCallback(async () => {
    setSyncBusy(true);
    try {
      await persistSync(syncForm);
      const preview = await api.cloudPreview();
      if (preview.conflicts.length > 0) {
        const choices: Record<string, string> = {};
        for (const c of preview.conflicts) choices[c.id] = 'remote';
        setConflict({ preview, choices });
      } else {
        setConfirm({
          title: t('syncPull'),
          message: `${t('syncAdded')} ${preview.added} · ${t('syncUpdated')} ${preview.updated} · ${t('syncUnchanged')} ${preview.unchanged}`,
          action: async () => {
            await applyPull([]);
          },
        });
      }
    } catch (e) {
      notify(String(e), true);
    } finally {
      setSyncBusy(false);
    }
  }, [syncForm, persistSync, notify, t, applyPull]);

  const applyConflicts = useCallback(async () => {
    if (!conflict) return;
    const resolutions = Object.entries(conflict.choices).map(([id, choice]) => ({ id, choice }));
    setConflict(null);
    await applyPull(resolutions);
  }, [conflict, applyPull]);

  const syncStatusText = useMemo(() => {
    if (!syncStatus) return '';
    if (!syncStatus.configured) return t('syncNotConfigured');
    if (syncStatus.status === 'failed') return `${t('syncFailed')}: ${syncStatus.last_error}`;
    if (syncStatus.status === 'pending_conflict') return t('syncConflictPending');
    if (syncStatus.status === 'pushing') return t('syncPushing');
    if (syncStatus.pending) {
      const when = syncStatus.last_sync_at ? formatDate(syncStatus.last_sync_at) : t('syncNever');
      return `${t('syncPending')} · ${t('lastSync')} ${when}`;
    }
    if (!syncStatus.last_sync_at) return t('syncNever');
    return `${t('syncIdle')} · ${formatDate(syncStatus.last_sync_at)} · ${syncStatus.record_count} ${t('records')}`;
  }, [syncStatus, t]);

  const settings = (
    <div className="settings-scroll">
      <header className="page-head">
        <h1>{t('settings')}</h1>
        <span className="page-sub">{t('dataSection')}</span>
      </header>
      <div className="settings-page">
        <div className="settings-grid">
          <section className="settings-card">
            <h3>{t('appearSection')}</h3>
            <div className="setting-row">
              <div><div className="setting-title">{t('language')}</div><div className="setting-desc">中文 / English</div></div>
              <div className="segmented">
                <button type="button" className={lang === 'zh' ? 'active' : ''} onClick={() => onLang('zh')}><Languages size={14} /> 中文</button>
                <button type="button" className={lang === 'en' ? 'active' : ''} onClick={() => onLang('en')}>English</button>
              </div>
            </div>
            <div className="setting-row">
              <div><div className="setting-title">{t('theme')}</div><div className="setting-desc">{theme === 'dark' ? t('darkTheme') : t('lightTheme')}</div></div>
              <div className="segmented">
                <button type="button" className={theme === 'light' ? 'active' : ''} onClick={() => onTheme('light')}><Sun size={14} />{t('lightTheme')}</button>
                <button type="button" className={theme === 'dark' ? 'active' : ''} onClick={() => onTheme('dark')}><Moon size={14} />{t('darkTheme')}</button>
              </div>
            </div>
          </section>

          <section className="settings-card">
            <h3>{t('dataSection')}</h3>
            <p className="settings-hint">{t('dataHint')}</p>
            <div className="setting-row">
              <div><div className="setting-title">{t('exportData')}</div><div className="setting-desc">.stashnote</div></div>
              <button type="button" className="primary" onClick={() => void handleExport()}><Download size={14} />{t('exportData')}</button>
            </div>
            <div className="setting-row">
              <div><div className="setting-title">{t('importData')}</div><div className="setting-desc">{t('merge')} / {t('replace')}</div></div>
              <button type="button" onClick={() => void handleImport()}><Upload size={14} />{t('importData')}</button>
            </div>
            <div className="setting-row">
              <div><div className="setting-title">{t('manageTags')}</div><div className="setting-desc">{tagStats.length} {t('tags')}</div></div>
              <button type="button" onClick={() => { setEditingTag(null); setModal({ kind: 'tags' }); }}><Tag size={14} />{t('manageTags')}</button>
            </div>
            <div className="setting-row">
              <div><div className="setting-title">{t('recycleBin')}</div><div className="setting-desc">{stats?.deleted ?? 0} {t('records')}</div></div>
              <button type="button" onClick={() => setModal({ kind: 'recycle' })}><Trash2 size={14} />{t('recycleBin')}</button>
            </div>
            <div className="setting-row">
              <div>
                <div className="setting-title">{t('recycleAutoClean')}</div>
                <div className="setting-desc">{t('recycleAutoCleanDesc')}</div>
              </div>
              <div className="segmented">
                {([
                  [0, t('recycleKeepForever')],
                  [7, t('recycleDays7')],
                  [30, t('recycleDays30')],
                  [90, t('recycleDays90')],
                ] as [number, string][]).map(([days, label]) => (
                  <button
                    key={days}
                    type="button"
                    className={recycleRetention === days ? 'active' : ''}
                    onClick={() => void updateRetention(days)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </section>
        </div>

        <section className="settings-card">
          <h3>{t('stats')}</h3>
          <div className="pc-stat-cards">
            <div><span>{t('records')}</span><strong>{stats?.total ?? 0}</strong></div>
            <div><span>{t('notes')}</span><strong>{stats?.notes ?? 0}</strong></div>
            <div><span>{t('accounts')}</span><strong>{stats?.accounts ?? 0}</strong></div>
            <div><span>{t('attachments')}</span><strong>{stats?.attachments ?? 0}</strong></div>
          </div>
          <div className="setting-row">
            <div className="setting-title">{t('dbPath')}</div>
            <button
              type="button"
              className="copy-code-btn"
              onClick={() => stats?.db_path && void copyValue(stats.db_path, t('dbPath'))}
            >
              <code>{stats?.db_path ?? '—'}</code>
              <Copy size={13} />
            </button>
          </div>
        </section>

        <section className="settings-card">
          <h3><Cloud size={15} /> {t('syncSection')}</h3>
          <p className="settings-hint">{t('syncHint')}</p>

          <div className="setting-row">
            <div>
              <div className="setting-title">{t('syncMethod')}</div>
              <div className="setting-desc">
                {syncForm.backend === 'webdav' ? 'WebDAV' : t('syncFolder')}
              </div>
            </div>
            <div className="segmented">
              <button
                type="button"
                className={syncForm.backend === 'webdav' ? 'active' : ''}
                onClick={() => patchSync({ backend: 'webdav' })}
              >
                {t('syncWebdav')}
              </button>
              <button
                type="button"
                className={syncForm.backend === 'folder' ? 'active' : ''}
                onClick={() => patchSync({ backend: 'folder' })}
              >
                {t('syncFolder')}
              </button>
            </div>
          </div>

          {syncForm.backend === 'webdav' ? (
            <div className="sync-fields">
              <label>
                <span>{t('syncServer')}</span>
                <input
                  value={syncForm.dav_url}
                  onChange={(e) => patchSync({ dav_url: e.target.value })}
                  onBlur={() => void persistSync(syncForm)}
                  placeholder="https://dav.jianguoyun.com/dav/"
                  spellCheck={false}
                />
              </label>
              <label>
                <span>{t('syncUser')}</span>
                <input
                  value={syncForm.dav_user}
                  onChange={(e) => patchSync({ dav_user: e.target.value })}
                  onBlur={() => void persistSync(syncForm)}
                  placeholder="you@example.com"
                  spellCheck={false}
                />
              </label>
              <label>
                <span>{t('syncPassword')}</span>
                <input
                  type="password"
                  value={syncForm.dav_secret}
                  onChange={(e) => patchSync({ dav_secret: e.target.value })}
                  onBlur={() => void persistSync(syncForm)}
                  placeholder="••••••••"
                />
              </label>
              <label>
                <span>{t('syncRemoteDir')}</span>
                <input
                  value={syncForm.dav_dir}
                  onChange={(e) => patchSync({ dav_dir: e.target.value })}
                  onBlur={() => void persistSync(syncForm)}
                  placeholder="StashNote"
                  spellCheck={false}
                />
              </label>
            </div>
          ) : (
            <div className="setting-row">
              <div>
                <div className="setting-title">{t('syncFolderPath')}</div>
                <div className="setting-desc sync-path">{syncForm.sync_dir || '—'}</div>
              </div>
              <button type="button" onClick={() => void pickSyncFolder()}>
                <FolderOpen size={14} />{t('syncChooseFolder')}
              </button>
            </div>
          )}

          <div className="setting-row">
            <div>
              <div className="setting-title">{t('syncAuto')}</div>
              <div className="setting-desc">{t('syncDebounce')} {syncForm.debounce_secs}s</div>
            </div>
            <div className="sync-inline">
              <input
                className="sync-num"
                type="number"
                min={1}
                max={3600}
                value={syncForm.debounce_secs}
                onChange={(e) => patchSync({ debounce_secs: Number(e.target.value) || 1 })}
                onBlur={() => void persistSync(syncForm)}
              />
              <label className="switch">
                <input
                  type="checkbox"
                  checked={syncForm.auto_push}
                  onChange={(e) => {
                    const next = { ...syncForm, auto_push: e.target.checked };
                    setSyncForm(next);
                    void persistSync(next);
                  }}
                />
                <span />
              </label>
            </div>
          </div>

          <div className="sync-actions">
            <button type="button" onClick={() => void runSyncTest()} disabled={syncBusy}>
              <Cloud size={14} />{t('syncTest')}
            </button>
            <button type="button" className="primary" onClick={() => void pushNow()} disabled={syncBusy}>
              <Upload size={14} />{t('syncPush')}
            </button>
            <button type="button" onClick={() => void startPull()} disabled={syncBusy}>
              <RefreshCw size={14} />{t('syncPull')}
            </button>
          </div>

          <div className={`sync-status ${syncBusy ? 'pushing' : syncStatus?.status ?? 'idle'}`}>
            {syncBusy ? t('syncPushing') : syncStatusText}
          </div>
          <p className="settings-hint sync-warn">
            <AlertTriangle size={13} /> {t('syncPlainWarning')}
          </p>
        </section>

        <section className="settings-card warning">
          <h3>{t('securitySection')}</h3>
          <p><AlertTriangle size={15} /> {t('plainTextWarning')}</p>
        </section>

        <section className="settings-card">
          <h3>{t('about')}</h3>
          <div className="setting-row"><div className="setting-title">{t('appName')}</div><span>StashNote</span></div>
          <div className="setting-row"><div className="setting-title">{t('version')}</div><span>1.0.0</span></div>
          <div className="setting-row">
            <div className="setting-title">{t('deviceId')}</div>
            <button
              type="button"
              className="copy-code-btn"
              onClick={() => deviceId && deviceId !== '—' && void copyValue(deviceId, t('deviceId'))}
            >
              <code>{deviceId || '—'}</code>
              <Copy size={13} />
            </button>
          </div>
        </section>
      </div>
    </div>
  );

  return (
    <div className="desktop-app">
      <nav className="nav-rail">
        <div className="brand">
          <span className="brand-mark"><TypeIcon kind="brand" size={22} /></span>
          <span>{t('appName')}<small>StashNote</small></span>
        </div>

        <button type="button" className="primary rail-new-btn" onClick={() => setModal({ kind: 'new' })}>
          <Plus size={16} /><span>{t('newRecord')}</span>
        </button>

        <button type="button" className={`rail-nav-btn ${page === 'home' ? 'active' : ''}`} onClick={() => goToPage('home')}>
          <Home size={17} />
          <span className="rail-nav-label">{t('home')}</span>
          {stats && <span className="rail-count">{stats.total}</span>}
        </button>
        <button type="button" className={`rail-nav-btn ${page === 'settings' ? 'active' : ''}`} onClick={() => goToPage('settings')}>
          <SettingsIcon size={17} />
          <span className="rail-nav-label">{t('settings')}</span>
        </button>

        <div className="rail-bottom">
          <button type="button" className="rail-nav-btn" onClick={() => setModal({ kind: 'recycle' })}>
            <Trash2 size={16} />
            <span className="rail-nav-label">{t('recycleBin')}</span>
            {stats && stats.deleted > 0 && <span className="rail-count warn">{stats.deleted}</span>}
          </button>

          <div className="rail-quick-row">
            <button
              type="button"
              className="icon-btn"
              title={t('theme')}
              onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
            >
              {theme === 'dark' ? <Sun size={15} /> : <Moon size={15} />}
            </button>
            <button
              type="button"
              className="rail-lang-btn"
              onClick={() => onLang(lang === 'zh' ? 'en' : 'zh')}
            >
              <Languages size={14} />{lang === 'zh' ? 'EN' : '中文'}
            </button>
          </div>

          <div className="nav-foot">
            <Info size={13} />
            <span>v1.0.0 · {t('plainTextWarning').slice(0, 6)}</span>
          </div>
        </div>
      </nav>

      <main className={`desktop-main ${page === 'home' ? 'is-home' : ''}`}>
        {page === 'home' ? home : settings}
      </main>

      {toast && (
        <div className={`toast ${toast.error ? 'error' : ''}`}>
          {toast.error ? <AlertTriangle size={16} /> : <Check size={16} />}
          <span>{toast.text}</span>
        </div>
      )}

      {confirm && (
        <div className="modal-backdrop is-top" onClick={() => setConfirm(null)}>
          <div className="modal confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{confirm.title}</h3>
              <button type="button" onClick={() => setConfirm(null)}><X size={17} /></button>
            </div>
            <p>{confirm.message}</p>
            <div className="modal-actions">
              <button type="button" onClick={() => setConfirm(null)}>{t('cancel')}</button>
              <button type="button" className={confirm.danger ? 'danger' : 'primary'} onClick={() => {
                const action = confirm.action;
                setConfirm(null);
                void action();
              }}>{t('confirm')}</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'new' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal new-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('newRecord')}</h3>
              <button type="button" onClick={() => setModal(null)}><X size={17} /></button>
            </div>
            <p>{t('chooseType')}</p>
            <div className="type-choices">
              <button type="button" className="type-choice" onClick={() => void createRecord('note')}>
                <TypeIcon kind="note" size={30} />
                <strong>{t('newNote')}</strong>
                <span>{t('noteDesc')}</span>
              </button>
              <button type="button" className="type-choice" onClick={() => void createRecord('account')}>
                <TypeIcon kind="account" size={30} />
                <strong>{t('newAccount')}</strong>
                <span>{t('accountDesc')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'import' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('importTitle')}</h3>
              <button type="button" onClick={() => setModal(null)}><X size={17} /></button>
            </div>
            <p>{t('importHint')}</p>
            <div className="modal-actions">
              <button type="button" onClick={() => setModal(null)}>{t('cancel')}</button>
              <button type="button" onClick={() => applyImport('merge')}>{t('merge')}</button>
              <button type="button" className="danger" onClick={() => applyImport('replace')}>{t('replace')}</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'recycle' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('recycleBin')} {deleted.length > 0 ? `(${deleted.length})` : ''}</h3>
              <div className="modal-head-actions">
                {deleted.length > 0 && (
                  <button type="button" className="danger modal-head-danger" onClick={emptyRecycleBin}>
                    <Trash2 size={13} />{t('emptyRecycleBin')}
                  </button>
                )}
                <button type="button" onClick={() => setModal(null)}><X size={17} /></button>
              </div>
            </div>
            {recycleRetention > 0 && (
              <p className="recycle-retention-tip">
                {t('recycleAutoHint').replace('{days}', String(recycleRetention))}
              </p>
            )}
            {deleted.length === 0 ? <p>{t('noDeleted')}</p> : (
              <div className="deleted-list">
                {deleted.map((record) => (
                  <div className="deleted-item" key={record.id}>
                    <div className="deleted-info">
                      <TypeIcon kind={record.type === 'account' ? 'account' : 'note'} size={17} />
                      <div>
                        <strong>{record.title || str(record.payload, 'site') || t('untitled')}</strong>
                        <small>{formatDate(record.deleted_at ?? record.updated_at)}</small>
                      </div>
                    </div>
                    <div className="deleted-actions">
                      <button type="button" onClick={() => restore(record.id)}>
                        <RotateCcw size={14} />{t('restore')}
                      </button>
                      <button type="button" className="danger" onClick={() => permanentDelete(record.id)}>
                        <Trash2 size={14} />{t('permanentDelete')}
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {modal?.kind === 'tags' && (
        <div className="modal-backdrop" onClick={() => { setModal(null); setEditingTag(null); }}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('manageTags')} {tagStats.length > 0 ? `(${tagStats.length})` : ''}</h3>
              <button type="button" onClick={() => { setModal(null); setEditingTag(null); }}><X size={17} /></button>
            </div>
            {tagStats.length === 0 ? <p>{t('noTags')}</p> : (
              <div className="tag-manage-list">
                {tagStats.map((item) => {
                  const isEditing = editingTag?.name === item.name;
                  return (
                    <div className="tag-manage-item" key={item.name}>
                      {isEditing ? (
                        <form
                          className="tag-manage-edit"
                          onSubmit={(e) => {
                            e.preventDefault();
                            void handleRenameTag(item.name, editingTag.value);
                          }}
                        >
                          <input
                            autoFocus
                            value={editingTag.value}
                            onChange={(e) => setEditingTag({ name: item.name, value: e.target.value })}
                            placeholder={t('tagNamePlaceholder')}
                          />
                          <button type="submit" className="primary">
                            <Check size={13} />{t('save')}
                          </button>
                          <button type="button" onClick={() => setEditingTag(null)}>
                            {t('cancel')}
                          </button>
                        </form>
                      ) : (
                        <>
                          <div className="tag-manage-info">
                            <span className="tag-manage-name">#{item.name}</span>
                            <small>{item.count} {t('records')}</small>
                          </div>
                          <div className="tag-manage-actions">
                            <button
                              type="button"
                              onClick={() => setEditingTag({ name: item.name, value: item.name })}
                            >
                              <Pencil size={13} />{t('renameTag')}
                            </button>
                            <button
                              type="button"
                              className="danger"
                              onClick={() => handleDeleteTag(item.name)}
                            >
                              <Trash2 size={13} />{t('delete')}
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {conflict && (
        <div className="modal-backdrop" onClick={() => setConflict(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head">
              <h3>{t('syncConflictTitle')}</h3>
              <button type="button" onClick={() => setConflict(null)}><X size={17} /></button>
            </div>
            <p>{t('syncConflictHint')}</p>
            <div className="conflict-list">
              {conflict.preview.conflicts.map((item) => (
                <div className="conflict-item" key={item.id}>
                  <div className="conflict-title">
                    <strong>{item.local_title || item.remote_title || t('untitled')}</strong>
                    <small>{item.local_kind} / {item.remote_kind}</small>
                  </div>
                  <div className="segmented">
                    {([
                      ['local', t('syncKeepLocal')],
                      ['remote', t('syncKeepRemote')],
                      ['both', t('syncKeepBoth')],
                      ['delete', t('syncDeleteBoth')],
                    ] as [string, string][]).map(([value, label]) => (
                      <button
                        key={value}
                        type="button"
                        className={conflict.choices[item.id] === value ? 'active' : ''}
                        onClick={() => setConflict((prev) => (
                          prev ? { ...prev, choices: { ...prev.choices, [item.id]: value } } : prev
                        ))}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <div className="modal-actions">
              <button type="button" onClick={() => setConflict(null)}>{t('cancel')}</button>
              <button type="button" className="primary" onClick={() => void applyConflicts()}>
                {t('syncApply')}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
