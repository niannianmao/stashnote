mod archive;
mod commands;
mod db;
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
            let device_id = db.get_or_create_device_id()?;
            app.manage(AppState {
                db: Mutex::new(db),
                device_id,
            });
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
            commands::set_pinned,
            commands::list_tags,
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
        ])
        .run(tauri::generate_context!())
        .expect("error while running StashNote");
}
