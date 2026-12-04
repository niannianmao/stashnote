import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { open, save } from '@tauri-apps/plugin-dialog';
import { readFile, writeFile } from '@tauri-apps/plugin-fs';
import {
  Home, Settings as SettingsIcon, Pin, PinOff, Trash2,
  RotateCcw, Download, Upload, Languages, Sun, Moon, Search, Plus, X,
  AlertTriangle, Check, Info,
} from 'lucide-react';
import { api } from '../api';
import { RecordEditor } from '../components/RecordEditor';
import { AccountCard } from '../components/AccountCard';
import { TypeIcon } from '../components/TypeIcon';
import { base64ToBytes, bytesToBase64, formatDate, getCredentials, makeTranslator, str } from '../shared';
import type { Lang, RecordType, StashRecord, Stats, Theme } from '../types';
import './desktop.css';

type Page = 'home' | 'settings';
type Filter = 'all' | RecordType;
type Modal =
  | { kind: 'import'; data: string }
  | { kind: 'recycle' }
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

export function DesktopApp({ lang, theme, onLang, onTheme }: Props) {
  const t = useMemo(() => makeTranslator(lang), [lang]);

  const [page, setPage] = useState<Page>('home');
  const [records, setRecords] = useState<StashRecord[]>([]);
  const [deleted, setDeleted] = useState<StashRecord[]>([]);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const [activeTag, setActiveTag] = useState<string | null>(null);
  const [detail, setDetail] = useState<StashRecord | null>(null);
  const [saveState, setSaveState] = useState<'idle' | 'saving' | 'saved'>('idle');
  const [stats, setStats] = useState<Stats | null>(null);
  const [toast, setToast] = useState<{ text: string; error?: boolean } | null>(null);
  const [modal, setModal] = useState<Modal>(null);
  const [confirm, setConfirm] = useState<ConfirmState>(null);
  const skipSaveRef = useRef(false);
  const toastTimer = useRef<number | null>(null);
  const detailRef = useRef<StashRecord | null>(null);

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
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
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

  useEffect(() => {
    void refresh();
  }, [refresh]);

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
          credentials: [{ label: '', username: '', password: '', totp: '' }],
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
      setPage('home');
      setModal(null);
      await refresh();
    } catch (e) {
      notify(String(e), true);
    }
  }, [t, refresh, notify]);

  useEffect(() => {
    if (!detail || !detail.id) return;
    if (skipSaveRef.current) {
      skipSaveRef.current = false;
      return;
    }
    setSaveState('saving');
    const timer = window.setTimeout(async () => {
      try {
        await api.saveRecord({
          id: detail.id,
          type: detail.type as RecordType,
          title: detail.title,
          tags: detail.tags,
          payload: detail.payload,
          search_text: detail.search_text,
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
    setDetail((prev) => {
      if (!prev) return prev;
      const payload = { ...prev.payload, ...patch };
      const searchText = prev.type === 'note'
        ? str(payload, 'text')
        : [str(payload, 'site'), str(payload, 'url'), str(payload, 'remark'),
          ...getCredentials(payload).flatMap((c) => [c.label, c.username])].join(' ');
      return { ...prev, payload, search_text: searchText };
    });
  }, []);

  const handleDelete = useCallback(() => {
    if (!detail) return;
    const id = detail.id;
    setConfirm({
      title: t('delete'),
      message: t('confirmDelete'),
      danger: true,
      action: async () => {
        try {
          await api.deleteRecord(id);
          setDetail(null);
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
      if (detail?.id === record.id) updateDetail({ pinned: !record.pinned });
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
        setDetail(null);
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

  const allTags = useMemo(() => {
    const set = new Set<string>();
    records.forEach((r) => r.tags.forEach((tag) => set.add(tag)));
    return [...set].sort();
  }, [records]);

  const visibleRecords = useMemo(
    () => (activeTag ? records.filter((r) => r.tags.includes(activeTag)) : records),
    [records, activeTag],
  );

  const home = (
    <div className="home-page">
      <section className="overview">
        <div className="metric">
          <TypeIcon kind="note" size={17} />
          <span className="metric-label">{t('notes')}</span>
          <strong>{stats?.notes ?? 0}</strong>
        </div>
        <div className="metric">
          <TypeIcon kind="account" size={17} />
          <span className="metric-label">{t('accounts')}</span>
          <strong>{stats?.accounts ?? 0}</strong>
        </div>
        <div className="metric">
          <TypeIcon kind="archive" size={17} />
          <span className="metric-label">{t('attachments')}</span>
          <strong>{stats?.attachments ?? 0}</strong>
        </div>
        <div className="metric quick">
          <span className="metric-label">{t('quickNew')}</span>
          <div className="quick-actions">
            <button className="primary" onClick={() => setModal({ kind: 'new' })}><Plus size={14} />{t('newRecord')}</button>
          </div>
        </div>
      </section>

      <section className="workspace">
        <div className="list-panel">
          <div className="panel-head">
            <div className="search-wrap">
              <Search size={15} />
              <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('search')} />
            </div>
            <button className="icon-btn" title={t('recycleBin')} onClick={() => setModal({ kind: 'recycle' })}>
              <Trash2 size={15} />
              {stats && stats.deleted > 0 && <span className="badge">{stats.deleted}</span>}
            </button>
          </div>

          <div className="filter-row">
            {(['all', 'note', 'account'] as Filter[]).map((f) => (
              <button key={f} className={filter === f ? 'active' : ''} onClick={() => setFilter(f)}>
                {t(f === 'all' ? 'all' : f === 'note' ? 'notes' : 'accounts')}
              </button>
            ))}
          </div>

          {allTags.length > 0 && (
            <div className="tag-row">
              <span className="tag-row-label">{t('filterByTag')}</span>
              {allTags.map((tag) => (
                <button key={tag} className={activeTag === tag ? 'active' : ''}
                  onClick={() => setActiveTag(activeTag === tag ? null : tag)}>{tag}</button>
              ))}
              {activeTag && <button className="ghost" onClick={() => setActiveTag(null)}>{t('clearFilter')}</button>}
            </div>
          )}

          <div className="record-list">
            {visibleRecords.length === 0 && <div className="empty-hint">{t('noResult')}</div>}
            {visibleRecords.map((record) => (
              <div key={record.id} className={`record-entry ${detail?.id === record.id ? 'selected' : ''}`}>
                <div className="record-entry-head" onClick={() => void openRecord(record.id)}>
                  {record.type === 'note' ? (
                    <>
                      <span className="record-icon"><TypeIcon kind="note" size={17} /></span>
                      <div className="record-main">
                        <div className="record-title">{record.title || t('untitled')}</div>
                        <div className="record-meta">{formatDate(record.updated_at)}</div>
                      </div>
                    </>
                  ) : (
                    <>
                      <span className="record-icon"><TypeIcon kind="account" size={17} /></span>
                      <div className="record-main">
                        <div className="record-title">{str(record.payload, 'site') || record.title || t('untitled')}</div>
                        <div className="record-meta">{str(record.payload, 'url') || formatDate(record.updated_at)}</div>
                      </div>
                    </>
                  )}
                  <button className="icon-btn"
                    title={record.pinned ? t('unpin') : t('pin')}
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
        </div>

        <div className="editor-panel">
          {detail ? (
            <>
              <div className="editor-actions">
                <span className="save-state">{saveState === 'saving' ? t('saving') : t('saved')}</span>
                <button className="icon-btn" title={detail.pinned ? t('unpin') : t('pin')}
                  onClick={() => void togglePin(detail)}>
                  {detail.pinned ? <Pin size={15} className="pinned" /> : <PinOff size={15} />}
                </button>
                <button className="danger" onClick={() => void handleDelete()}><Trash2 size={14} />{t('delete')}</button>
              </div>
              <RecordEditor record={detail} t={t} onPatch={updateDetail} onPayload={updatePayload} />
            </>
          ) : (
            <div className="editor-empty">
              <div className="empty-mark">匣</div>
              <p>{t('noSelection')}</p>
            </div>
          )}
        </div>
      </section>
    </div>
  );

  const settings = (
    <div className="settings-page">
      <section className="settings-card">
        <h3>{t('appearSection')}</h3>
        <div className="setting-row">
          <div><div className="setting-title">{t('language')}</div><div className="setting-desc">中文 / English</div></div>
          <div className="segmented">
            <button className={lang === 'zh' ? 'active' : ''} onClick={() => onLang('zh')}><Languages size={14} /> 中文</button>
            <button className={lang === 'en' ? 'active' : ''} onClick={() => onLang('en')}>English</button>
          </div>
        </div>
        <div className="setting-row">
          <div><div className="setting-title">{t('theme')}</div><div className="setting-desc">{theme === 'dark' ? t('darkTheme') : t('lightTheme')}</div></div>
          <div className="segmented">
            <button className={theme === 'light' ? 'active' : ''} onClick={() => onTheme('light')}><Sun size={14} />{t('lightTheme')}</button>
            <button className={theme === 'dark' ? 'active' : ''} onClick={() => onTheme('dark')}><Moon size={14} />{t('darkTheme')}</button>
          </div>
        </div>
      </section>

      <section className="settings-card">
        <h3>{t('dataSection')}</h3>
        <p className="settings-hint">{t('dataHint')}</p>
        <div className="setting-row">
          <div><div className="setting-title">{t('exportData')}</div><div className="setting-desc">.stashnote</div></div>
          <button className="primary" onClick={() => void handleExport()}><Download size={14} />{t('exportData')}</button>
        </div>
        <div className="setting-row">
          <div><div className="setting-title">{t('importData')}</div><div className="setting-desc">{t('merge')} / {t('replace')}</div></div>
          <button onClick={() => void handleImport()}><Upload size={14} />{t('importData')}</button>
        </div>
        <div className="setting-row">
          <div><div className="setting-title">{t('recycleBin')}</div><div className="setting-desc">{stats?.deleted ?? 0} {t('records')}</div></div>
          <button onClick={() => setModal({ kind: 'recycle' })}><Trash2 size={14} />{t('recycleBin')}</button>
        </div>
      </section>

      <section className="settings-card">
        <h3>{t('stats')}</h3>
        <div className="setting-row"><div className="setting-title">{t('records')}</div><strong>{stats?.total ?? 0}</strong></div>
        <div className="setting-row"><div className="setting-title">{t('notes')}</div><strong>{stats?.notes ?? 0}</strong></div>
        <div className="setting-row"><div className="setting-title">{t('accounts')}</div><strong>{stats?.accounts ?? 0}</strong></div>
        <div className="setting-row"><div className="setting-title">{t('dbPath')}</div><code>{stats?.db_path ?? '—'}</code></div>
      </section>

      <section className="settings-card warning">
        <h3>{t('securitySection')}</h3>
        <p><AlertTriangle size={15} /> {t('plainTextWarning')}</p>
      </section>

      <section className="settings-card">
        <h3>{t('about')}</h3>
        <div className="setting-row"><div className="setting-title">{t('appName')}</div><span>StashNote</span></div>
        <div className="setting-row"><div className="setting-title">{t('version')}</div><span>0.1.0</span></div>
        <div className="setting-row"><div className="setting-title">{t('deviceId')}</div><DeviceId /></div>
      </section>
    </div>
  );

  return (
    <div className="desktop-app">
      <nav className="nav-rail">
        <div className="brand"><span className="brand-mark"><TypeIcon kind="brand" size={22} /></span><span>{t('appName')}<small>StashNote</small></span></div>
        <button className={page === 'home' ? 'active' : ''} onClick={() => setPage('home')}>
          <Home size={17} />{t('home')}
        </button>
        <button className={page === 'settings' ? 'active' : ''} onClick={() => setPage('settings')}>
          <SettingsIcon size={17} />{t('settings')}
        </button>
        <div className="nav-foot">
          <Info size={13} />
          <span>v0.1.0 · {t('plainTextWarning').slice(0, 6)}</span>
        </div>
      </nav>

      <main className="desktop-main">
        <header className="page-head">
          <h1>{t(page)}</h1>
          <span className="page-sub">{page === 'home' ? t('recent') : t('dataSection')}</span>
        </header>
        {page === 'home' ? home : settings}
      </main>

      {toast && (
        <div className={`toast ${toast.error ? 'error' : ''}`}>
          {toast.error ? <AlertTriangle size={16} /> : <Check size={16} />}{toast.text}
        </div>
      )}

      {confirm && (
        <div className="modal-backdrop" onClick={() => setConfirm(null)}>
          <div className="modal confirm-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h3>{confirm.title}</h3><button onClick={() => setConfirm(null)}><X size={17} /></button></div>
            <p>{confirm.message}</p>
            <div className="modal-actions">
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
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal new-modal" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h3>{t('newRecord')}</h3><button onClick={() => setModal(null)}><X size={17} /></button></div>
            <p>{t('chooseType')}</p>
            <div className="type-choices">
              <button className="type-choice" onClick={() => void createRecord('note')}>
                <TypeIcon kind="note" size={30} />
                <strong>{t('newNote')}</strong>
                <span>{t('noteDesc')}</span>
              </button>
              <button className="type-choice" onClick={() => void createRecord('account')}>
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
            <div className="modal-head"><h3>{t('importTitle')}</h3><button onClick={() => setModal(null)}><X size={17} /></button></div>
            <p>{t('importHint')}</p>
            <div className="modal-actions">
              <button onClick={() => setModal(null)}>{t('cancel')}</button>
              <button onClick={() => void applyImport('merge')}>{t('merge')}</button>
              <button className="danger" onClick={() => void applyImport('replace')}>{t('replace')}</button>
            </div>
          </div>
        </div>
      )}

      {modal?.kind === 'recycle' && (
        <div className="modal-backdrop" onClick={() => setModal(null)}>
          <div className="modal wide" onClick={(e) => e.stopPropagation()}>
            <div className="modal-head"><h3>{t('recycleBin')}</h3><button onClick={() => setModal(null)}><X size={17} /></button></div>
            {deleted.length === 0 ? <p>{t('noDeleted')}</p> : (
              <div className="deleted-list">
                {deleted.map((record) => (
                  <div className="deleted-item" key={record.id}>
                    <div>
                      <strong>{record.title || t('untitled')}</strong>
                      <small>{formatDate(record.deleted_at ?? record.updated_at)}</small>
                    </div>
                    <div className="deleted-actions">
                      <button onClick={() => void restore(record.id)}><RotateCcw size={14} />{t('restore')}</button>
                      <button className="danger" onClick={() => void permanentDelete(record.id)}><Trash2 size={14} />{t('permanentDelete')}</button>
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

function DeviceId() {
  const [id, setId] = useState('');
  useEffect(() => {
    api.getDeviceId().then(setId).catch(() => setId('—'));
  }, []);
  return <code>{id || '—'}</code>;
}
