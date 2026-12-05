import { invoke } from '@tauri-apps/api/core';
import type {
  ImportResult, ProbeInfo, PullResult, PushOutcome, QuickSyncOutcome, RecordInput, Stats,
  StashRecord, SyncPreview, SyncSettings, SyncStatus, TagStat,
} from './types';

export const api = {
  listRecords: (type?: string | null, query?: string | null) =>
    invoke<StashRecord[]>('list_records', { recordType: type ?? null, query: query ?? null }),
  getRecord: (id: string) => invoke<StashRecord | null>('get_record', { id }),
  saveRecord: (input: RecordInput) => invoke<StashRecord>('save_record', { input }),
  deleteRecord: (id: string) => invoke<void>('delete_record', { id }),
  listDeletedRecords: () => invoke<StashRecord[]>('list_deleted_records'),
  restoreRecord: (id: string) => invoke<void>('restore_record', { id }),
  permanentlyDeleteRecord: (id: string) => invoke<void>('permanently_delete_record', { id }),
  emptyRecycleBin: () => invoke<number>('empty_recycle_bin'),
  getRecycleRetentionDays: () => invoke<number>('get_recycle_retention_days'),
  setRecycleRetentionDays: (days: number) => invoke<number>('set_recycle_retention_days', { days }),
  setPinned: (id: string, pinned: boolean) => invoke<void>('set_pinned', { id, pinned }),
  listTags: () => invoke<string[]>('list_tags'),
  listTagStats: () => invoke<TagStat[]>('list_tag_stats'),
  renameTag: (oldTag: string, newTag: string) => invoke<number>('rename_tag', { oldTag, newTag }),
  deleteTag: (tag: string) => invoke<number>('delete_tag', { tag }),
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
  getSyncSettings: () => invoke<SyncSettings>('get_sync_settings'),
  saveSyncSettings: (settings: SyncSettings) =>
    invoke<void>('save_sync_settings', { settings }),
  getSyncStatus: () => invoke<SyncStatus>('get_sync_status'),
  testSyncConnection: (settings: SyncSettings) =>
    invoke<ProbeInfo>('test_sync_connection', { settings }),
  syncPushNow: () => invoke<PushOutcome>('sync_push_now'),
  cloudPreview: () => invoke<SyncPreview>('cloud_preview'),
  cloudPull: (resolutions: { id: string; choice: string }[]) =>
    invoke<PullResult>('cloud_pull', { resolutions }),
  cloudQuickSync: () => invoke<QuickSyncOutcome>('cloud_quick_sync'),
};
