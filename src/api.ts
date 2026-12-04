import { invoke } from '@tauri-apps/api/core';
import type { ImportResult, RecordInput, Stats, StashRecord } from './types';

export const api = {
  listRecords: (type?: string | null, query?: string | null) =>
    invoke<StashRecord[]>('list_records', { recordType: type ?? null, query: query ?? null }),
  getRecord: (id: string) => invoke<StashRecord | null>('get_record', { id }),
  saveRecord: (input: RecordInput) => invoke<StashRecord>('save_record', { input }),
  deleteRecord: (id: string) => invoke<void>('delete_record', { id }),
  listDeletedRecords: () => invoke<StashRecord[]>('list_deleted_records'),
  restoreRecord: (id: string) => invoke<void>('restore_record', { id }),
  permanentlyDeleteRecord: (id: string) => invoke<void>('permanently_delete_record', { id }),
  setPinned: (id: string, pinned: boolean) => invoke<void>('set_pinned', { id, pinned }),
  listTags: () => invoke<string[]>('list_tags'),
  getDeviceId: () => invoke<string>('get_device_id'),
  getStats: () => invoke<Stats>('get_stats'),
  exportArchiveBytes: () => invoke<string>('export_archive_bytes'),
  importArchiveBytes: (dataBase64: string, mode: string) =>
    invoke<ImportResult>('import_archive_bytes', { dataBase64, mode }),
  addAttachment: (recordId: string, filename: string, mime: string, dataBase64: string) =>
    invoke<{ id: string }>('add_attachment', {
      recordId,
      filename,
      mime,
      dataBase64,
    }),
  getAttachment: (id: string) =>
    invoke<{ meta: { filename: string; mime: string }; dataBase64: string } | null>(
      'get_attachment',
      { id },
    ),
};
