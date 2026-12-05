use crate::archive;
use crate::db::Db;
use crate::models::{ArchiveData, AttachmentMeta, Manifest, Record, RecordInput};
use crate::sync::{apply_resolutions, compute_plan, preview_of, ConflictResolution, SyncPreview};
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};

pub struct AppState {
    pub db: Mutex<Db>,
    pub device_id: String,
    pub dirty: std::sync::Arc<Mutex<crate::engine::Dirty>>,
}

fn db_lock<'a>(state: &'a State<'_, AppState>) -> Result<std::sync::MutexGuard<'a, Db>, String> {
    state.db.lock().map_err(|_| "数据库锁定失败".to_string())
}

fn data_dir(app: &AppHandle) -> Result<PathBuf, String> {
    app.path().app_data_dir().map_err(|e| e.to_string())
}

fn base_path(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("last_sync.stashnote"))
}

fn snapshot_dir(app: &AppHandle) -> Result<PathBuf, String> {
    Ok(data_dir(app)?.join("snapshots"))
}

pub(crate) fn build_archive(db: &Db) -> Result<ArchiveData, String> {
    let mut data = ArchiveData {
        records: db.all_records()?,
        attachments: db.list_attachment_meta()?,
        attachment_bytes: Default::default(),
    };
    for (meta, bytes) in db.all_attachments()? {
        data.attachment_bytes.insert(meta.id, bytes);
    }
    Ok(data)
}

pub(crate) fn create_snapshot(app: &AppHandle, state: &State<'_, AppState>) -> Result<(), String> {
    let db = db_lock(state)?;
    let data = build_archive(&db)?;
    let dir = snapshot_dir(app)?;
    std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let name = format!(
        "snapshot-{}-{}.stashnote",
        chrono::Utc::now().format("%Y%m%d-%H%M%S"),
        state.device_id
    );
    archive::export_archive(&dir.join(name), &data, &state.device_id)?;
    Ok(())
}

#[derive(serde::Serialize)]
pub struct Stats {
    pub total: usize,
    pub notes: usize,
    pub accounts: usize,
    pub attachments: usize,
    pub deleted: usize,
    pub db_path: String,
}

#[derive(serde::Serialize)]
pub struct ImportResult {
    pub imported: usize,
    pub skipped: usize,
    pub mode: String,
}

#[derive(serde::Serialize)]
pub struct SyncResult {
    pub added: usize,
    pub updated: usize,
    pub conflicts: usize,
    pub hash: String,
}

#[derive(serde::Serialize)]
pub struct AttachmentInfo {
    pub meta: AttachmentMeta,
    pub data_base64: String,
}

#[tauri::command]
pub fn list_records(
    state: State<'_, AppState>,
    record_type: Option<String>,
    query: Option<String>,
) -> Result<Vec<Record>, String> {
    let db = db_lock(&state)?;
    db.list_records(record_type.as_deref(), query.as_deref())
}

#[tauri::command]
pub fn get_record(state: State<'_, AppState>, id: String) -> Result<Option<Record>, String> {
    let db = db_lock(&state)?;
    db.get_record(&id)
}

#[tauri::command]
pub fn save_record(
    state: State<'_, AppState>,
    input: RecordInput,
) -> Result<Record, String> {
    let device_id = state.device_id.clone();
    let saved = {
        let db = db_lock(&state)?;
        db.save_record(input, &device_id)
    }?;
    crate::engine::mark_dirty(&state);
    Ok(saved)
}

#[tauri::command]
pub fn delete_record(state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let db = db_lock(&state)?;
        db.delete_record(&id)?;
    }
    crate::engine::mark_dirty(&state);
    Ok(())
}

#[derive(serde::Serialize)]
pub struct TagStat {
    pub name: String,
    pub count: usize,
}

#[tauri::command]
pub fn list_tags(state: State<'_, AppState>) -> Result<Vec<String>, String> {
    let db = db_lock(&state)?;
    let mut tags = std::collections::BTreeSet::new();
    for record in db.all_records()? {
        if record.deleted_at.is_none() {
            for tag in record.tags {
                tags.insert(tag);
            }
        }
    }
    Ok(tags.into_iter().collect())
}

