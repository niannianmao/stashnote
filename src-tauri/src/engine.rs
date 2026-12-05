use crate::archive;
use crate::backend::{self, ProbeInfo};
use crate::commands::{create_snapshot, AppState};
use crate::db::Db;
use crate::models::Record;
use crate::sync::{apply_resolutions, compute_plan, preview_of, ConflictResolution, SyncPreview};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager, State};

// ---------------------------------------------------------------- 脏标记

#[derive(Default)]
pub struct Dirty {
    pub count: u64,
    pub last_change: Option<Instant>,
}

pub fn new_dirty() -> Arc<Mutex<Dirty>> {
    Arc::new(Mutex::new(Dirty::default()))
}

/// 记录一次本地改动，交给后台线程去抖后自动推送。
pub fn mark_dirty(state: &AppState) {
    if let Ok(mut dirty) = state.dirty.lock() {
        dirty.count = dirty.count.wrapping_add(1);
        dirty.last_change = Some(Instant::now());
    }
}

// ---------------------------------------------------------------- 设置

#[derive(Debug, Clone, serde::Serialize, serde::Deserialize, Default)]
pub struct SyncSettings {
    pub backend: String,
    pub dav_url: String,
    pub dav_dir: String,
    pub dav_user: String,
    pub dav_secret: String,
    pub sync_dir: String,
    pub auto_push: bool,
    pub debounce_secs: u64,
}

impl SyncSettings {
    fn configured(&self) -> bool {
        match self.backend.as_str() {
            "webdav" => !self.dav_url.trim().is_empty() && !self.dav_user.trim().is_empty(),
            "folder" => !self.sync_dir.trim().is_empty(),
            _ => false,
        }
    }

    fn dir_or_default(&self) -> String {
        if self.dav_dir.trim().is_empty() {
            "StashNote".to_string()
        } else {
            self.dav_dir.trim().to_string()
        }
    }

    fn debounce(&self) -> Duration {
        Duration::from_secs(self.debounce_secs.clamp(1, 3600))
    }
}

fn get(map: &std::collections::HashMap<String, String>, key: &str) -> String {
    map.get(key).cloned().unwrap_or_default()
}

pub fn load_settings(db: &Db) -> Result<SyncSettings, String> {
    let map = db.all_sync_state()?;
    let backend = {
        let raw = get(&map, "backend");
        if raw.trim().is_empty() {
            "webdav".to_string()
        } else {
            raw
        }
    };
    Ok(SyncSettings {
        backend,
        dav_url: get(&map, "dav_url"),
        dav_dir: get(&map, "dav_dir"),
        dav_user: get(&map, "dav_user"),
        dav_secret: get(&map, "dav_secret"),
        sync_dir: get(&map, "sync_dir"),
        auto_push: get(&map, "auto_push") == "true",
        debounce_secs: get(&map, "debounce_secs").parse().unwrap_or(30),
    })
}

pub fn save_settings(db: &Db, s: &SyncSettings) -> Result<(), String> {
    // 前端没选过同步方式时给个默认值，避免存成空串导致判定为「未配置」。
    let backend = if s.backend.trim().is_empty() {
        "webdav"
    } else {
        s.backend.trim()
    };
    db.set_sync_state("backend", backend)?;
    db.set_sync_state("dav_url", s.dav_url.trim())?;
    db.set_sync_state("dav_dir", s.dir_or_default().as_str())?;
    db.set_sync_state("dav_user", s.dav_user.trim())?;
    db.set_sync_state("dav_secret", &s.dav_secret)?;
    db.set_sync_state("sync_dir", s.sync_dir.trim())?;
    db.set_sync_state(
        "auto_push",
        if s.auto_push { "true" } else { "false" },
    )?;
    db.set_sync_state("debounce_secs", &s.debounce_secs.clamp(1, 3600).to_string())?;
    Ok(())
}

#[derive(serde::Serialize)]
pub struct SyncStatus {
    pub configured: bool,
    pub backend: String,
    pub auto_push: bool,
    pub status: String,
    pub last_sync_at: i64,
    pub last_error: String,
    pub record_count: usize,
    pub pending: bool,
}

pub fn status(db: &Db, settings: &SyncSettings, dirty_count: u64) -> Result<SyncStatus, String> {
    let map = db.all_sync_state()?;
    let record_count = db.count_active_records()?;
    let pushed: u64 = get(&map, "pushed_dirty").parse().unwrap_or(0);
    Ok(SyncStatus {
        configured: settings.configured(),
        backend: settings.backend.clone(),
        auto_push: settings.auto_push,
        status: {
            let s = get(&map, "status");
            if s.is_empty() { "idle".to_string() } else { s }
        },
        last_sync_at: get(&map, "last_sync_at").parse().unwrap_or(0),
        last_error: get(&map, "last_error"),
        record_count,
        pending: dirty_count > pushed,
    })
}

