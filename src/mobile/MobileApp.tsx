import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { exit, onBackButtonPress } from '@tauri-apps/api/app';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';
import {
  ArrowLeft, ArrowUpDown, AlertTriangle, Check, ChevronDown, ChevronRight, ChevronUp,
  Copy, Download, ExternalLink, Eye, EyeOff, Home, Info, Moon,
  MoreHorizontal, Pencil, Pin, PinOff, Plus, RotateCcw, Search,
  Settings as SettingsIcon, SlidersHorizontal, Sun, Tag, Trash2, Upload, X, Cloud, RefreshCw,
} from 'lucide-react';
import { api } from '../api';
import { RecordEditor } from '../components/RecordEditor';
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
import './mobile.css';

type Tab = 'home' | 'settings';
type Modal =
  | { kind: 'new' }
  | { kind: 'import'; data: string }
  | { kind: 'recycle' }
  | { kind: 'tags' }
  | { kind: 'tagFilter' }
  | { kind: 'actions'; record: StashRecord }
  | null;
type ConfirmState = { title: string; message: string; danger?: boolean; action: () => Promise<void> } | null;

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

interface BottomSheetProps {
  title: string;
  onClose: () => void;
  headerAction?: ReactNode;
  top?: boolean;
  children: ReactNode;
}

function BottomSheet({ title, onClose, headerAction, top = false, children }: BottomSheetProps) {
  const [dragY, setDragY] = useState(0);
  const startYRef = useRef<number | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    startYRef.current = e.touches[0].clientY;
  };

  const onTouchMove = (e: React.TouchEvent) => {
    if (startYRef.current === null) return;
    const delta = e.touches[0].clientY - startYRef.current;
    if (delta > 0) setDragY(delta);
  };

  const onTouchEnd = () => {
    if (dragY > 80) {
      onClose();
    } else {
      setDragY(0);
    }
    startYRef.current = null;
  };

  return (
    <div className={`mobile-sheet-backdrop ${top ? 'is-top' : ''}`} onClick={onClose}>
      <div
        className="mobile-sheet"
        style={dragY > 0 ? { transform: `translateY(${dragY}px)`, transition: 'none' } : undefined}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          className="sheet-drag-zone"
          onTouchStart={onTouchStart}
          onTouchMove={onTouchMove}
          onTouchEnd={onTouchEnd}
        >
          <div className="sheet-handle" />
          <div className="mobile-sheet-head">
            <h3>{title}</h3>
            <div className="mobile-sheet-head-actions">
              {headerAction}
              <button type="button" className="icon-btn" onClick={onClose} aria-label="Close">
                <X size={18} />
              </button>
            </div>
          </div>
        </div>
        {children}
      </div>
    </div>
  );
}