#[tauri::command]
pub fn list_tag_stats(state: State<'_, AppState>) -> Result<Vec<TagStat>, String> {
    let db = db_lock(&state)?;
    let mut counts = std::collections::BTreeMap::<String, usize>::new();
    for record in db.all_records()? {
        if record.deleted_at.is_none() {
            for tag in record.tags {
                *counts.entry(tag).or_insert(0) += 1;
            }
        }
    }
    Ok(counts
        .into_iter()
        .map(|(name, count)| TagStat { name, count })
        .collect())
}

#[tauri::command]
pub fn rename_tag(
    state: State<'_, AppState>,
    old_tag: String,
    new_tag: String,
) -> Result<usize, String> {
    let device_id = state.device_id.clone();
    let updated = {
        let db = db_lock(&state)?;
        db.rename_tag(&old_tag, &new_tag, &device_id)?
    };
    if updated > 0 {
        crate::engine::mark_dirty(&state);
    }
    Ok(updated)
}

#[tauri::command]
pub fn delete_tag(state: State<'_, AppState>, tag: String) -> Result<usize, String> {
    let device_id = state.device_id.clone();
    let updated = {
        let db = db_lock(&state)?;
        db.delete_tag(&tag, &device_id)?
    };
    if updated > 0 {
        crate::engine::mark_dirty(&state);
    }
    Ok(updated)
}

#[tauri::command]
pub fn list_deleted_records(state: State<'_, AppState>) -> Result<Vec<Record>, String> {
    let db = db_lock(&state)?;
    db.list_deleted_records()
}

#[tauri::command]
pub fn restore_record(state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let db = db_lock(&state)?;
        db.restore_record(&id)?;
    }
    crate::engine::mark_dirty(&state);
    Ok(())
}

#[tauri::command]
pub fn permanently_delete_record(state: State<'_, AppState>, id: String) -> Result<(), String> {
    {
        let db = db_lock(&state)?;
        db.permanently_delete_record(&id)?;
    }
    crate::engine::mark_dirty(&state);
    Ok(())
}

#[tauri::command]
pub fn empty_recycle_bin(state: State<'_, AppState>) -> Result<usize, String> {
    let deleted = {
        let db = db_lock(&state)?;
        db.empty_recycle_bin()?
    };
    if deleted > 0 {
        crate::engine::mark_dirty(&state);
    }
    Ok(deleted)
}

#[tauri::command]
pub fn get_recycle_retention_days(state: State<'_, AppState>) -> Result<u32, String> {
    let db = db_lock(&state)?;
    db.get_recycle_retention_days()
}

#[tauri::command]
pub fn set_recycle_retention_days(state: State<'_, AppState>, days: u32) -> Result<usize, String> {
    let purged = {
        let db = db_lock(&state)?;
        db.set_recycle_retention_days(days)?;
        db.purge_expired_deleted(days)?
    };
    if purged > 0 {
        crate::engine::mark_dirty(&state);
    }
    Ok(purged)
}

#[tauri::command]
pub fn set_pinned(state: State<'_, AppState>, id: String, pinned: bool) -> Result<(), String> {
    {
        let db = db_lock(&state)?;
        db.set_pinned(&id, pinned)?;
    }
    crate::engine::mark_dirty(&state);
    Ok(())
}

#[tauri::command]
pub fn get_device_id(state: State<'_, AppState>) -> Result<String, String> {
    Ok(state.device_id.clone())
}

#[tauri::command]
pub fn get_stats(app: AppHandle, state: State<'_, AppState>) -> Result<Stats, String> {
    let db = db_lock(&state)?;
    let records = db.all_records()?;
    let active: Vec<&Record> = records.iter().filter(|r| r.deleted_at.is_none()).collect();
    Ok(Stats {
        total: active.len(),
        notes: active.iter().filter(|r| r.record_type == "note").count(),
        accounts: active.iter().filter(|r| r.record_type == "account").count(),
        attachments: db.list_attachment_meta()?.len(),
        deleted: records.len() - active.len(),
        db_path: data_dir(&app)?
            .join("stashnote.db")
            .to_string_lossy()
            .to_string(),
    })
}