fn set_status(db: &Db, value: &str, error: &str) -> Result<(), String> {
    db.set_sync_state("status", value)?;
    db.set_sync_state("last_error", error)?;
    Ok(())
}

// ---------------------------------------------------------------- 基线文件

fn base_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
    Ok(dir.join("last_sync.stashnote"))
}

fn load_base_records(app: &AppHandle) -> Result<Vec<Record>, String> {
    let path = base_path(app)?;
    if !path.exists() {
        return Ok(Vec::new());
    }
    match archive::read_archive(&path) {
        // 基线损坏时退化为空基线：最多多报几个冲突，不会静默覆盖数据。
        Ok((data, _)) => Ok(data.records),
        Err(_) => Ok(Vec::new()),
    }
}

fn write_base(app: &AppHandle, bytes: &[u8]) -> Result<(), String> {
    let path = base_path(app)?;
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| e.to_string())?;
    }
    std::fs::write(&path, bytes).map_err(|e| format!("保存同步基线失败: {e}"))
}

fn make_backend(settings: &SyncSettings) -> Result<Box<dyn backend::SyncBackend>, String> {
    if !settings.configured() {
        return Err("尚未配置同步".to_string());
    }
    backend::build(
        &settings.backend,
        &settings.dav_url,
        &settings.dir_or_default(),
        &settings.dav_user,
        &settings.dav_secret,
        &settings.sync_dir,
    )
}

// ---------------------------------------------------------------- 连接测试

pub fn test_connection(settings: &SyncSettings) -> Result<ProbeInfo, String> {
    make_backend(settings)?.probe()
}

// ---------------------------------------------------------------- 推送

#[derive(serde::Serialize)]
pub struct PushOutcome {
    pub pushed: bool,
    pub added: usize,
    pub updated: usize,
    pub conflicts: usize,
}

pub fn push(app: &AppHandle, state: &State<'_, AppState>) -> Result<PushOutcome, String> {
    match push_inner(app, state) {
        Ok(outcome) => Ok(outcome),
        Err(err) => {
            if let Ok(db) = state.db.lock() {
                let _ = set_status(&db, "failed", &err);
            }
            Err(err)
        }
    }
}

fn push_inner(app: &AppHandle, state: &State<'_, AppState>) -> Result<PushOutcome, String> {
    let settings = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        load_settings(&db)?
    };
    let remote = make_backend(&settings)?;
    let base_records = load_base_records(app)?;

    {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        db.set_sync_state("status", "pushing")?;
    }

    let mut outcome = PushOutcome {
        pushed: false,
        added: 0,
        updated: 0,
        conflicts: 0,
    };

    let remote_file = remote.read()?;
    let base_hash = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        db.get_sync_state("last_hash")?.unwrap_or_default()
    };

    if let Some(file) = &remote_file {
        let (remote_data, remote_manifest) = archive::read_archive_bytes(&file.bytes)?;

        // 远端在别人手里变过了：先静默合并，有冲突就停手。
        if remote_manifest.hash != base_hash {
            let plan = {
                let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
                let local = db.all_records()?;
                compute_plan(&local, &remote_data.records, &base_records)
            };

            if !plan.conflicts.is_empty() {
                let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
                set_status(&db, "pending_conflict", "网盘有冲突，请手动同步")?;
                outcome.conflicts = plan.conflicts.len();
                return Ok(outcome);
            }

            {
                let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
                for record in &plan.to_upsert {
                    db.upsert_record(record)?;
                }
                for id in &plan.to_delete {
                    db.delete_record(id)?;
                }
            }
            outcome.added = plan.added;
            outcome.updated = plan.updated;
        }
    }

    let (bytes, manifest) = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        let local = db.all_records()?;
        archive::export_records_bytes(&local, &state.device_id)?
    };

    remote.write(&bytes, remote_file.as_ref().map(|f| f.etag.as_str()))?;
    write_base(app, &bytes)?;

    {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        db.set_sync_state("last_hash", &manifest.hash)?;
        db.set_sync_state("last_sync_at", &chrono::Utc::now().timestamp().to_string())?;
        let dirty_count = state.dirty.lock().map(|d| d.count).unwrap_or(0);
        db.set_sync_state("pushed_dirty", &dirty_count.to_string())?;
        set_status(&db, "idle", "")?;
    }

    outcome.pushed = true;
    Ok(outcome)
}

