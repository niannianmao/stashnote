import { openUrl } from '@tauri-apps/plugin-opener';
import type { Credential, Lang, SyncSettings, Theme } from './types';
import { translate, type TranslationKey } from './i18n';

export const DEFAULT_DAV_URL = 'https://dav.jianguoyun.com/dav/';

export const EMPTY_SYNC: SyncSettings = {
  backend: 'webdav',
  dav_url: DEFAULT_DAV_URL,
  dav_dir: 'StashNote',
  dav_user: '',
  dav_secret: '',
  sync_dir: '',
  auto_push: false,
  debounce_secs: 30,
};

/**
 * 数据库里没有配置时各字段都是空字符串，直接展开会把默认值覆盖成空，
 * 导致 backend 变成 ""、configured() 判定为未配置。这里逐项兜底。
 */
export const normalizeSync = (form: Partial<SyncSettings> | null | undefined): SyncSettings => {
  const src = form ?? {};
  return {
    backend: src.backend || EMPTY_SYNC.backend,
    dav_url: src.dav_url || EMPTY_SYNC.dav_url,
    dav_dir: src.dav_dir || EMPTY_SYNC.dav_dir,
    dav_user: src.dav_user ?? '',
    dav_secret: src.dav_secret ?? '',
    sync_dir: src.sync_dir ?? '',
    auto_push: Boolean(src.auto_push),
    debounce_secs: src.debounce_secs && src.debounce_secs > 0 ? src.debounce_secs : 30,
  };
};

export const htmlToText = (html: string) => {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  return doc.body.textContent?.trim() ?? '';
};

export const str = (payload: Record<string, unknown>, key: string) =>
  typeof payload[key] === 'string' ? (payload[key] as string) : '';

export const arr = (payload: Record<string, unknown>, key: string) =>
  Array.isArray(payload[key]) ? (payload[key] as { name: string; value: string }[]) : [];

const emptyCredential = (): Credential => ({ label: '', username: '', password: '', totp: '' });

export const getCredentials = (payload: Record<string, unknown>): Credential[] => {
  const list = payload.credentials;
  if (Array.isArray(list) && list.length > 0) {
    return list.map((item) => {
      const c = item as Partial<Credential>;
      return {
        label: typeof c.label === 'string' ? c.label : '',
        username: typeof c.username === 'string' ? c.username : '',
        password: typeof c.password === 'string' ? c.password : '',
        totp: typeof c.totp === 'string' ? c.totp : '',
      };
    });
  }
  if (Array.isArray(list)) return [emptyCredential()];
  const legacy = {
    label: '',
    username: str(payload, 'username'),
    password: str(payload, 'password'),
    totp: str(payload, 'totp'),
  };
  return legacy.username || legacy.password || legacy.totp ? [legacy] : [emptyCredential()];
};

export const newCredential = emptyCredential;

export async function copyText(text: string): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    return;
  } catch {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    document.execCommand('copy');
    textarea.remove();
  }
}

export const bytesToBase64 = (bytes: Uint8Array) => {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
};

export const base64ToBytes = (base64: string) => {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

export const initialLang = (): Lang =>
  localStorage.getItem('stashnote-lang') === 'en' ? 'en' : 'zh';

export const initialTheme = (): Theme =>
  localStorage.getItem('stashnote-theme') === 'dark' ? 'dark' : 'light';

export const makeTranslator = (lang: Lang) => (key: TranslationKey) => translate(lang, key);

export const notePreview = (payload: Record<string, unknown>) => {
  const text = str(payload, 'text').trim();
  if (text) return text.replace(/\s+/g, ' ');
  const html = str(payload, 'html');
  return html ? htmlToText(html).replace(/\s+/g, ' ') : '';
};

export async function openExternalUrl(rawUrl: string): Promise<void> {
  const trimmed = rawUrl.trim();
  if (!trimmed) return;
  const normalized = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    await openUrl(normalized);
  } catch {
    window.open(normalized, '_blank', 'noopener,noreferrer');
  }
}

export const formatDate = (timestamp: number) =>
  new Date(timestamp * 1000).toLocaleString(langFromLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });

const langFromLocale = () => (localStorage.getItem('stashnote-lang') === 'en' ? 'en-US' : 'zh-CN');