#[tauri::command]
pub fn export_archive(
    state: State<'_, AppState>,
    path: String,
) -> Result<Manifest, String> {
    let db = db_lock(&state)?;
    let data = build_archive(&db)?;
    archive::export_archive(Path::new(&path), &data, &state.device_id)
}

#[tauri::command]
pub fn import_archive(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    mode: String,
) -> Result<ImportResult, String> {
    let (data, _manifest) = archive::read_archive(Path::new(&path))?;
    create_snapshot(&app, &state)?;
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    let local_ids: HashSet<String> = local.iter().map(|r| r.id.clone()).collect();
    let mut imported = 0;
    let mut skipped = 0;

    if mode == "replace" {
        let pairs: Vec<(AttachmentMeta, Vec<u8>)> = data
            .attachments
            .iter()
            .filter_map(|meta| {
                data.attachment_bytes
                    .get(&meta.id)
                    .map(|bytes| (meta.clone(), bytes.clone()))
            })
            .collect();
        db.replace_all(&data.records, &pairs)?;
        imported = data.records.len();
    } else {
        for record in &data.records {
            let take = match db.get_record(&record.id)? {
                None => true,
                Some(existing) => record.updated_at > existing.updated_at,
            };
            if take {
                db.upsert_record(record)?;
                imported += 1;
            } else {
                skipped += 1;
            }
        }
        let existing_attachments: HashSet<String> = db
            .list_attachment_meta()?
            .into_iter()
            .map(|m| m.id)
            .collect();
        for meta in &data.attachments {
            if !existing_attachments.contains(&meta.id) {
                if let Some(bytes) = data.attachment_bytes.get(&meta.id) {
                    db.insert_attachment(meta, bytes)?;
                }
            }
        }
    }
    let _ = local_ids;
    drop(db);
    crate::engine::mark_dirty(&state);
    Ok(ImportResult {
        imported,
        skipped,
        mode,
    })
}

#[tauri::command]
pub fn push_to_cloud(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Manifest, String> {
    let db = db_lock(&state)?;
    let data = build_archive(&db)?;
    let manifest = archive::export_archive(Path::new(&path), &data, &state.device_id)?;
    archive::copy_file(Path::new(&path), &base_path(&app)?)?;
    Ok(manifest)
}

#[tauri::command]
pub fn pull_preview(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<SyncPreview, String> {
    let (remote, _manifest) = archive::read_archive(Path::new(&path))?;
    let base_path = base_path(&app)?;
    let base = if base_path.exists() {
        archive::read_archive(&base_path)?.0.records
    } else {
        Vec::new()
    };
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    Ok(preview_of(&compute_plan(&local, &remote.records, &base)))
}

#[tauri::command]
pub fn pull_apply(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
    resolutions: Vec<ConflictResolution>,
) -> Result<SyncResult, String> {
    let (remote, manifest) = archive::read_archive(Path::new(&path))?;
    let base_path = base_path(&app)?;
    let base = if base_path.exists() {
        archive::read_archive(&base_path)?.0.records
    } else {
        Vec::new()
    };
    create_snapshot(&app, &state)?;
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    let mut plan = compute_plan(&local, &remote.records, &base);
    let conflict_count = plan.conflicts.len();
    apply_resolutions(&mut plan, &resolutions, &local, &remote.records);

    for record in &plan.to_upsert {
        db.upsert_record(record)?;
    }
    for id in &plan.to_delete {
        db.delete_record(id)?;
    }

    let active_ids: HashSet<String> = db
        .all_records()?
        .into_iter()
        .filter(|r| r.deleted_at.is_none())
        .map(|r| r.id)
        .collect();
    let existing_attachments: HashSet<String> = db
        .list_attachment_meta()?
        .into_iter()
        .map(|m| m.id)
        .collect();
    for meta in &remote.attachments {
        if active_ids.contains(&meta.record_id) && !existing_attachments.contains(&meta.id) {
            if let Some(bytes) = remote.attachment_bytes.get(&meta.id) {
                db.insert_attachment(meta, bytes)?;
            }
        }
    }

    archive::copy_file(Path::new(&path), &base_path)?;
    Ok(SyncResult {
        added: plan.added,
        updated: plan.updated,
        conflicts: conflict_count,
        hash: manifest.hash,
    })
}

#[tauri::command]
pub fn export_archive_bytes(state: State<'_, AppState>) -> Result<String, String> {
    use base64::Engine;
    let db = db_lock(&state)?;
    let data = build_archive(&db)?;
    let (bytes, _manifest) = archive::export_archive_bytes(&data, &state.device_id)?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn import_archive_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    data_base64: String,
    mode: String,
) -> Result<ImportResult, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("归档解码失败: {e}"))?;
    let (data, _manifest) = archive::read_archive_bytes(&bytes)?;
    create_snapshot(&app, &state)?;
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    let mut imported = 0;
    let mut skipped = 0;

    if mode == "replace" {
        let pairs: Vec<(AttachmentMeta, Vec<u8>)> = data
            .attachments
            .iter()
            .filter_map(|meta| {
                data.attachment_bytes
                    .get(&meta.id)
                    .map(|bytes| (meta.clone(), bytes.clone()))
            })
            .collect();
        db.replace_all(&data.records, &pairs)?;
        imported = data.records.len();
    } else {
        for record in &data.records {
            let take = match db.get_record(&record.id)? {
                None => true,
                Some(existing) => record.updated_at > existing.updated_at,
            };
            if take {
                db.upsert_record(record)?;
                imported += 1;
            } else {
                skipped += 1;
            }
        }
        let existing_attachments: HashSet<String> = db
            .list_attachment_meta()?
            .into_iter()
            .map(|m| m.id)
            .collect();
        for meta in &data.attachments {
            if !existing_attachments.contains(&meta.id) {
                if let Some(bytes) = data.attachment_bytes.get(&meta.id) {
                    db.insert_attachment(meta, bytes)?;
                }
            }
        }
    }
    let _ = local;
    drop(db);
    crate::engine::mark_dirty(&state);
    Ok(ImportResult {
        imported,
        skipped,
        mode,
    })
}

