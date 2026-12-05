mod archive;
mod backend;
mod commands;
mod db;
mod engine;
mod models;
mod sync;

use commands::AppState;
use db::Db;
use std::sync::Mutex;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .setup(|app| {
            let dir = app.path().app_data_dir().map_err(|e| e.to_string())?;
            std::fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
            let db = Db::open(&dir.join("stashnote.db"))?;
            let retention = db.get_recycle_retention_days().unwrap_or(0);
            if retention > 0 {
                let _ = db.purge_expired_deleted(retention);
            }
            let device_id = db.get_or_create_device_id()?;
            app.manage(AppState {
                db: Mutex::new(db),
                device_id,
                dirty: engine::new_dirty(),
            });
            engine::spawn_autopush(app.handle().clone());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::list_records,
            commands::get_record,
            commands::save_record,
            commands::delete_record,
            commands::list_deleted_records,
            commands::restore_record,
            commands::permanently_delete_record,
            commands::empty_recycle_bin,
            commands::get_recycle_retention_days,
            commands::set_recycle_retention_days,
            commands::set_pinned,
            commands::list_tags,
            commands::list_tag_stats,
            commands::rename_tag,
            commands::delete_tag,
            commands::get_device_id,
            commands::get_stats,
            commands::export_archive,
            commands::import_archive,
            commands::push_to_cloud,
            commands::pull_preview,
            commands::pull_apply,
            commands::add_attachment,
            commands::get_attachment,
            commands::export_archive_bytes,
            commands::import_archive_bytes,
            commands::push_to_cloud_bytes,
            commands::pull_preview_bytes,
            commands::pull_apply_bytes,
            commands::get_sync_settings,
            commands::save_sync_settings,
            commands::get_sync_status,
            commands::test_sync_connection,
            commands::sync_push_now,
            commands::cloud_preview,
            commands::cloud_pull,
            commands::cloud_quick_sync,
        ])
        .run(tauri::generate_context!())
        .expect("error while running StashNote");
}
