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
    /// "doc" | "summary" | "notes"
    kind: String,
    payload: DocumentPayload,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ErrorEvent {
    /// "doc" | "summary" | "notes"
    kind: String,
    message: String,
}

/// Which session partner a watched file change belongs to.
#[derive(Debug, Clone, Copy, PartialEq)]
enum ChangeKind {
    Doc,
    Summary,
    Notes,
}

impl ChangeKind {
    fn as_str(self) -> &'static str {
        match self {
            ChangeKind::Doc => "doc",
            ChangeKind::Summary => "summary",
            ChangeKind::Notes => "notes",
        }
    }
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

/// Install a watcher covering every session doc dir + the summary/notes dir.
fn install_watcher(app: &AppHandle, state: &AppState) -> Result<(), AppError> {
    let paths: Vec<PathBuf> = {
        let guard = state.session.lock().expect("session lock");
        match guard.as_ref() {
            Some(s) => {
                let mut v: Vec<PathBuf> = s.docs.iter().map(|d| d.path.clone()).collect();
                if let Some(p) = &s.summary_path {
                    v.push(p.clone());
                }
                if let Some(p) = &s.notes_path {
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

    let handle = session::start_watcher(&paths, move |changed| {
        for path in changed {
            // Which partner changed: a source doc (by key), the summary, or
            // the notes sidecar?
            let target = {
                let guard = session_arc.lock().expect("session lock");
                match guard.as_ref() {
                    Some(s) => {
                        if s.doc_by_path(&path).is_some() {
                            Some(ChangeKind::Doc)
                        } else if s.summary_path.as_ref() == Some(&path) {
                            Some(ChangeKind::Summary)
                        } else if s.notes_path.as_ref() == Some(&path) {
                            Some(ChangeKind::Notes)
                        } else {
                            None
                        }
                    }
                    None => None,
                }
            };
            let Some(target) = target else { continue };

            let result = {
                let mut guard = session_arc.lock().expect("session lock");
                let Some(session) = guard.as_mut() else {
                    continue;
                };
                match target {
                    ChangeKind::Doc => session::recompute_doc(session, &path, &store_dir),
                    ChangeKind::Summary => session::recompute_summary(session, &store_dir),
                    ChangeKind::Notes => session::recompute_notes(session),
                }
                .map(|opt| opt.map(|payload| (target, payload)))
            };
            match result {
                Ok(Some((kind, payload))) => {
                    let _ = app.emit(
                        "doc://changed",
                        ChangedEvent {
                            kind: kind.as_str().to_string(),
                            payload,
                        },
                    );
                }
                Ok(None) => {}
                Err(err) => {
                    let _ = app.emit(
                        "doc://error",
                        ErrorEvent {
                            kind: target.as_str().to_string(),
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

/// Recompute every partner from disk under lock and emit the fresh payload.
fn recompute_all(
    app: &AppHandle,
    session_arc: &Arc<Mutex<Option<Session>>>,
    store_dir: &Path,
) -> Result<Option<DocumentPayload>, AppError> {
    let (doc_paths, has_summary) = {
        let guard = session_arc.lock().expect("session lock");
        match guard.as_ref() {
            Some(s) => (
                s.docs.iter().map(|d| d.path.clone()).collect::<Vec<_>>(),
                s.summary_path.is_some(),
            ),
            None => return Ok(None),
        }
    };

    let mut last: Option<DocumentPayload> = None;
    for path in doc_paths {
        let mut guard = session_arc.lock().expect("session lock");
        let Some(session) = guard.as_mut() else {
            return Ok(last);
        };
        if let Some(payload) = session::recompute_doc(session, &path, store_dir)? {
            let _ = app.emit(
                "doc://changed",
                ChangedEvent {
                    kind: "doc".into(),
                    payload: payload.clone(),
                },
            );
            last = Some(payload);
        }
    }
    if has_summary {
        let mut guard = session_arc.lock().expect("session lock");
        let Some(session) = guard.as_mut() else {
            return Ok(last);
        };
        if let Some(payload) = session::recompute_summary(session, store_dir)? {
            let _ = app.emit(
                "doc://changed",
                ChangedEvent {
                    kind: "summary".into(),
                    payload: payload.clone(),
                },
            );
            last = Some(payload);
        }
        if let Some(payload) = session::recompute_notes(session)? {
            let _ = app.emit(
                "doc://changed",
                ChangedEvent {
                    kind: "notes".into(),
                    payload: payload.clone(),
                },
            );
            last = Some(payload);
        }
    }
    Ok(last)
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
    recompute_all(&app, &state.session.clone(), &state.store_dir)
        .map_err(<AppError as Into<CmdError>>::into)
}

#[tauri::command]
pub fn save_document(
    state: State<'_, AppState>,
    path: String,
    content: String,
    base_hash: String,
    force: bool,
) -> Result<SaveOutcome, CmdError> {
    with_session(&state, |session| {
        let doc_hash = session::write_document(
            session,
            Path::new(&path),
            &content,
            &base_hash,
            force,
            &state.store_dir,
        )?;
        Ok(SaveOutcome {
            doc_hash,
            payload: session.payload(),
        })
    })
}

#[tauri::command]
pub fn save_ui_state(state: State<'_, AppState>, ui_state: UiState) -> Result<(), CmdError> {
    with_session(&state, |session| {
        session::save_ui_state(session, ui_state, &state.store_dir)
    })
}

/// Save the personal notes sidecar. The path must be the session's own notes
/// file (guards against writes to arbitrary locations).
#[tauri::command]
pub fn save_notes(state: State<'_, AppState>, path: String, content: String) -> Result<(), CmdError> {
    with_session(&state, |session| {
        let expected = session.notes_path.as_ref().ok_or_else(|| {
            AppError::NotFound("没有配对的摘要，笔记不可用".to_string())
        })?;
        if expected != &PathBuf::from(&path) {
            return Err(AppError::NotFound(format!(
                "笔记路径与当前会话不符: {}",
                path
            )));
        }
        session::write_notes(session, &content)?;
        Ok(())
    })
}

/// Spawn a fresh app process (a new independent window). Each process keeps
/// its own session/watcher/mapping store, so windows can open different
/// documents without interfering with each other.
#[tauri::command]
pub fn open_new_window() -> Result<(), CmdError> {
    let exe = std::env::current_exe()
        .map_err(|e| CmdError::new("error", format!("无法定位应用: {}", e)))?;
    std::process::Command::new(exe)
        .spawn()
        .map_err(|e| CmdError::new("error", format!("启动新窗口失败: {}", e)))?;
    Ok(())
}

/// Reveal a source file in the OS file manager.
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
