//! Tauri IPC layer: commands, file watching, and change events.
//!
//! Watcher: directories are watched via `session::start_watcher` (debounced);
//! self-save echoes are filtered by content hash inside the recompute fns.

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::{AppHandle, Emitter, State};

use crate::models::{CmdError, DocumentPayload, UiState};
use crate::session::{self, AppError, Session};

pub struct AppState {
    pub session: Arc<Mutex<Option<Session>>>,
    pub store_dir: PathBuf,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChangedEvent {
    /// "doc" | "summary"
    kind: String,
    payload: DocumentPayload,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEvent {
    /// "doc" | "summary"
    kind: String,
    message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveOutcome {
    doc_hash: String,
    payload: DocumentPayload,
}

// ---------------------------------------------------------------------------
// Watcher wiring
// ---------------------------------------------------------------------------

/// Install a watcher covering the current session's doc + summary dirs.
fn install_watcher(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let paths: Vec<PathBuf> = {
        let guard = state.session.lock().expect("session lock");
        match guard.as_ref() {
            Some(s) => {
                let mut v = vec![s.doc_path.clone()];
                if let Some(p) = &s.summary_path {
                    v.push(p.clone());
                }
                v
            }
            None => return Ok(()),
        }
    };

    let app = app.clone();
    let session_arc = state.session.clone();
    let store_dir = state.store_dir.clone();

    let handle = session::start_watcher(&paths, move |changed| {        for path in changed {
            let kind = {
                let guard = session_arc.lock().expect("session lock");
                match guard.as_ref() {
                    Some(s) if path == s.doc_path => Some("doc"),
                    Some(s) if s.summary_path.as_ref() == Some(&path) => Some("summary"),
                    _ => None,
                }
            };
            let Some(kind) = kind else { continue };

            let result = {
                let mut guard = session_arc.lock().expect("session lock");
                let Some(session) = guard.as_mut() else {
                    continue;
                };
                let res = match kind {
                    "doc" => session::recompute_doc(session, &store_dir),
                    _ => session::recompute_summary(session, &store_dir),
                };
                res.map(|opt| opt.map(|payload| (kind.to_string(), payload)))
            };
            match result {
                Ok(Some((kind, payload))) => {
                    let _ = app.emit("doc://changed", ChangedEvent { kind, payload });
                }
                Ok(None) => {}
                Err(err) => {
                    let _ = app.emit(
                        "doc://error",
                        ErrorEvent {
                            kind: kind.to_string(),
                            message: err.to_string(),
                        },
                    );
                }
            }
        }
    });

    let mut guard = state.session.lock().expect("session lock");
    if let Some(session) = guard.as_mut() {
        session.watcher = Some(handle?);
    }
    Ok(())
}

/// Recompute a kind from disk under lock and emit the fresh payload.
fn recompute_and_emit(
    app: &AppHandle,
    session_arc: &Arc<Mutex<Option<Session>>>,
    store_dir: &Path,
    kind: &str,
) -> Result<Option<DocumentPayload>, AppError> {
    let mut guard = session_arc.lock().expect("session lock");
    let Some(session) = guard.as_mut() else {
        return Ok(None);
    };
    let result = match kind {
        "doc" => session::recompute_doc(session, store_dir),
        _ => session::recompute_summary(session, store_dir),
    };
    match result {
        Ok(Some(payload)) => {
            let _ = app.emit(
                "doc://changed",
                ChangedEvent {
                    kind: kind.to_string(),
                    payload: payload.clone(),
                },
            );
            Ok(Some(payload))
        }
        Ok(None) => Ok(None),
        Err(e) => Err(e),
    }
}

// ---------------------------------------------------------------------------
// Commands
// ---------------------------------------------------------------------------

fn with_session<T>(
    state: &State<'_, AppState>,
    f: impl FnOnce(&mut Session) -> Result<T, AppError>,
) -> Result<T, CmdError> {
    let mut guard = state.session.lock().expect("session lock");
    let session = guard
        .as_mut()
        .ok_or_else(|| CmdError::new("no_document", "尚未打开文档"))?;
    f(session).map_err(Into::into)
}

#[tauri::command]
pub fn open_document(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<DocumentPayload, CmdError> {
    let session = session::open_session(Path::new(&path), &state.store_dir)
        .map_err(<AppError as Into<CmdError>>::into)?;

    let payload = session.payload();
    *state.session.lock().expect("session lock") = Some(session);
    install_watcher(&app, &state).map_err(<AppError as Into<CmdError>>::into)?;
    Ok(payload)
}

#[tauri::command]
pub fn reload_document(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Option<DocumentPayload>, CmdError> {
    with_session(&state, |_session| Ok(()))?;
    // Reload outside the first lock: recompute_and_emit locks per kind.
    let doc = recompute_and_emit(&app, &state.session.clone(), &state.store_dir, "doc")
        .map_err(<AppError as Into<CmdError>>::into)?;
    let sum = recompute_and_emit(&app, &state.session.clone(), &state.store_dir, "summary")
        .map_err(<AppError as Into<CmdError>>::into)?;
    Ok(doc.or(sum))
}

#[tauri::command]
pub fn pair_summary(
    app: AppHandle,
    state: State<'_, AppState>,
    summary: String,
) -> Result<DocumentPayload, CmdError> {
    with_session(&state, |session| {
        let summary_path = PathBuf::from(&summary);
        let (text, _hash) = session::read_text(&summary_path)?;
        session::import_summary(session, &summary_path, &text);
        session::persist(session, &state.store_dir)?;
        Ok(())
    })?;
    // Cover the summary's directory in the watcher too.
    install_watcher(&app, &state).map_err(<AppError as Into<CmdError>>::into)?;
    let payload = with_session(&state, |session| Ok(session.payload()))?;
    Ok(payload)
}

#[tauri::command]
pub fn save_document(
    state: State<'_, AppState>,
    content: String,
    base_hash: String,
    force: bool,
) -> Result<SaveOutcome, CmdError> {
    with_session(&state, |session| {
        let doc_hash =
            session::write_document(session, &content, &base_hash, force, &state.store_dir)?;
        Ok(SaveOutcome {
            doc_hash,
            payload: session.payload(),
        })
    })
}

#[tauri::command]
pub fn override_sources(
    state: State<'_, AppState>,
    summary_id: String,
    block_ids: Vec<String>,
) -> Result<DocumentPayload, CmdError> {
    with_session(&state, |session| {
        session::apply_override(session, &summary_id, &block_ids, &state.store_dir)?;
        Ok(session.payload())
    })
}

#[tauri::command]
pub fn toggle_pin(
    state: State<'_, AppState>,
    summary_id: String,
    pinned: bool,
) -> Result<(), CmdError> {
    with_session(&state, |session| {
        session::toggle_pin(session, &summary_id, pinned, &state.store_dir)
    })
}

#[tauri::command]
pub fn save_ui_state(state: State<'_, AppState>, ui_state: UiState) -> Result<(), CmdError> {
    with_session(&state, |session| {
        session::save_ui_state(session, ui_state, &state.store_dir)
    })
}

/// Reveal the source file in the OS file manager.
#[tauri::command]
pub fn reveal_in_folder(path: String) -> Result<(), CmdError> {
    let p = PathBuf::from(&path);
    if !p.exists() {
        return Err(CmdError::new("not_found", "文件不存在"));
    }
    #[cfg(target_os = "windows")]
    let res = std::process::Command::new("explorer")
        .arg(format!("/select,{}", p.display()))
        .spawn();
    #[cfg(target_os = "macos")]
    let res = std::process::Command::new("open").arg("-R").arg(&p).spawn();
    #[cfg(all(unix, not(target_os = "macos")))]
    let res = match p.parent() {
        Some(dir) => std::process::Command::new("xdg-open").arg(dir).spawn(),
        None => Ok(()),
    };
    res.map_err(|e| CmdError::new("error", e.to_string()))?;
    Ok(())
}
