//! Lanread: AI-assisted Markdown reader (summary ⇄ source anchored reading).

pub mod commands;
pub mod markdown;
pub mod matcher;
pub mod models;
pub mod session;
pub mod store;
pub mod summary;

use std::sync::{Arc, Mutex};

use commands::AppState;
use tauri::Manager as _;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let store_dir = app
                .path()
                .app_data_dir()?
                .join("mappings");
            std::fs::create_dir_all(&store_dir)?;
            app.manage(AppState {
                session: Arc::new(Mutex::new(None)),
                store_dir,
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            commands::open_document,
            commands::reload_document,
            commands::pair_summary,
            commands::save_document,
            commands::override_sources,
            commands::toggle_pin,
            commands::save_ui_state,
            commands::reveal_in_folder,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