#[tauri::command]
pub fn push_to_cloud_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<String, String> {
    use base64::Engine;
    let db = db_lock(&state)?;
    let data = build_archive(&db)?;
    let (bytes, _manifest) = archive::export_archive_bytes(&data, &state.device_id)?;
    let base = base_path(&app)?;
    if let Some(parent) = base.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&base, &bytes).map_err(|e| format!("保存同步基线失败: {e}"))?;
    Ok(base64::engine::general_purpose::STANDARD.encode(bytes))
}

#[tauri::command]
pub fn pull_preview_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    data_base64: String,
) -> Result<SyncPreview, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("归档解码失败: {e}"))?;
    let (remote, _manifest) = archive::read_archive_bytes(&bytes)?;
    let base_file = base_path(&app)?;
    let base = if base_file.exists() {
        archive::read_archive(&base_file)?.0.records
    } else {
        Vec::new()
    };
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    Ok(preview_of(&compute_plan(&local, &remote.records, &base)))
}

#[tauri::command]
pub fn pull_apply_bytes(
    app: AppHandle,
    state: State<'_, AppState>,
    data_base64: String,
    resolutions: Vec<ConflictResolution>,
) -> Result<SyncResult, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("归档解码失败: {e}"))?;
    let (remote, manifest) = archive::read_archive_bytes(&bytes)?;
    let base_file = base_path(&app)?;
    let base = if base_file.exists() {
        archive::read_archive(&base_file)?.0.records
    } else {
        Vec::new()
    };
    create_snapshot(&app, &state)?;
    let db = db_lock(&state)?;
    let local = db.all_records()?;
    let mut plan = compute_plan(&local, &remote.records, &base);
    let conflict_count = plan.conflicts.len();
    apply_resolutions(&mut plan, &resolutions, &local, &remote.records);

    for record in &plan.to_upsert {
        db.upsert_record(record)?;
    }
    for id in &plan.to_delete {
        db.delete_record(id)?;
    }

    let active_ids: HashSet<String> = db
        .all_records()?
        .into_iter()
        .filter(|r| r.deleted_at.is_none())
        .map(|r| r.id)
        .collect();
    let existing_attachments: HashSet<String> = db
        .list_attachment_meta()?
        .into_iter()
        .map(|m| m.id)
        .collect();
    for meta in &remote.attachments {
        if active_ids.contains(&meta.record_id) && !existing_attachments.contains(&meta.id) {
            if let Some(bytes) = remote.attachment_bytes.get(&meta.id) {
                db.insert_attachment(meta, bytes)?;
            }
        }
    }

    if let Some(parent) = base_file.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&base_file, &bytes).map_err(|e| format!("保存同步基线失败: {e}"))?;
    Ok(SyncResult {
        added: plan.added,
        updated: plan.updated,
        conflicts: conflict_count,
        hash: manifest.hash,
    })
}

