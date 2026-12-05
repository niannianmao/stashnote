export type RecordType = 'note' | 'account';

export interface StashRecord {
  id: string;
  type: RecordType | string;
  title: string;
  tags: string[];
  payload: Record<string, unknown>;
  search_text: string;
  created_at: number;
  updated_at: number;
  deleted_at: number | null;
  version: number;
  device_id: string;
  revision: number;
  pinned: boolean;
}

export interface Credential {
  label: string;
  username: string;
  password: string;
  totp: string;
}

export interface RecordInput {
  id: string | null;
  type: RecordType;
  title: string;
  tags: string[];
  payload: Record<string, unknown>;
  search_text: string;
}

export interface Stats {
  total: number;
  notes: number;
  accounts: number;
  attachments: number;
  deleted: number;
  db_path: string;
}

export interface TagStat {
  name: string;
  count: number;
}

export interface ImportResult {
  imported: number;
  skipped: number;
  mode: string;
}

export interface ConflictResolution {
  id: string;
  choice: string;
}

export type Lang = 'zh' | 'en';
export type Theme = 'light' | 'dark';
export type SortMode = 'updated' | 'created' | 'title';

export interface QuickSyncOutcome {
  configured: boolean;
  pushed: boolean;
  added: number;
  updated: number;
  conflicts: number;
}

export interface SyncSettings {
  backend: string;
  dav_url: string;
  dav_dir: string;
  dav_user: string;
  dav_secret: string;
  sync_dir: string;
  auto_push: boolean;
  debounce_secs: number;
}

export interface SyncStatus {
  configured: boolean;
  backend: string;
  auto_push: boolean;
  status: string;
  last_sync_at: number;
  last_error: string;
  record_count: number;
  pending: boolean;
}

export interface SyncConflict {
  id: string;
  local_title: string;
  remote_title: string;
  local_kind: string;
  remote_kind: string;
}

export interface SyncPreview {
  added: number;
  updated: number;
  unchanged: number;
  conflicts: SyncConflict[];
}

export interface ProbeInfo {
  exists: boolean;
  record_count: number;
}

export interface PushOutcome {
  pushed: boolean;
  added: number;
  updated: number;
  conflicts: number;
}

export interface PullResult {
  added: number;
  updated: number;
  conflicts: number;
  hash: string;
}
