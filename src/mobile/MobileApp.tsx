import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { exit, onBackButtonPress } from '@tauri-apps/api/app';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';
import {
  Home, Settings as SettingsIcon, Plus, Languages, X, ArrowLeft, Trash2,
  RotateCcw, Download, Upload, Pin, PinOff, Search, AlertTriangle, Check, Info,
} from 'lucide-react';
import { api } from '../api';
import { AccountCard } from '../components/AccountCard';
import { RecordEditor } from '../components/RecordEditor';
import { TypeIcon } from '../components/TypeIcon';
import {
  base64ToBytes, bytesToBase64, formatDate, getCredentials, makeTranslator,
  newCredential, str,
} from '../shared';
import type { Lang, RecordType, StashRecord, Stats, Theme } from '../types';
import './mobile.css';

type Tab = 'home' | 'settings';
type Modal =
  | { kind: 'new' }
  | { kind: 'import'; data: string }
  | { kind: 'recycle' }
  | null;
type ConfirmState = { title: string; message: string; danger?: boolean; action: () => Promise<void> } | null;

interface Props {
  lang: Lang;
  theme: Theme;
  onLang: (lang: Lang) => void;
  onTheme: (theme: Theme) => void;
}

export function MobileApp({ lang, theme, onLang, onTheme }: Props) {
  const t = useMemo(() => makeTranslator(lang), [lang]);
  const [tab, setTab] = useState<Tab>('home');
  const [records, setRecords] = useState<StashRecord[]>([]);
  const [deleted, setDeleted] = useState<StashRecord[]>([]);
  const [stats, setStats] = useState<Stats | null>(null);
  const [detail, setDetail] = useState<StashRecord | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<'all' | RecordType>('all');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const skipSaveRef = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const handleBackRef = useRef<() => void>(() => {});

  const notify = useCallback((text: string, error = false) => {
    setToast({ text, error });
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3000);
  }, []);

  const refresh = useCallback(async () => {
    try {
      const [list, stat, deletedList] = await Promise.all([
        api.listRecords(filter === 'all' ? null : filter, query || null),
        api.getStats(),
        api.listDeletedRecords(),
      ]);
      setRecords(list);
      setStats(stat);
      setDeleted(deletedList);
    } catch (e) {
      notify(String(e), true);
    }
  }, [filter, query, notify]);

  useEffect(() => { void refresh(); }, [refresh]);

  const handleBack = useCallback(() => {
    if (confirm) { setConfirm(null); return; }
    if (modal) { setModal(null); return; }
    if (detail) { setDetail(null); return; }
    if (tab === 'settings') { setTab('home'); return; }
    if (activeTag) { setActiveTag(null); return; }
    if (query) { setQuery(''); return; }
    setConfirm({
      title: t('exitApp'),
      message: t('exitConfirm'),
      danger: true,
      action: async () => { await exit(0); },
    });
  }, [confirm, modal, detail, tab, activeTag, query, t]);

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

  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem('stashnote-theme', theme);
    localStorage.setItem('stashnote-lang', lang);
  }, [lang, theme]);

  const openRecord = useCallback(async (id: string) => {
    try {
      skipSaveRef.current = true;
      setDetail(await api.getRecord(id));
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
        tags: [],
        payload,
        search_text: type === 'note' ? '' : t('untitled'),
      });
      skipSaveRef.current = true;
      setDetail(record);
      setModal(null);
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [t, refresh, notify]);

  useEffect(() => {
    if (!detail || !detail.id) return;
    if (skipSaveRef.current) { skipSaveRef.current = false; return; }
    setSaveState('saving');
    const timer = window.setTimeout(async () => {
      try {
        await api.saveRecord({
          id: detail.id,
          type: detail.type as RecordType,
          title: detail.title,
          tags: detail.tags,
          payload: detail.payload,
          search_text: detail.type === 'note'
            ? str(detail.payload, 'text')
            : [str(detail.payload, 'site'), str(detail.payload, 'url'), str(detail.payload, 'remark'),
              ...getCredentials(detail.payload).flatMap((c) => [c.label, c.username])].join(' '),
        });
        setSaveState('saved');
        await refresh();
      } catch (e) {
        notify(String(e), true);
      }
    }, 650);
    return () => window.clearTimeout(timer);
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
      if (detail?.id === record.id) updateDetail({ pinned: !record.pinned });
      await refresh();
    } catch (e) { notify(String(e), true); }
  }, [detail, refresh, notify, updateDetail]);

  const handleDelete = useCallback(() => {
    if (!detail) return;
    const id = detail.id;
    setConfirm({
      title: t('delete'), message: t('confirmDelete'), danger: true,
      action: async () => {
        try {
          await api.deleteRecord(id);
          setDetail(null);
          await refresh();
          notify(t('deletedDone'));
        } catch (e) { notify(String(e), true); }
      },
    });
  }, [detail, t, refresh, notify]);

  const restore = useCallback((id: string) => {
    setConfirm({
      title: t('restore'), message: t('confirmRestore'),
      action: async () => {
        try {
          await api.restoreRecord(id);
          await refresh();
          notify(t('success'));
        } catch (e) { notify(String(e), true); }
      },
    });
  }, [refresh, t, notify]);

  const permanentDelete = useCallback((id: string) => {
    setConfirm({
      title: t('permanentDelete'), message: t('confirmPermanentDelete'), danger: true,
      action: async () => {
        try {
          await api.permanentlyDeleteRecord(id);
          await refresh();
          notify(t('success'));
        } catch (e) { notify(String(e), true); }
      },
    });
  }, [refresh, t, notify]);

  const handleExport = useCallback(async () => {
    try {
      const path = await save({
        title: t('chooseSave'), defaultPath: 'stashnote.stashnote',
        filters: [{ name: 'StashNote', extensions: ['stashnote'] }],
      });
      if (!path) return;
      await writeFile(path, base64ToBytes(await api.exportArchiveBytes()));
      notify(t('exportDone'));
    } catch (e) { notify(String(e), true); }
  }, [t, notify]);

  const handleImport = useCallback(async () => {
    try {
      const path = await open({
        title: t('chooseArchive'), multiple: false,
        filters: [{ name: 'StashNote', extensions: ['stashnote'] }],
      });
      if (typeof path !== 'string') return;
      setModal({ kind: 'import', data: bytesToBase64(await readFile(path)) });
    } catch (e) { notify(String(e), true); }
  }, [t, notify]);

  const applyImport = useCallback((mode: string) => {
    if (!modal || modal.kind !== 'import') return;
    const data = modal.data;
    const run = async () => {
      try {
        await api.importArchiveBytes(data, mode);
        setModal(null);
        setDetail(null);
        await refresh();
        notify(t('importDone'));
      } catch (e) { notify(String(e), true); }
    };
    if (mode === 'replace') {
      setConfirm({ title: t('importTitle'), message: t('importHint'), danger: true, action: run });
    } else void run();
  }, [modal, refresh, t, notify]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => r.tags.forEach((tag) => set.add(tag)));
    return [...set].sort();
  }, [records]);

  const visible = useMemo(
    () => (activeTag ? records.filter((r) => r.tags.includes(activeTag)) : records),
    [records, activeTag],
  );

  return (
    <div className="mobile-app">
      <header className="mobile-head">
        {detail ? (
          <>
            <button className="mobile-back" onClick={handleBack}><ArrowLeft size={18} /></button>
            <div className="mobile-head-title">{detail.title || t('untitled')}</div>
            <span className="mobile-save">{saveState === 'saving' ? t('saving') : t('saved')}</span>
          </>
        ) : (
          <>
            <div className="mobile-brand">
              <span className="mobile-mark"><TypeIcon kind="brand" size={19} /></span>
              {t('appName')}<small>StashNote</small>
            </div>
            <button className="mobile-lang" onClick={() => onLang(lang === 'zh' ? 'en' : 'zh')}>
              <Languages size={15} />{t('language')}
            </button>
          </>
        )}
      </header>

      <main className="mobile-main">
        {detail ? (
          <>
            <div className="mobile-detail-actions">
              <button className="icon-btn" title={detail.pinned ? t('unpin') : t('pin')}
                onClick={() => void togglePin(detail)}>
                {detail.pinned ? <Pin size={16} className="pinned" /> : <PinOff size={16} />}
              </button>
              <button className="danger" onClick={handleDelete}><Trash2 size={14} />{t('delete')}</button>
            </div>
            <RecordEditor record={detail} t={t} onPatch={updateDetail} onPayload={updatePayload} />
          </>
        ) : tab === 'home' ? (
          <>
            <div className="mobile-search"><Search size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('search')} />
            </div>
            <div className="mobile-filter">
              {(['all', 'note', 'account'] as const).map((f) => (
                <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                  {t(f === 'all' ? 'all' : f === 'note' ? 'notes' : 'accounts')}
                </button>
              ))}
            </div>
            {allTags.length > 0 && (
              <div className="mobile-tag-row">
                {allTags.map((tag) => (
                  <button key={tag} className={activeTag === tag ? 'active' : ''}
                    onClick={() => setActiveTag(activeTag === tag ? null : tag)}>{tag}</button>
                ))}
                {activeTag && <button className="ghost" onClick={() => setActiveTag(null)}>{t('clearFilter')}</button>}
              </div>
            )}
            <div className="mobile-metrics">
              <div><TypeIcon kind="note" size={16} /><span>{t('notes')}</span><strong>{stats?.notes ?? 0}</strong></div>
              <div><TypeIcon kind="account" size={16} /><span>{t('accounts')}</span><strong>{stats?.accounts ?? 0}</strong></div>
            </div>
            <div className="mobile-cards">
              {visible.length === 0 && <div className="mobile-empty">{t('noResult')}</div>}
              {visible.map((record) => (
                <div key={record.id} className={`mobile-record ${false ? 'selected' : ''}`}>
                  <div className="mobile-record-head" onClick={() => void openRecord(record.id)}>
                    <TypeIcon kind={record.type === 'note' ? 'note' : 'account'} size={18} />
                    <div className="mobile-record-main">
                      <strong>{record.type === 'note'
                        ? record.title || t('untitled')
                        : str(record.payload, 'site') || record.title || t('untitled')}</strong>
                      <span>{record.type === 'note'
                        ? formatDate(record.updated_at)
                        : str(record.payload, 'url') || formatDate(record.updated_at)}</span>
                    </div>
                    <button className="icon-btn" title={record.pinned ? t('unpin') : t('pin')}
                      onClick={(e) => { e.stopPropagation(); void togglePin(record); }}>
                      {record.pinned ? <Pin size={14} className="pinned" /> : <PinOff size={14} />}
                    </button>
                  </div>
                  {record.type === 'account' && (
                    <AccountCard record={record} t={t} compact onCopied={notify} />
                  )}
                </div>
              ))}
            </div>
            <button className="mobile-fab" onClick={() => setModal({ kind: 'new' })}>
              <Plus size={18} />{t('newRecord')}
            </button>
          </>
        ) : (
          <>
            <div className="mobile-settings">
              <div className="mobile-setting-group">
                <div className="mobile-group-title">{t('appearSection')}</div>
                <div className="mobile-setting"><span>{t('language')}</span>
                  <button onClick={() => onLang(lang === 'zh' ? 'en' : 'zh')}>{lang === 'zh' ? '中文' : 'English'}</button>
                </div>
                <div className="mobile-setting"><span>{t('theme')}</span>
                  <button onClick={() => onTheme(theme === 'dark' ? 'light' : 'dark')}>
                    {theme === 'dark' ? t('darkTheme') : t('lightTheme')}
                  </button>
                </div>
              </div>
              <div className="mobile-setting-group">
                <div className="mobile-group-title">{t('dataSection')}</div>
                <div className="mobile-setting"><span>{t('exportData')}</span>
                  <button onClick={() => void handleExport()}><Download size={14} /></button>
                </div>
                <div className="mobile-setting"><span>{t('importData')}</span>
                  <button onClick={() => void handleImport()}><Upload size={14} /></button>
                </div>
                <div className="mobile-setting"><span>{t('recycleBin')}</span>
                  <button onClick={() => setModal({ kind: 'recycle' })}>
                    {stats?.deleted ?? 0}<Trash2 size={14} />
                  </button>
                </div>
              </div>
              <div className="mobile-setting-group">
                <div className="mobile-group-title">{t('stats')}</div>
                <div className="mobile-setting"><span>{t('records')}</span><strong>{stats?.total ?? 0}</strong></div>
                <div className="mobile-setting"><span>{t('dbPath')}</span><code>{stats?.db_path ?? '—'}</code></div>
              </div>
              <div className="mobile-warning"><AlertTriangle size={15} />{t('plainTextWarning')}</div>
              <div className="mobile-about"><Info size={14} />StashNote v0.1.0</div>
            </div>
          </>
        )}
      </main>

      {!detail && (
        <nav className="mobile-tabs">
          <button className={tab === 'home' ? 'active' : ''} onClick={() => setTab('home')}>
            <Home size={18} />{t('home')}
          </button>
          <button className={tab === 'settings' ? 'active' : ''} onClick={() => setTab('settings')}>
            <SettingsIcon size={18} />{t('settings')}
          </button>
        </nav>
      )}

      {toast && <div className={`toast ${toast.error ? 'error' : ''}`}>
        {toast.error ? <AlertTriangle size={15} /> : <Check size={15} />}{toast.text}
      </div>}

      {confirm && (
        <div className="mobile-sheet-backdrop" onClick={() => setConfirm(null)}>
          <div className="mobile-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head"><h3>{confirm.title}</h3>
              <button onClick={() => setConfirm(null)}><X size={18} /></button></div>
            <p>{confirm.message}</p>
            <div className="mobile-sheet-actions">
              <button onClick={() => setConfirm(null)}>{t('cancel')}</button>
              <button className={confirm.danger ? 'danger' : 'primary'} onClick={() => {
                const action = confirm.action;
                setConfirm(null);
                void action();
              }}>{t('confirm')}</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'new' && (
        <div className="mobile-sheet-backdrop" onClick={() => setModal(null)}>
          <div className="mobile-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head"><h3>{t('newRecord')}</h3>
              <button onClick={() => setModal(null)}><X size={18} /></button></div>
            <p>{t('chooseType')}</p>
            <div className="mobile-type-choices">
              <button onClick={() => void createRecord('note')}>
                <TypeIcon kind="note" size={28} />
                <strong>{t('newNote')}</strong><span>{t('noteDesc')}</span>
              </button>
              <button onClick={() => void createRecord('account')}>
                <TypeIcon kind="account" size={28} />
                <strong>{t('newAccount')}</strong><span>{t('accountDesc')}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'import' && (
        <div className="mobile-sheet-backdrop" onClick={() => setModal(null)}>
          <div className="mobile-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head"><h3>{t('importTitle')}</h3>
              <button onClick={() => setModal(null)}><X size={18} /></button></div>
            <p>{t('importHint')}</p>
            <div className="mobile-sheet-actions">
              <button onClick={() => setModal(null)}>{t('cancel')}</button>
              <button onClick={() => applyImport('merge')}>{t('merge')}</button>
              <button className="danger" onClick={() => applyImport('replace')}>{t('replace')}</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'recycle' && (
        <div className="mobile-sheet-backdrop" onClick={() => setModal(null)}>
          <div className="mobile-sheet" onClick={(e) => e.stopPropagation()}>
            <div className="mobile-sheet-head"><h3>{t('recycleBin')}</h3>
              <button onClick={() => setModal(null)}><X size={18} /></button></div>
            {deleted.length === 0 ? <p>{t('noDeleted')}</p> : (
              <div className="mobile-deleted-list">
                {deleted.map((record) => (
                  <div className="mobile-deleted" key={record.id}>
                    <div><strong>{record.title || t('untitled')}</strong>
                      <small>{formatDate(record.deleted_at ?? record.updated_at)}</small></div>
                    <div className="mobile-deleted-actions">
                      <button onClick={() => restore(record.id)}><RotateCcw size={14} />{t('restore')}</button>
                      <button className="danger" onClick={() => permanentDelete(record.id)}><Trash2 size={14} /></button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