// ---------------------------------------------------------------- 拉取

pub fn preview(app: &AppHandle, state: &State<'_, AppState>) -> Result<SyncPreview, String> {
    let settings = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        load_settings(&db)?
    };
    let remote = make_backend(&settings)?;
    let base_records = load_base_records(app)?;

    let file = match remote.read()? {
        Some(f) => f,
        None => {
            return Ok(SyncPreview {
                added: 0,
                updated: 0,
                unchanged: 0,
                conflicts: Vec::new(),
            })
        }
    };
    let (remote_data, _) = archive::read_archive_bytes(&file.bytes)?;

    let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
    let local = db.all_records()?;
    Ok(preview_of(&compute_plan(
        &local,
        &remote_data.records,
        &base_records,
    )))
}

#[derive(serde::Serialize)]
pub struct PullResult {
    pub added: usize,
    pub updated: usize,
    pub conflicts: usize,
    pub hash: String,
}

pub fn apply(
    app: &AppHandle,
    state: &State<'_, AppState>,
    resolutions: Vec<ConflictResolution>,
) -> Result<PullResult, String> {
    let settings = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        load_settings(&db)?
    };
    let remote = make_backend(&settings)?;
    let base_records = load_base_records(app)?;

    let file = remote
        .read()?
        .ok_or_else(|| "网盘上还没有同步数据".to_string())?;
    let (remote_data, remote_manifest) = archive::read_archive_bytes(&file.bytes)?;

    create_snapshot(app, state)?;

    let (added, updated, conflicts) = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        let local = db.all_records()?;
        let mut plan = compute_plan(&local, &remote_data.records, &base_records);
        let conflicts = plan.conflicts.len();
        apply_resolutions(&mut plan, &resolutions, &local, &remote_data.records);

        for record in &plan.to_upsert {
            db.upsert_record(record)?;
        }
        for id in &plan.to_delete {
            db.delete_record(id)?;
        }
        (plan.added, plan.updated, conflicts)
    };

    write_base(app, &file.bytes)?;
    {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        db.set_sync_state("last_hash", &remote_manifest.hash)?;
        db.set_sync_state("last_sync_at", &chrono::Utc::now().timestamp().to_string())?;
        set_status(&db, "idle", "")?;
    }

    // 拉取后本地可能包含「本地胜出」的冲突项，开了自动同步就推回去收敛。
    if settings.auto_push {
        let _ = push(app, state);
    }

    Ok(PullResult {
        added,
        updated,
        conflicts,
        hash: remote_manifest.hash,
    })
}

/// 一键双向同步：先静默拉取合并远端无冲突改动，再按需推送本地改动；有冲突时停止并返回冲突数。
#[derive(serde::Serialize)]
pub struct QuickSyncOutcome {
    pub configured: bool,
    pub pushed: bool,
    pub added: usize,
    pub updated: usize,
    pub conflicts: usize,
}

pub fn quick_sync(app: &AppHandle, state: &State<'_, AppState>) -> Result<QuickSyncOutcome, String> {
    let settings = {
        let db = state.db.lock().map_err(|_| "数据库锁定失败".to_string())?;
        load_settings(&db)?
    };
    if !settings.configured() {
        return Ok(QuickSyncOutcome {
            configured: false,
            pushed: false,
            added: 0,
            updated: 0,
            conflicts: 0,
        });
    }
    let out = push(app, state)?;
    Ok(QuickSyncOutcome {
        configured: true,
        pushed: out.pushed,
        added: out.added,
        updated: out.updated,
        conflicts: out.conflicts,
    })
}

// ---------------------------------------------------------------- 后台自动推送

pub fn spawn_autopush(app: AppHandle) {
    std::thread::spawn(move || {
        let mut handled: u64 = 0;
        loop {
            std::thread::sleep(Duration::from_millis(300));
            let state = app.state::<AppState>();

            let (count, last_change) = match state.dirty.lock() {
                Ok(dirty) => (dirty.count, dirty.last_change),
                Err(_) => continue,
            };
            if count == handled {
                continue;
            }

            let settings = {
                let db = match state.db.lock() {
                    Ok(db) => db,
                    Err(_) => continue,
                };
                match load_settings(&db) {
                    Ok(s) => s,
                    Err(_) => continue,
                }
            };

            if !settings.auto_push || !settings.configured() {
                handled = count;
                continue;
            }

            let elapsed = last_change.map(|t| t.elapsed()).unwrap_or_default();
            if elapsed < settings.debounce() {
                continue;
            }

            handled = count;
            let _ = push(&app, &state);
        }
    });
}