export function MobileApp({ lang, theme, onLang, onTheme }: Props) {
  const t = useMemo(() => makeTranslator(lang), [lang]);
  const [tab, setTab] = useState<Tab>('home');
  const [records, setRecords] = useState<StashRecord[]>([]);
  const [deleted, setDeleted] = useState<StashRecord[]>([]);
  const [tagStats, setTagStats] = useState<TagStat[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [deviceId, setDeviceId] = useState('');
  const [detail, setDetail] = useState<StashRecord | null>(null);
  const [editing, setEditing] = useState(false);
  const [query, setQuery] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [filter, setFilter] = useState<'all' | RecordType>('all');
  const [sortMode, setSortMode] = useState<SortMode>(() => {
    const saved = localStorage.getItem('stashnote-sort');
    return saved === 'created' || saved === 'title' ? saved : 'updated';
  });
  const [activeTags, setActiveTags] = useState<string[]>([]);
  const [tagSearch, setTagSearch] = useState('');
  const [editingTag, setEditingTag] = useState<{ name: string; value: string } | null>(null);
  const [recycleRetention, setRecycleRetention] = useState<number>(0);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const [revealed, setRevealed] = useState<Record<string, boolean>>({});
  const [expandedCreds, setExpandedCreds] = useState<Record<string, boolean>>({});

  const skipSaveRef = useRef(false);
  const isDirtyRef = useRef(false);
  const createdInSessionRef = useRef(false);
  const saveTimerRef = useRef<number | null>(null);
  const detailRef = useRef<StashRecord | null>(null);
  const toastTimer = useRef<number | null>(null);
  const handleBackRef = useRef<() => void>(() => {});
  const longPressTimerRef = useRef<number | null>(null);
  const longPressTriggeredRef = useRef(false);
  const touchStartPosRef = useRef<{ x: number; y: number } | null>(null);
  const tagLongPressTimerRef = useRef<number | null>(null);
  const tagLongPressTriggeredRef = useRef(false);

  useEffect(() => {
    detailRef.current = detail;
  }, [detail]);

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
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

  useEffect(() => { void refresh(); }, [refresh]);

  const [syncForm, setSyncForm] = useState<SyncSettings>(EMPTY_SYNC);
  const [syncStatus, setSyncStatus] = useState<SyncStatus | null>(null);
  const [syncBusy, setSyncBusy] = useState(false);
  const [conflict, setConflict] = useState<{
    preview: SyncPreview;
    choices: Record<string, string>;
  } | null>(null);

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

  // 只轮询状态，不动表单，避免把正在输入的内容刷掉。
  useEffect(() => {
    if (tab !== 'settings') return;
    void loadSync();
    const timer = window.setInterval(() => {
      void refreshSyncStatus();
    }, 2000);
    return () => window.clearInterval(timer);
  }, [tab, loadSync, refreshSyncStatus]);

  const patchSync = useCallback((patch: Partial<SyncSettings>) => {
    setSyncForm((prev) => ({ ...prev, ...patch }));
  }, []);

  const persistSync = useCallback(async (next: SyncSettings) => {
    await api.saveSyncSettings(next);
    setSyncStatus(await api.getSyncStatus());
  }, []);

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

  const applyPull = useCallback(async (resolutions: { id: string; choice: string }[]) => {
    try {
      const res = await api.cloudPull(resolutions);
      notify(`${t('syncIdle')} · +${res.added} ~${res.updated}`);
      await refresh();
      await loadSync();
    } catch (e) {
      notify(String(e), true);
      await loadSync();
    }
  }, [notify, t, refresh, loadSync]);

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

  const runQuickSync = useCallback(async (silent = false) => {
    setSyncBusy(true);
    try {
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
      } else if (out.added > 0 || out.updated > 0) {
        await refresh();
        notify(`${t('syncIdle')} · +${out.added} ~${out.updated}`);
      } else if (!silent) {
        notify(t('syncUpToDate'));
      }
      await refreshSyncStatus();
    } catch (e) {
      if (!silent) notify(String(e), true);
      await refreshSyncStatus();
    } finally {
      setSyncBusy(false);
    }
  }, [refresh, refreshSyncStatus, notify, t]);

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

  useEffect(() => {
    api.getDeviceId().then(setDeviceId).catch(() => {});
    api.getRecycleRetentionDays().then(setRecycleRetention).catch(() => setRecycleRetention(0));
  }, []);

  useEffect(() => {
    localStorage.setItem('stashnote-sort', sortMode);
  }, [sortMode]);

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('stashnote-theme', theme);
    localStorage.setItem('stashnote-lang', lang);
  }, [lang, theme]);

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

  const exitDetail = useCallback(() => {
    void flushSave();
    setDetail(null);
    setEditing(false);
    createdInSessionRef.current = false;
    setRevealed((prev) => {
      const next: Record<string, boolean> = {};
      for (const [k, v] of Object.entries(prev)) {
        if (!k.startsWith('detail-')) next[k] = v;
      }
      return next;
    });
  }, [flushSave]);

  const finishEditing = useCallback(async () => {
    await flushSave();
    setEditing(false);
    createdInSessionRef.current = false;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  }, [flushSave]);

  const handleBack = useCallback(() => {
    if (confirm) { setConfirm(null); return; }
    if (conflict) { setConflict(null); return; }
    if (modal) {
      if (modal.kind === 'tags' && editingTag) {
        setEditingTag(null);
        return;
      }
      setModal(null);
      setEditingTag(null);
      return;
    }
    if (detail) {
      if (editing && !createdInSessionRef.current) {
        void finishEditing();
      } else {
        exitDetail();
      }
      return;
    }
    if (tab === 'settings') { setTab('home'); return; }
    if (activeTags.length > 0) { setActiveTags([]); return; }
    if (query) { setQuery(''); return; }
    if (filter !== 'all') { setFilter('all'); return; }
    setConfirm({
      title: t('exitApp'),
      message: t('exitConfirm'),
      danger: true,
      action: async () => { await exit(0); },
    });
  }, [confirm, conflict, modal, editingTag, detail, editing, tab, activeTags.length, query, filter, t, finishEditing, exitDetail]);

  useEffect(() => {
    handleBackRef.current = handleBack;
  }, [handleBack]);

  useEffect(() => {
    let listener: { unregister: () => Promise<void> } | null = null;
    onBackButtonPress(() => handleBackRef.current())
      .then((handle) => { listener = handle; })
      .catch(() => {});
    return () => {
      if (listener) void listener.unregister();
    };
  }, []);

  const openRecord = useCallback(async (id: string, startEditing = false) => {
    try {
      const rec = await api.getRecord(id);
      if (!rec) return;
      skipSaveRef.current = true;
      isDirtyRef.current = false;
      createdInSessionRef.current = false;
      setDetail(rec);
      setEditing(startEditing);
      setSaveState('idle');
    } catch (e) {
      notify(String(e), true);
    }
  }, [notify]);

  const createRecord = useCallback(async (type: RecordType) => {
    try {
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
      createdInSessionRef.current = true;
      setDetail(record);
      setEditing(true);
      setSaveState('idle');
      setModal(null);
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [t, refresh, notify, activeTags]);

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

  const requestDelete = useCallback((record: StashRecord) => {
    setConfirm({
      title: t('delete'),
      message: t('confirmDelete'),
      danger: true,
      action: async () => {
        try {
          await api.deleteRecord(record.id);
          if (detail?.id === record.id) {
            isDirtyRef.current = false;
            setDetail(null);
            setEditing(false);
          }
          setModal(null);
          await refresh();
          notify(t('deletedDone'));
        } catch (e) {
          notify(String(e), true);
        }
      },
    });
  }, [detail, t, refresh, notify]);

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
      setEditing(false);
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
      setModal({ kind: 'import', data: bytesToBase64(await readFile(path)) });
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
        setEditing(false);
        await refresh();
        notify(t('importDone'));
      } catch (e) {
        notify(String(e), true);
      }
    };
    if (mode === 'replace') {
      setConfirm({ title: t('importTitle'), message: t('importHint'), danger: true, action: run });
    } else {
      void run();
    }
  }, [modal, refresh, t, notify]);

  const copyField = useCallback(async (value: string, label?: string, sensitive = false) => {
    if (!value) return;
    await copyText(value);
    if (sensitive) {
      notify(`${t('copied')}: ${label || t('password')}`);
    } else {
      notify(label ? `${t('copied')} ${label}` : `${t('copied')}: ${value}`);
    }
  }, [notify, t]);

  const toggleFilterTag = useCallback((tag: string) => {
    setActiveTags((prev) => (prev.includes(tag) ? prev.filter((item) => item !== tag) : [...prev, tag]));
  }, []);

  const sortedTagStats = useMemo(
    () => [...tagStats].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)),
    [tagStats],
  );

  const orderedBarTags = useMemo(() => {
    const selectedSet = new Set(activeTags);
    const unselected = sortedTagStats
      .map((item) => item.name)
      .filter((name) => !selectedSet.has(name));
    return [...activeTags, ...unselected];
  }, [activeTags, sortedTagStats]);

  const filteredTagStats = useMemo(() => {
    const keyword = tagSearch.trim().toLowerCase();
    return keyword
      ? sortedTagStats.filter((item) => item.name.toLowerCase().includes(keyword))
      : sortedTagStats;
  }, [sortedTagStats, tagSearch]);

  const cancelTagLongPress = () => {
    if (tagLongPressTimerRef.current) {
      window.clearTimeout(tagLongPressTimerRef.current);
      tagLongPressTimerRef.current = null;
    }
  };

  const startTagLongPress = (tag: string) => {
    tagLongPressTriggeredRef.current = false;
    cancelTagLongPress();
    tagLongPressTimerRef.current = window.setTimeout(() => {
      tagLongPressTriggeredRef.current = true;
      setEditingTag({ name: tag, value: tag });
      setModal({ kind: 'tags' });
    }, 450);
  };

  const visible = useMemo(() => {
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

  const pinnedRecords = useMemo(() => visible.filter((r) => r.pinned), [visible]);
  const regularRecords = useMemo(() => visible.filter((r) => !r.pinned), [visible]);

  const cancelLongPress = () => {
    if (longPressTimerRef.current) {
      window.clearTimeout(longPressTimerRef.current);
      longPressTimerRef.current = null;
    }
    touchStartPosRef.current = null;
  };

  const startLongPress = (record: StashRecord, e: React.TouchEvent) => {
    longPressTriggeredRef.current = false;
    cancelLongPress();
    touchStartPosRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
    longPressTimerRef.current = window.setTimeout(() => {
      longPressTriggeredRef.current = true;
      setModal({ kind: 'actions', record });
    }, 450);
  };

  const moveLongPress = (e: React.TouchEvent) => {
    if (!touchStartPosRef.current || !longPressTimerRef.current) return;
    const dx = Math.abs(e.touches[0].clientX - touchStartPosRef.current.x);
    const dy = Math.abs(e.touches[0].clientY - touchStartPosRef.current.y);
    if (dx > 8 || dy > 8) cancelLongPress();
  };

  const renderRecordCard = (record: StashRecord) => {
    const isAccount = record.type === 'account';
    const title = isAccount
      ? str(record.payload, 'site') || record.title || t('untitled')
      : record.title || t('untitled');
    const url = isAccount ? str(record.payload, 'url') : '';
    const snippet = !isAccount ? notePreview(record.payload) : '';
    const credentials = isAccount ? getCredentials(record.payload) : [];
    const hasFilledCred = credentials.some((c) => c.username || c.password || c.totp);
    const showAllCreds = expandedCreds[record.id];
    const shownCreds = showAllCreds ? credentials : credentials.slice(0, 2);

    return (
      <article
        key={record.id}
        className={`mobile-record ${record.pinned ? 'is-pinned' : ''}`}
        onTouchStart={(e) => startLongPress(record, e)}
        onTouchMove={moveLongPress}
        onTouchEnd={cancelLongPress}
        onTouchCancel={cancelLongPress}
        onClick={() => {
          if (longPressTriggeredRef.current) {
            longPressTriggeredRef.current = false;
            return;
          }
          void openRecord(record.id, false);
        }}
      >
        <div className="mobile-record-head">
          <div className="mobile-record-icon">
            <TypeIcon kind={isAccount ? 'account' : 'note'} size={20} />
          </div>
          <div className="mobile-record-main">
            <div className="mobile-record-title-row">
              <strong><HighlightText text={title} query={query} /></strong>
              {record.pinned && <Pin size={12} className="pinned-badge" />}
            </div>
            {isAccount && url ? (
              <button
                type="button"
                className="mobile-url-chip"
                onClick={(e) => { e.stopPropagation(); void openExternalUrl(url); }}
              >
                <span>{url}</span>
                <ExternalLink size={11} />
              </button>
            ) : (
              <span className="mobile-record-date">{formatDate(record.updated_at)}</span>
            )}
          </div>
          <button
            type="button"
            className="icon-btn mobile-more-btn"
            aria-label="More"
            onClick={(e) => {
              e.stopPropagation();
              setModal({ kind: 'actions', record });
            }}
          >
            <MoreHorizontal size={18} />
          </button>
        </div>

        {!isAccount && snippet && (
          <p className="mobile-note-preview">
            <HighlightText text={snippet} query={query} />
          </p>
        )}

        {isAccount && hasFilledCred && (
          <div className="mobile-cred-list">
            {shownCreds.map((cred, index) => {
              const revealKey = `${record.id}-${index}`;
              const isShown = !!revealed[revealKey];
              return (
                <div className="mobile-cred-item" key={index}>
                  {cred.label && <div className="mobile-cred-label">{cred.label}</div>}
                  {cred.username && (
                    <div className="mobile-cred-row">
                      <span className="cred-tag">{t('username')}</span>
                      <span className="cred-val">{cred.username}</span>
                      <button
                        type="button"
                        className="cred-action"
                        title={t('copy')}
                        onClick={(e) => { e.stopPropagation(); void copyField(cred.username, t('username')); }}
                      >
                        <Copy size={15} />
                      </button>
                    </div>
                  )}
                  {cred.password && (
                    <div className="mobile-cred-row">
                      <span className="cred-tag">{t('password')}</span>
                      <span className={`cred-val ${isShown ? '' : 'masked'}`}>
                        {isShown ? cred.password : '•'.repeat(Math.min(cred.password.length, 12))}
                      </span>
                      <button
                        type="button"
                        className="cred-action"
                        title={isShown ? t('hide') : t('show')}
                        onClick={(e) => { e.stopPropagation(); setRevealed((prev) => ({ ...prev, [revealKey]: !isShown })); }}
                      >
                        {isShown ? <EyeOff size={15} /> : <Eye size={15} />}
                      </button>
                      <button
                        type="button"
                        className="cred-action"
                        title={t('copy')}
                        onClick={(e) => { e.stopPropagation(); void copyField(cred.password, t('password'), true); }}
                      >
                        <Copy size={15} />
                      </button>
                    </div>
                  )}
                  {cred.totp && (
                    <div className="mobile-cred-row">
                      <span className="cred-tag">2FA</span>
                      <span className="cred-val masked">{cred.totp}</span>
                      <button
                        type="button"
                        className="cred-action"
                        title={t('copy')}
                        onClick={(e) => { e.stopPropagation(); void copyField(cred.totp, 'TOTP', true); }}
                      >
                        <Copy size={15} />
                      </button>
                    </div>
                  )}
                </div>
              );
            })}
            {credentials.length > 2 && (
              <button
                type="button"
                className="mobile-expand-creds"
                onClick={(e) => { e.stopPropagation(); setExpandedCreds((prev) => ({ ...prev, [record.id]: !showAllCreds })); }}
              >
                {showAllCreds ? (
                  <><ChevronUp size={14} />{t('collapse')}</>
                ) : (
                  <><ChevronDown size={14} />{t('showMoreCount')} ({credentials.length - 2})</>
                )}
              </button>
            )}
          </div>
        )}

        {(record.tags.length > 0 || (isAccount && url)) && (
          <div className="mobile-record-foot">
            <div className="mobile-record-tags">
              {record.tags.slice(0, 3).map((tag) => (
                <button
                  type="button"
                  key={tag}
                  className={`mobile-mini-tag ${activeTags.includes(tag) ? 'active' : ''}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    toggleFilterTag(tag);
                  }}
                >
                  #{tag}
                </button>
              ))}
              {record.tags.length > 3 && (
                <span className="mobile-mini-tag">+{record.tags.length - 3}</span>
              )}
            </div>
            {isAccount && url && (
              <span className="mobile-record-date">{formatDate(record.updated_at)}</span>
            )}
          </div>
        )}
      </article>
    );
  };

  const renderDetailView = () => {
    if (!detail) return null;
    if (editing) {
      return (
        <div className="mobile-detail-edit">
          <RecordEditor record={detail} t={t} onPatch={updateDetail} onPayload={updatePayload} mobile />
        </div>
      );
    }

    if (detail.type === 'note') {
      const content = str(detail.payload, 'text') || str(detail.payload, 'html');
      return (
        <div className="mobile-detail-view">
          <div className="detail-card">
            <h1 className="detail-view-title">{detail.title || t('untitled')}</h1>
            <div className="detail-meta-row">
              <span>{formatDate(detail.updated_at)}</span>
              {content && (
                <button
                  type="button"
                  className="detail-inline-btn"
                  onClick={() => void copyField(content, t('notes'))}
                >
                  <Copy size={13} />{t('copyText')}
                </button>
              )}
            </div>
            {detail.tags.length > 0 && (
              <div className="detail-tags">
                {detail.tags.map((tag) => (
                  <button
                    type="button"
                    key={tag}
                    className={`mobile-mini-tag ${activeTags.includes(tag) ? 'active' : ''}`}
                    onClick={() => {
                      setActiveTags((prev) => (prev.includes(tag) ? prev : [...prev, tag]));
                      exitDetail();
                    }}
                  >
                    #{tag}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div
            className="detail-note-body"
            onClick={() => {
              const sel = window.getSelection()?.toString();
              if (!sel && !content) setEditing(true);
            }}
          >
            {content ? (
              <NotePreview
                content={str(detail.payload, 'text') || htmlToText(str(detail.payload, 'html'))}
                t={t}
                onToggleTask={(next) => updatePayload({ text: next, html: '' })}
                onCopied={notify}
              />
            ) : (
              <div className="detail-note-empty">{t('emptyNoteBody')}</div>
            )}
          </div>
        </div>
      );
    }

    // Account View Mode
    const site = str(detail.payload, 'site') || detail.title || t('untitled');
    const url = str(detail.payload, 'url');
    const remark = str(detail.payload, 'remark');
    const credentials = getCredentials(detail.payload);
    const customFields = arr(detail.payload, 'customFields');

    return (
      <div className="mobile-detail-view">
        <div className="detail-card detail-site-card">
          <div className="detail-site-head">
            <div className="detail-site-icon">
              <TypeIcon kind="account" size={26} />
            </div>
            <div className="detail-site-info">
              <h1 className="detail-view-title">{site}</h1>
              {detail.title && detail.title !== site && (
                <div className="detail-sub-title">{detail.title}</div>
              )}
              <div className="detail-meta-row">
                <span>{formatDate(detail.updated_at)}</span>
              </div>
            </div>
          </div>

          {url && (
            <div className="detail-url-bar">
              <button
                type="button"
                className="detail-url-open"
                onClick={() => void openExternalUrl(url)}
              >
                <ExternalLink size={14} />
                <span>{url}</span>
              </button>
              <button
                type="button"
                className="icon-btn"
                title={t('copyUrl')}
                onClick={() => void copyField(url, t('url'))}
              >
                <Copy size={15} />
              </button>
            </div>
          )}

          {detail.tags.length > 0 && (
            <div className="detail-tags">
              {detail.tags.map((tag) => <span key={tag} className="mobile-mini-tag">#{tag}</span>)}
            </div>
          )}
        </div>

        <div className="detail-section-label">{t('credentials')} ({credentials.length})</div>
        <div className="detail-cred-cards">
          {credentials.map((cred, index) => {
            const key = `detail-${detail.id}-${index}`;
            const isShown = !!revealed[key];
            return (
              <div className="detail-card detail-cred-card" key={index}>
                <div className="detail-cred-head">
                  <span>{cred.label || `#${index + 1}`}</span>
                </div>
                <div className="detail-kv-row">
                  <div className="detail-kv-text">
                    <small>{t('username')}</small>
                    <span>{cred.username || '—'}</span>
                  </div>
                  {cred.username && (
                    <button
                      type="button"
                      className="detail-copy-pill"
                      onClick={() => void copyField(cred.username, t('username'))}
                    >
                      <Copy size={14} />{t('copy')}
                    </button>
                  )}
                </div>
                <div className="detail-kv-row">
                  <div className="detail-kv-text">
                    <small>{t('password')}</small>
                    <span className={isShown ? '' : 'masked'}>
                      {cred.password ? (isShown ? cred.password : '•'.repeat(Math.min(cred.password.length, 16))) : '—'}
                    </span>
                  </div>
                  {cred.password && (
                    <div className="detail-kv-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        aria-label={isShown ? t('hide') : t('show')}
                        onClick={() => setRevealed((prev) => ({ ...prev, [key]: !isShown }))}
                      >
                        {isShown ? <EyeOff size={16} /> : <Eye size={16} />}
                      </button>
                      <button
                        type="button"
                        className="detail-copy-pill"
                        onClick={() => void copyField(cred.password, t('password'), true)}
                      >
                        <Copy size={14} />{t('copy')}
                      </button>
                    </div>
                  )}
                </div>
                {cred.totp && (
                  <div className="detail-kv-row">
                    <div className="detail-kv-text">
                      <small>{t('totp')}</small>
                      <span className="masked">{cred.totp}</span>
                    </div>
                    <button
                      type="button"
                      className="detail-copy-pill"
                      onClick={() => void copyField(cred.totp, 'TOTP', true)}
                    >
                      <Copy size={14} />{t('copy')}
                    </button>
                  </div>
                )}
              </div>
            );
          })}
        </div>

        {remark && (
          <>
            <div className="detail-section-label">{t('remark')}</div>
            <div className="detail-card detail-remark-card">
              <p>{remark}</p>
            </div>
          </>
        )}

        {customFields.length > 0 && (
          <>
            <div className="detail-section-label">{t('customFields')}</div>
            <div className="detail-card">
              {customFields.map((field, idx) => (
                <div className="detail-kv-row" key={idx}>
                  <div className="detail-kv-text">
                    <small>{field.name || t('fieldName')}</small>
                    <span>{field.value || '—'}</span>
                  </div>
                  {field.value && (
                    <button
                      type="button"
                      className="detail-copy-pill"
                      onClick={() => void copyField(field.value, field.name || t('fieldValue'))}
                    >
                      <Copy size={14} />{t('copy')}
                    </button>
                  )}
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    );
  };

  return (
    <div className="mobile-app">
      <header className="mobile-head">
        {detail ? (
          <>
            <button type="button" className="icon-btn mobile-back" onClick={handleBack} aria-label="Back">
              <ArrowLeft size={20} />
            </button>
            <div className="mobile-head-center">
              <div className="mobile-head-title">{detail.title || str(detail.payload, 'site') || t('untitled')}</div>
              {editing && (
                <span className={`mobile-save ${saveState}`}>
                  {saveState === 'saving' ? t('saving') : t('saved')}
                </span>
              )}
            </div>
            <div className="mobile-head-actions">
              {editing ? (
                <button type="button" className="mobile-done-btn" onClick={() => void finishEditing()}>
                  <Check size={15} />{t('done')}
                </button>
              ) : (
                <>
                  <button
                    type="button"
                    className="icon-btn"
                    title={detail.pinned ? t('unpin') : t('pin')}
                    onClick={() => void togglePin(detail)}
                  >
                    {detail.pinned ? <Pin size={18} className="pinned" /> : <PinOff size={18} />}
                  </button>
                  <button
                    type="button"
                    className="icon-btn danger-icon"
                    title={t('delete')}
                    onClick={() => requestDelete(detail)}
                  >
                    <Trash2 size={18} />
                  </button>
                </>
              )}
            </div>
          </>
        ) : tab === 'home' ? (
          <>
            <div className="mobile-brand">
              <span className="mobile-mark"><TypeIcon kind="brand" size={22} /></span>
              <div>
                <div className="mobile-brand-name">{t('appName')}</div>
                <small>StashNote</small>
              </div>
            </div>
            <div className="mobile-head-actions">
              {syncStatus?.configured && (
                <button
                  type="button"
                  className={`icon-btn mobile-sync-btn ${syncBusy ? 'pushing' : syncStatus.status}`}
                  title={t('quickSync')}
                  disabled={syncBusy}
                  onClick={() => void runQuickSync(false)}
                >
                  <RefreshCw size={17} className={syncBusy ? 'spin' : ''} />
                  {(syncStatus.pending || syncStatus.status === 'failed' || syncStatus.status === 'pending_conflict') && (
                    <span className={`sync-dot ${syncStatus.status === 'failed' || syncStatus.status === 'pending_conflict' ? 'error' : ''}`} />
                  )}
                </button>
              )}
              <button
                type="button"
                className="icon-btn"
                title={t('theme')}
                onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}
              >
                {theme === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
              </button>
              <button
                type="button"
                className="mobile-lang-pill"
                onClick={() => onLang(lang === 'zh' ? 'en' : 'zh')}
              >
                {lang === 'zh' ? 'EN' : '中文'}
              </button>
            </div>
          </>
        ) : (
          <>
            <div className="mobile-page-title">{t('settings')}</div>
            <div className="mobile-head-actions">
              <button
                type="button"
                className="mobile-lang-pill"
                onClick={() => onLang(lang === 'zh' ? 'en' : 'zh')}
              >
                {lang === 'zh' ? 'EN' : '中文'}
              </button>
            </div>
          </>
        )}
      </header>

      {!detail && tab === 'home' && (
        <div className="mobile-sticky-filters">
          <div className="mobile-search-row">
            <div className="mobile-search">
              <Search size={16} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder={t('search')}
              />
              {query && (
                <button type="button" className="search-clear" onClick={() => setQuery('')} aria-label={t('clear')}>
                  <X size={15} />
                </button>
              )}
            </div>
            <button
              type="button"
              className="mobile-sort-btn"
              onClick={() => setSortMode((prev) => (prev === 'updated' ? 'created' : prev === 'created' ? 'title' : 'updated'))}
            >
              <ArrowUpDown size={14} />
              <span>{sortMode === 'updated' ? t('sortUpdated') : sortMode === 'created' ? t('sortCreated') : t('sortTitle')}</span>
            </button>
          </div>

          <div className="mobile-segmented" role="tablist">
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
            <div className="mobile-tag-bar">
              <div className="mobile-tag-row">
                {orderedBarTags.map((tag) => {
                  const selected = activeTags.includes(tag);
                  return (
                    <button
                      type="button"
                      key={tag}
                      className={selected ? 'active' : ''}
                      onTouchStart={() => startTagLongPress(tag)}
                      onTouchMove={cancelTagLongPress}
                      onTouchEnd={cancelTagLongPress}
                      onTouchCancel={cancelTagLongPress}
                      onClick={() => {
                        if (tagLongPressTriggeredRef.current) {
                          tagLongPressTriggeredRef.current = false;
                          return;
                        }
                        toggleFilterTag(tag);
                      }}
                    >
                      <span>#{tag}</span>
                      {selected && <X size={11} />}
                    </button>
                  );
                })}
              </div>
              <div className="mobile-tag-fixed">
                {activeTags.length > 0 && (
                  <button type="button" className="mobile-tag-clear" onClick={() => setActiveTags([])}>
                    <X size={12} />{activeTags.length}
                  </button>
                )}
                <button
                  type="button"
                  className={`mobile-tag-manage ${activeTags.length > 0 ? 'active' : ''}`}
                  aria-label={t('filterByTag')}
                  title={t('filterByTag')}
                  onClick={() => { setTagSearch(''); setModal({ kind: 'tagFilter' }); }}
                >
                  <SlidersHorizontal size={14} />
                </button>
                <button
                  type="button"
                  className="mobile-tag-manage"
                  aria-label={t('manageTags')}
                  title={t('manageTags')}
                  onClick={() => { setEditingTag(null); setModal({ kind: 'tags' }); }}
                >
                  <Tag size={14} />
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      <main className={`mobile-main ${detail ? 'is-detail' : ''}`}>
        {detail ? (
          renderDetailView()
        ) : tab === 'home' ? (
          <div className="mobile-feed">
            {visible.length === 0 ? (
              <div className="mobile-empty-state">
                <div className="empty-icon-wrap">
                  <TypeIcon kind={filter === 'account' ? 'account' : filter === 'note' ? 'note' : 'brand'} size={34} />
                </div>
                <p>{query || activeTags.length > 0 || filter !== 'all' ? t('noResult') : t('emptyHomeHint')}</p>
                {(query || activeTags.length > 0 || filter !== 'all') && (
                  <button
                    type="button"
                    className="empty-reset-btn"
                    onClick={() => { setQuery(''); setActiveTags([]); setFilter('all'); }}
                  >
                    {t('clearFilter')}
                  </button>
                )}
              </div>
            ) : pinnedRecords.length > 0 ? (
              <>
                <div className="mobile-section-label">
                  <Pin size={12} /><span>{t('pinnedSection')}</span>
                </div>
                <div className="mobile-cards">
                  {pinnedRecords.map(renderRecordCard)}
                </div>
                {regularRecords.length > 0 && (
                  <>
                    <div className="mobile-section-label">
                      <span>{t('allRecords')}</span>
                    </div>
                    <div className="mobile-cards">
                      {regularRecords.map(renderRecordCard)}
                    </div>
                  </>
                )}
              </>
            ) : (
              <div className="mobile-cards">
                {regularRecords.map(renderRecordCard)}
              </div>
            )}
          </div>
        ) : (
          <div className="mobile-settings">
            <div className="mobile-setting-group">
              <div className="mobile-group-title">{t('appearSection')}</div>
              <div className="mobile-setting-item">
                <span>{t('language')}</span>
                <div className="setting-segment">
                  <button type="button" className={lang === 'zh' ? 'active' : ''} onClick={() => onLang('zh')}>
                    中文
                  </button>
                  <button type="button" className={lang === 'en' ? 'active' : ''} onClick={() => onLang('en')}>
                    EN
                  </button>
                </div>
              </div>
              <div className="mobile-setting-item">
                <span>{t('theme')}</span>
                <div className="setting-segment">
                  <button type="button" className={theme === 'light' ? 'active' : ''} onClick={() => onTheme('light')}>
                    <Sun size={13} />{t('lightTheme')}
                  </button>
                  <button type="button" className={theme === 'dark' ? 'active' : ''} onClick={() => onTheme('dark')}>
                    <Moon size={13} />{t('darkTheme')}
                  </button>
                </div>
              </div>
            </div>

            <div className="mobile-setting-group">
              <div className="mobile-group-title">{t('dataSection')}</div>
              <button type="button" className="mobile-setting-row" onClick={() => void handleExport()}>
                <div className="setting-row-icon"><TypeIcon kind="archive" size={20} /></div>
                <div className="setting-row-text">
                  <strong>{t('exportData')}</strong>
                  <small>{t('exportHint')}</small>
                </div>
                <Download size={16} className="row-trail" />
              </button>
              <button type="button" className="mobile-setting-row" onClick={() => void handleImport()}>
                <div className="setting-row-icon accent"><Upload size={18} /></div>
                <div className="setting-row-text">
                  <strong>{t('importData')}</strong>
                  <small>{t('importHintShort')}</small>
                </div>
                <ChevronRight size={16} className="row-trail" />
              </button>
              <button type="button" className="mobile-setting-row" onClick={() => { setEditingTag(null); setModal({ kind: 'tags' }); }}>
                <div className="setting-row-icon accent"><Tag size={18} /></div>
                <div className="setting-row-text">
                  <strong>{t('manageTags')}</strong>
                </div>
                <span className="setting-badge">{tagStats.length}</span>
                <ChevronRight size={16} className="row-trail" />
              </button>
              <button type="button" className="mobile-setting-row" onClick={() => setModal({ kind: 'recycle' })}>
                <div className="setting-row-icon"><TypeIcon kind="recycle" size={20} /></div>
                <div className="setting-row-text">
                  <strong>{t('recycleBin')}</strong>
                </div>
                <span className="setting-badge">{stats?.deleted ?? 0}</span>
                <ChevronRight size={16} className="row-trail" />
              </button>
              <div className="mobile-setting-item mobile-retention-item">
                <span>{t('recycleAutoClean')}</span>
                <div className="setting-segment">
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
            </div>

            <div className="mobile-setting-group">
              <div className="mobile-group-title">{t('syncSection')}</div>
              <div className="mobile-sync-form">
                <div className="sync-field">
                  <span>{t('syncServer')}</span>
                  <input
                    value={syncForm.dav_url}
                    onChange={(e) => patchSync({ dav_url: e.target.value })}
                    onBlur={() => void persistSync(syncForm)}
                    placeholder="https://dav.jianguoyun.com/dav/"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
                <div className="sync-field">
                  <span>{t('syncUser')}</span>
                  <input
                    value={syncForm.dav_user}
                    onChange={(e) => patchSync({ dav_user: e.target.value })}
                    onBlur={() => void persistSync(syncForm)}
                    placeholder="you@example.com"
                    inputMode="email"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
                <div className="sync-field">
                  <span>{t('syncPassword')}</span>
                  <input
                    type="text"
                    className="sync-secret"
                    value={syncForm.dav_secret}
                    onChange={(e) => patchSync({ dav_secret: e.target.value })}
                    onBlur={() => void persistSync(syncForm)}
                    placeholder="••••••••"
                    autoComplete="off"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                    inputMode="text"
                  />
                </div>
                <div className="sync-field">
                  <span>{t('syncRemoteDir')}</span>
                  <input
                    value={syncForm.dav_dir}
                    onChange={(e) => patchSync({ dav_dir: e.target.value })}
                    onBlur={() => void persistSync(syncForm)}
                    placeholder="StashNote"
                    autoCapitalize="off"
                    autoCorrect="off"
                    spellCheck={false}
                  />
                </div>
              </div>
              <div className="mobile-setting-item">
                <span>{t('syncAuto')}</span>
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
              <div className="mobile-sync-actions">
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
              <div className={`mobile-sync-status ${syncBusy ? 'pushing' : syncStatus?.status ?? 'idle'}`}>
                {syncBusy ? t('syncPushing') : syncStatusText}
              </div>
            </div>

            <div className="mobile-setting-group">
              <div className="mobile-group-title">{t('stats')}</div>
              <div className="mobile-stat-grid">
                <div><small>{t('all')}</small><strong>{stats?.total ?? 0}</strong></div>
                <div><small>{t('notes')}</small><strong>{stats?.notes ?? 0}</strong></div>
                <div><small>{t('accounts')}</small><strong>{stats?.accounts ?? 0}</strong></div>
                <div><small>{t('attachments')}</small><strong>{stats?.attachments ?? 0}</strong></div>
              </div>
              <button
                type="button"
                className="mobile-path-row"
                onClick={() => stats?.db_path && void copyField(stats.db_path, t('dbPath'))}
              >
                <small>{t('dbPath')}</small>
                <code>{stats?.db_path ?? '—'}</code>
              </button>
              {deviceId && (
                <button
                  type="button"
                  className="mobile-path-row"
                  onClick={() => void copyField(deviceId, t('deviceId'))}
                >
                  <small>{t('deviceId')}</small>
                  <code>{deviceId}</code>
                </button>
              )}
            </div>

            <div className="mobile-warning">
              <AlertTriangle size={16} />
              <span>{t('plainTextWarning')}</span>
            </div>
            <div className="mobile-about">
              <Info size={14} />
              <span>StashNote v1.0.0</span>
            </div>
          </div>
        )}
      </main>

      {!detail && tab === 'home' && (
        <button
          type="button"
          className="mobile-fab"
          onClick={() => setModal({ kind: 'new' })}
          aria-label={t('newRecord')}
        >
          <Plus size={20} />
          <span>{t('newRecord')}</span>
        </button>
      )}

      {detail && !editing && (
        <button
          type="button"
          className="mobile-fab in-detail"
          onClick={() => setEditing(true)}
          aria-label={t('edit')}
        >
          <Pencil size={18} />
          <span>{t('edit')}</span>
        </button>
      )}

      {!detail && (
        <nav className="mobile-tabs">
          <button type="button" className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>
            <Home size={20} />
            <span>{t('home')}</span>
          </button>
          <button type="button" className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
            <SettingsIcon size={20} />
            <span>{t('settings')}</span>
          </button>
        </nav>
      )}

      {toast && (
        <div className={`toast ${toast.error ? 'error' : ''}`}>
          {toast.error ? <AlertTriangle size={15} /> : <Check size={15} />}
          <span>{toast.text}</span>
        </div>
      )}

      {modal?.kind === 'new' && (
        <BottomSheet title={t('newRecord')} onClose={() => setModal(null)}>
          <p className="sheet-desc">{t('chooseType')}</p>
          <div className="mobile-type-choices">
            <button type="button" onClick={() => void createRecord('note')}>
              <TypeIcon kind="note" size={28} />
              <div className="choice-text">
                <strong>{t('newNote')}</strong>
                <span>{t('noteDesc')}</span>
              </div>
              <ChevronRight size={18} className="choice-arrow" />
            </button>
            <button type="button" onClick={() => void createRecord('account')}>
              <TypeIcon kind="account" size={28} />
              <div className="choice-text">
                <strong>{t('newAccount')}</strong>
                <span>{t('accountDesc')}</span>
              </div>
              <ChevronRight size={18} className="choice-arrow" />
            </button>
          </div>
        </BottomSheet>
      )}

      {modal?.kind === 'actions' && (() => {
        const target = modal.record;
        const isAcc = target.type === 'account';
        const creds = isAcc ? getCredentials(target.payload) : [];
        const firstCred = creds[0];
        const noteText = !isAcc ? (str(target.payload, 'text') || str(target.payload, 'html')) : '';
        const url = isAcc ? str(target.payload, 'url') : '';
        const label = isAcc
          ? str(target.payload, 'site') || target.title || t('untitled')
          : target.title || t('untitled');
        return (
          <BottomSheet title={label} onClose={() => setModal(null)}>
            <div className="mobile-action-menu">
              <button
                type="button"
                onClick={() => {
                  setModal(null);
                  void openRecord(target.id, false);
                }}
              >
                <TypeIcon kind={isAcc ? 'account' : 'note'} size={18} />
                <span>{t('open')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setModal(null);
                  void openRecord(target.id, true);
                }}
              >
                <Pencil size={18} />
                <span>{t('edit')}</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setModal(null);
                  void togglePin(target);
                }}
              >
                {target.pinned ? <PinOff size={18} /> : <Pin size={18} />}
                <span>{target.pinned ? t('unpin') : t('pin')}</span>
              </button>
              {!isAcc && noteText && (
                <button
                  type="button"
                  onClick={() => {
                    setModal(null);
                    void copyField(noteText, t('notes'));
                  }}
                >
                  <Copy size={18} />
                  <span>{t('copyText')}</span>
                </button>
              )}
              {isAcc && firstCred?.username && (
                <button
                  type="button"
                  onClick={() => {
                    setModal(null);
                    void copyField(firstCred.username, t('username'));
                  }}
                >
                  <Copy size={18} />
                  <span>{t('copyUsername')}</span>
                </button>
              )}
              {isAcc && firstCred?.password && (
                <button
                  type="button"
                  onClick={() => {
                    setModal(null);
                    void copyField(firstCred.password, t('password'), true);
                  }}
                >
                  <Copy size={18} />
                  <span>{t('copyPassword')}</span>
                </button>
              )}
              {isAcc && url && (
                <button
                  type="button"
                  onClick={() => {
                    setModal(null);
                    void openExternalUrl(url);
                  }}
                >
                  <ExternalLink size={18} />
                  <span>{t('openUrl')}</span>
                </button>
              )}
              <button
                type="button"
                className="danger-row"
                onClick={() => {
                  setModal(null);
                  requestDelete(target);
                }}
              >
                <Trash2 size={18} />
                <span>{t('delete')}</span>
              </button>
            </div>
          </BottomSheet>
        );
      })()}

      {modal?.kind === 'import' && (
        <BottomSheet title={t('importTitle')} onClose={() => setModal(null)}>
          <p className="sheet-desc">{t('importHint')}</p>
          <div className="mobile-sheet-stack">
            <button type="button" className="primary full-btn" onClick={() => applyImport('merge')}>
              {t('merge')}
            </button>
            <button type="button" className="danger full-btn" onClick={() => applyImport('replace')}>
              {t('replace')}
            </button>
            <button type="button" className="full-btn" onClick={() => setModal(null)}>
              {t('cancel')}
            </button>
          </div>
        </BottomSheet>
      )}

      {modal?.kind === 'recycle' && (
        <BottomSheet
          title={`${t('recycleBin')}${deleted.length > 0 ? ` (${deleted.length})` : ''}`}
          onClose={() => setModal(null)}
          headerAction={deleted.length > 0 ? (
            <button type="button" className="sheet-head-danger" onClick={emptyRecycleBin}>
              <Trash2 size={13} />{t('emptyRecycleBin')}
            </button>
          ) : undefined}
        >
          {recycleRetention > 0 && (
            <p className="sheet-retention-tip">
              {t('recycleAutoHint').replace('{days}', String(recycleRetention))}
            </p>
          )}
          {deleted.length === 0 ? (
            <p className="sheet-desc">{t('noDeleted')}</p>
          ) : (
            <div className="mobile-deleted-list">
              {deleted.map((record) => (
                <div className="mobile-deleted" key={record.id}>
                  <div className="mobile-deleted-info">
                    <TypeIcon kind={record.type === 'account' ? 'account' : 'note'} size={18} />
                    <div>
                      <strong>{record.title || str(record.payload, 'site') || t('untitled')}</strong>
                      <small>{formatDate(record.deleted_at ?? record.updated_at)}</small>
                    </div>
                  </div>
                  <div className="mobile-deleted-actions">
                    <button type="button" onClick={() => restore(record.id)}>
                      <RotateCcw size={14} />{t('restore')}
                    </button>
                    <button type="button" className="danger" onClick={() => permanentDelete(record.id)}>
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </BottomSheet>
      )}

      {modal?.kind === 'tagFilter' && (
        <BottomSheet
          title={`${t('filterByTag')}${activeTags.length > 0 ? ` (${activeTags.length})` : ''}`}
          onClose={() => setModal(null)}
          headerAction={(
            <button
              type="button"
              className="sheet-head-link"
              onClick={() => { setEditingTag(null); setModal({ kind: 'tags' }); }}
            >
              <Tag size={13} />{t('manageTags')}
            </button>
          )}
        >
          <div className="mobile-tag-sheet-search">
            <Search size={15} />
            <input
              value={tagSearch}
              onChange={(e) => setTagSearch(e.target.value)}
              placeholder={t('searchTagFilter')}
            />
            {tagSearch && (
              <button type="button" className="search-clear" onClick={() => setTagSearch('')}>
                <X size={14} />
              </button>
            )}
          </div>
          <div className="mobile-tag-sheet-meta">
            <span>{t('allSelectedMatch')}</span>
            <strong>{t('matchedCount').replace('{count}', String(visible.length))}</strong>
          </div>
          <div className="mobile-tag-wall">
            {filteredTagStats.length > 0 ? (
              filteredTagStats.map((item) => {
                const selected = activeTags.includes(item.name);
                return (
                  <button
                    type="button"
                    key={item.name}
                    className={`mobile-tag-wall-chip ${selected ? 'selected' : ''}`}
                    onClick={() => toggleFilterTag(item.name)}
                  >
                    {selected && <Check size={13} />}
                    <span>#{item.name}</span>
                    <small>{item.count}</small>
                  </button>
                );
              })
            ) : (
              <p className="sheet-desc">{t('noResult')}</p>
            )}
          </div>
          <div className="mobile-sheet-actions">
            <button
              type="button"
              disabled={activeTags.length === 0}
              onClick={() => setActiveTags([])}
            >
              {t('clearFilter')}
            </button>
            <button type="button" className="primary" onClick={() => setModal(null)}>
              {t('done')} ({visible.length})
            </button>
          </div>
        </BottomSheet>
      )}

      {modal?.kind === 'tags' && (
        <BottomSheet
          title={`${t('manageTags')}${tagStats.length > 0 ? ` (${tagStats.length})` : ''}`}
          onClose={() => { setModal(null); setEditingTag(null); }}
        >
          {tagStats.length === 0 ? (
            <p className="sheet-desc">{t('noTags')}</p>
          ) : (
            <div className="mobile-tag-manage-list">
              {tagStats.map((item) => {
                const isEditing = editingTag?.name === item.name;
                return (
                  <div className="mobile-tag-manage-item" key={item.name}>
                    {isEditing ? (
                      <form
                        className="mobile-tag-edit-form"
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
                          <Check size={14} />
                        </button>
                        <button type="button" onClick={() => setEditingTag(null)}>
                          <X size={14} />
                        </button>
                      </form>
                    ) : (
                      <>
                        <div className="mobile-tag-manage-info">
                          <span className="mobile-mini-tag">#{item.name}</span>
                          <small>{item.count} {t('records')}</small>
                        </div>
                        <div className="mobile-deleted-actions">
                          <button
                            type="button"
                            onClick={() => setEditingTag({ name: item.name, value: item.name })}
                          >
                            <Pencil size={14} />{t('renameTag')}
                          </button>
                          <button
                            type="button"
                            className="danger"
                            onClick={() => handleDeleteTag(item.name)}
                          >
                            <Trash2 size={14} />
                          </button>
                        </div>
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </BottomSheet>
      )}

      {conflict && (
        <BottomSheet title={t('syncConflictTitle')} onClose={() => setConflict(null)}>
          <p className="sheet-desc">{t('syncConflictHint')}</p>
          <div className="mobile-conflict-list">
            {conflict.preview.conflicts.map((item) => (
              <div className="mobile-conflict" key={item.id}>
                <strong>{item.local_title || item.remote_title || t('untitled')}</strong>
                <div className="setting-segment">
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
          <div className="mobile-sheet-actions">
            <button type="button" onClick={() => setConflict(null)}>{t('cancel')}</button>
            <button type="button" className="primary" onClick={() => void applyConflicts()}>
              {t('syncApply')}
            </button>
          </div>
        </BottomSheet>
      )}

      {confirm && (
        <BottomSheet title={confirm.title} top onClose={() => setConfirm(null)}>
          <p className="sheet-desc">{confirm.message}</p>
          <div className="mobile-sheet-actions">
            <button type="button" onClick={() => setConfirm(null)}>{t('cancel')}</button>
            <button
              type="button"
              className={confirm.danger ? 'danger' : 'primary'}
              onClick={() => {
                const action = confirm.action;
                setConfirm(null);
                void action();
              }}
            >
              {t('confirm')}
            </button>
          </div>
        </BottomSheet>
      )}
    </div>
  );
}