#[tauri::command]
pub fn add_attachment(
    state: State<'_, AppState>,
    record_id: String,
    filename: String,
    mime: String,
    data_base64: String,
) -> Result<AttachmentMeta, String> {
    use base64::Engine;
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(&data_base64)
        .map_err(|e| format!("附件解码失败: {e}"))?;
    let meta = AttachmentMeta {
        id: uuid::Uuid::new_v4().to_string(),
        record_id,
        filename,
        mime,
        created_at: chrono::Utc::now().timestamp(),
    };
    let db = db_lock(&state)?;
    db.insert_attachment(&meta, &bytes)?;
    Ok(meta)
}

#[tauri::command]
pub fn get_attachment(
    state: State<'_, AppState>,
    id: String,
) -> Result<Option<AttachmentInfo>, String> {
    use base64::Engine;
    let db = db_lock(&state)?;
    Ok(db.get_attachment(&id)?.map(|(meta, bytes)| AttachmentInfo {
        meta,
        data_base64: base64::engine::general_purpose::STANDARD.encode(bytes),
    }))
}

// ---------------------------------------------------------------- 网盘同步

#[tauri::command]
pub fn get_sync_settings(state: State<'_, AppState>) -> Result<crate::engine::SyncSettings, String> {
    let db = db_lock(&state)?;
    crate::engine::load_settings(&db)
}

#[tauri::command]
pub fn save_sync_settings(
    state: State<'_, AppState>,
    settings: crate::engine::SyncSettings,
) -> Result<(), String> {
    let db = db_lock(&state)?;
    crate::engine::save_settings(&db, &settings)
}

#[tauri::command]
pub fn get_sync_status(state: State<'_, AppState>) -> Result<crate::engine::SyncStatus, String> {
    let db = db_lock(&state)?;
    let settings = crate::engine::load_settings(&db)?;
    let dirty_count = state.dirty.lock().map(|d| d.count).unwrap_or(0);
    crate::engine::status(&db, &settings, dirty_count)
}

#[tauri::command]
pub async fn test_sync_connection(
    settings: crate::engine::SyncSettings,
) -> Result<crate::backend::ProbeInfo, String> {
    tauri::async_runtime::spawn_blocking(move || crate::engine::test_connection(&settings))
        .await
        .map_err(|e| format!("测试失败: {e}"))?
}

#[tauri::command]
pub async fn sync_push_now(app: AppHandle) -> Result<crate::engine::PushOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::engine::push(&app, &state)
    })
    .await
    .map_err(|e| format!("推送失败: {e}"))?
}

#[tauri::command]
pub async fn cloud_preview(app: AppHandle) -> Result<SyncPreview, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::engine::preview(&app, &state)
    })
    .await
    .map_err(|e| format!("读取失败: {e}"))?
}

#[tauri::command]
pub async fn cloud_pull(
    app: AppHandle,
    resolutions: Vec<ConflictResolution>,
) -> Result<crate::engine::PullResult, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::engine::apply(&app, &state, resolutions)
    })
    .await
    .map_err(|e| format!("同步失败: {e}"))?
}

#[tauri::command]
pub async fn cloud_quick_sync(app: AppHandle) -> Result<crate::engine::QuickSyncOutcome, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let state = app.state::<AppState>();
        crate::engine::quick_sync(&app, &state)
    })
    .await
    .map_err(|e| format!("同步失败: {e}"))?
}
