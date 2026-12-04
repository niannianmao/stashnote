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
