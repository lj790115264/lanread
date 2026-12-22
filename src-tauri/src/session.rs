//! Session core: open one summary with N source documents, keep parsed
//! blocks + mapping in memory, and recompute on file changes. Deliberately
//! Tauri-free so the whole flow is unit-testable; `commands.rs` adds IPC +
//! watcher plumbing.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use notify::Watcher as _;

use crate::matcher::{doc_key_of, rematch};
use crate::markdown;
use crate::models::{BlockInfo, CmdError, DocumentPayload, DocPayload, MappingDoc};
use crate::store::{self, StoreError};
use crate::summary;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("文件不存在或不可读: {0}")]
    NotFound(String),
    #[error("文件不是有效的 UTF-8 文本: {0}")]
    NotUtf8(String),
    #[error("摘要声明的来源文件不存在: {0}")]
    SourceHintMissing(String),
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("store error: {0}")]
    Store(#[from] StoreError),
    #[error("冲突: 文件已被外部修改")]
    Conflict { disk_hash: String },
}

impl From<AppError> for CmdError {
    fn from(e: AppError) -> Self {
        match e {
            AppError::Conflict { disk_hash } => {
                CmdError::conflict("文件已被外部修改，请选择重新加载或覆盖", disk_hash)
            }
            other => CmdError::new("error", other.to_string()),
        }
    }
}

fn now_rfc3339() -> String {
    time::OffsetDateTime::now_utc()
        .format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_default()
}

pub fn read_text(path: &Path) -> Result<(String, String), AppError> {
    let bytes = fs::read(path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => AppError::NotFound(path.display().to_string()),
        _ => AppError::Io(e),
    })?;
    let hash = store::content_hash(&bytes);
    let content = String::from_utf8(bytes)
        .map_err(|_| AppError::NotUtf8(path.display().to_string()))?;
    Ok((content, hash))
}

/// One loaded source document of the session.
#[derive(Debug, Clone)]
pub struct SourceDoc {
    /// Front matter `sources:` key, or the file stem for auto-paired docs.
    pub key: String,
    pub path: PathBuf,
    pub doc_hash: String,
    pub content: String,
    pub blocks: Vec<BlockInfo>,
}

/// Keep-alive handle for the directory watcher. Dropping it un-watches.
pub struct WatcherHandle {
    _watcher: notify::RecommendedWatcher,
    _tx: std::sync::mpsc::Sender<Vec<PathBuf>>,
}

/// Watch parent dirs of `paths`; call `on_changes` with deduped changed
/// paths after each ~400 ms quiet window (editor atomic saves emit bursts).
pub fn start_watcher<F>(paths: &[PathBuf], on_changes: F) -> Result<WatcherHandle, AppError>
where
    F: Fn(Vec<PathBuf>) + Send + 'static,
{
    let (tx, rx) = std::sync::mpsc::channel::<Vec<PathBuf>>();
    let tx_in_cb = tx.clone();
    let mut watcher =
        notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
            if let Ok(event) = res {
                let interesting = event
                    .paths
                    .iter()
                    .any(|p| p.extension().map(|e| e == "md").unwrap_or(false));
                if interesting {
                    let _ = tx_in_cb.send(event.paths);
                }
            }
        })
        .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;

    let mut watched: Vec<PathBuf> = Vec::new();
    for p in paths {
        if let Some(dir) = p.parent() {
            let dir = dir.to_path_buf();
            if !watched.contains(&dir) {
                watcher
                    .watch(&dir, notify::RecursiveMode::NonRecursive)
                    .map_err(|e| AppError::Io(std::io::Error::other(e.to_string())))?;
                watched.push(dir);
            }
        }
    }

    std::thread::spawn(move || {
        let mut pending: Vec<PathBuf> = Vec::new();
        loop {
            match std::sync::mpsc::Receiver::recv_timeout(&rx, Duration::from_millis(400)) {
                Ok(mut batch) => pending.append(&mut batch),
                Err(std::sync::mpsc::RecvTimeoutError::Timeout) => {
                    if !pending.is_empty() {
                        pending.sort();
                        pending.dedup();
                        on_changes(std::mem::take(&mut pending));
                    }
                }
                Err(std::sync::mpsc::RecvTimeoutError::Disconnected) => break,
            }
        }
    });

    Ok(WatcherHandle { _watcher: watcher, _tx: tx })
}

/// Everything held in memory for the open pair (summary + N source docs).
pub struct Session {
    /// Source documents, primary first.
    pub docs: Vec<SourceDoc>,
    pub summary_path: Option<PathBuf>,
    pub summary_hash: String,
    pub summary_text: String,
    /// Free-form personal notes sidecar (`<stem>.notes.md`, one whole
    /// Markdown document per source doc); present when a summary is paired.
    /// `notes_text`/`notes_hash` are empty when the file does not exist yet.
    pub notes_path: Option<PathBuf>,
    pub notes_text: String,
    pub notes_hash: String,
    /// (start_line, end_line, item_id) markers inside the summary file.
    pub entry_markers: Vec<(usize, usize, String)>,
    pub mapping: MappingDoc,
    pub watcher: Option<WatcherHandle>,
}

/// Derive the notes sidecar path from the summary path:
/// `<stem>.summary.md` → `<stem>.notes.md` in the same directory.
pub fn notes_path_for(summary_path: &Path) -> PathBuf {
    let stem = summary_path
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default()
        .strip_suffix(".summary.md")
        .map(|s| s.to_string())
        .unwrap_or_else(|| {
            summary_path
                .file_stem()
                .map(|s| s.to_string_lossy().to_string())
                .unwrap_or_default()
        });
    summary_path
        .parent()
        .unwrap_or(Path::new("."))
        .join(format!("{}.notes.md", stem))
}

impl Session {
    pub fn primary(&self) -> &SourceDoc {
        &self.docs[0]
    }

    pub fn doc_by_path(&self, path: &Path) -> Option<&SourceDoc> {
        self.docs.iter().find(|d| d.path == path)
    }

    /// Empty key resolves to the primary doc (legacy callers).
    pub fn doc_by_key(&self, key: &str) -> Option<&SourceDoc> {
        let key = doc_key_of(key, &self.docs[0].key);
        self.docs.iter().find(|d| d.key == key)
    }

    /// Where the mapping JSON lives: keyed by the SUMMARY once paired
    /// (the summary is the aggregation center), else by the primary doc
    /// (doc-only reading persists ui_state there).
    fn mapping_key(&self) -> PathBuf {
        self.summary_path
            .clone()
            .unwrap_or_else(|| self.docs[0].path.clone())
    }

    pub fn payload(&self) -> DocumentPayload {
        let docs = self
            .docs
            .iter()
            .map(|d| {
                let html = markdown::parse(&d.content).html;
                DocPayload {
                    key: d.key.clone(),
                    path: d.path.to_string_lossy().to_string(),
                    doc_hash: d.doc_hash.clone(),
                    content: d.content.clone(),
                    html,
                    blocks: d.blocks.clone(),
                }
            })
            .collect();
        DocumentPayload {
            active_doc: self.docs[0].key.clone(),
            docs,
            summary_path: self
                .summary_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            mapping: self.mapping.clone(),
            summary_exists: self
                .summary_path
                .as_ref()
                .map(|p| p.exists())
                .unwrap_or(false),
            summary_html: if self.summary_text.is_empty() {
                None
            } else {
                Some(markdown::render_with_markers(&self.summary_text, &self.entry_markers))
            },
            // Some whenever a summary is paired; empty content = no notes yet.
            notes: self.notes_path.as_ref().map(|p| crate::models::NotesInfo {
                path: p.to_string_lossy().to_string(),
                content: self.notes_text.clone(),
            }),
        }
    }


    fn sync_mapping_paths(&mut self) {
        self.mapping.doc_path = self.docs[0].path.to_string_lossy().to_string();
        self.mapping.doc_paths = self
            .docs
            .iter()
            .map(|d| d.path.to_string_lossy().to_string())
            .collect();
        self.mapping.doc_hash = self.docs[0].doc_hash.clone();
    }
}

/// A (docs, summary) pair resolved from one user-given file.
#[derive(Debug, Clone)]
pub struct PairResolution {
    /// (key, path) pairs, primary first.
    pub docs: Vec<(String, PathBuf)>,
    pub summary_path: Option<PathBuf>,
}

/// Decide which role the given path plays and locate ALL its partners.
/// - Given a summary: docs come from its front matter (`sources:` map, or
///   legacy single `source:`), resolved relative to the summary's directory.
/// - Given a source doc: auto-pair a sibling `<stem>.summary.md` (whose own
///   front matter may declare the full multi-source set), else fall back to
///   the stored mapping's summary path, else no summary.
pub fn resolve_pair(given: &Path, store_dir: &Path) -> Result<PairResolution, AppError> {
    let given = dunce::canonicalize(given)
        .map_err(|_| AppError::NotFound(given.display().to_string()))?;
    let name = given
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    let declared_sources = |summary_path: &Path| -> Result<Option<Vec<(String, PathBuf)>>, AppError> {
        let (content, _) = read_text(summary_path)?;
        let parsed = summary::parse_summary(&content);
        if parsed.sources.is_empty() {
            return Ok(None);
        }
        let base = summary_path.parent().unwrap_or(Path::new("."));
        let mut docs = Vec::new();
        for src in parsed.sources {
            let candidate = base.join(&src.path);
            let resolved = dunce::canonicalize(&candidate)
                .map_err(|_| AppError::SourceHintMissing(candidate.display().to_string()))?;
            if !resolved.is_file() {
                return Err(AppError::SourceHintMissing(resolved.display().to_string()));
            }
            let key = if src.key.is_empty() {
                resolved
                    .file_stem()
                    .map(|s| s.to_string_lossy().to_string())
                    .unwrap_or_default()
            } else {
                src.key
            };
            docs.push((key, resolved));
        }
        Ok(Some(docs))
    };

    // Summary side: naming convention OR declared sources.
    if let Some(stem) = name.strip_suffix(".summary.md") {
        if let Some(docs) = declared_sources(&given)? {
            return Ok(PairResolution {
                docs,
                summary_path: Some(given),
            });
        }
        let doc = given.with_file_name(format!("{}.md", stem));
        if doc.exists() {
            // The sibling may itself declare a multi-source set.
            if let Some(docs) = declared_sources(&doc)? {
                return Ok(PairResolution {
                    docs,
                    summary_path: Some(given),
                });
            }
            return Ok(PairResolution {
                docs: vec![(stem.to_string(), doc)],
                summary_path: Some(given),
            });
        }
        return Err(AppError::SourceHintMissing(format!(
            "{}（同目录未找到 {}.md 且未声明 sources）",
            given.display(),
            stem
        )));
    }

    // Doc side: prefer a sibling <stem>.summary.md.
    let stem = given
        .file_stem()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    let sibling = given.with_file_name(format!("{}.summary.md", stem));
    if sibling.exists() {
        if let Some(docs) = declared_sources(&sibling)? {
            return Ok(PairResolution {
                docs,
                summary_path: Some(sibling),
            });
        }
        return Ok(PairResolution {
            docs: vec![(stem.clone(), given.clone())],
            summary_path: Some(sibling),
        });
    }

    // Legacy fallback: a previously stored mapping may point at the summary.
    if let Some(old) = store::load(store_dir, &given) {
        if !old.summary_path.is_empty() {
            let summary_path = PathBuf::from(&old.summary_path);
            if summary_path.exists() {
                if let Some(docs) = declared_sources(&summary_path)? {
                    return Ok(PairResolution {
                        docs,
                        summary_path: Some(summary_path),
                    });
                }
                return Ok(PairResolution {
                    docs: vec![(stem, given)],
                    summary_path: Some(summary_path),
                });
            }
        }
    }

    Ok(PairResolution {
        docs: vec![(stem, given)],
        summary_path: None,
    })
}

/// (Re)read the notes sidecar into the session; empty when absent/unreadable.
fn reload_notes(session: &mut Session) {
    let (text, hash) = session
        .notes_path
        .as_ref()
        .filter(|p| p.exists())
        .and_then(|p| read_text(p).ok())
        .unwrap_or_else(|| (String::new(), String::new()));
    session.notes_text = text;
    session.notes_hash = hash;
}

/// Load the prior mapping: prefer the summary-keyed file, fall back to any
/// doc-keyed legacy file.
fn load_prior(
    store_dir: &Path,
    summary_path: Option<&Path>,
    docs: &[SourceDoc],
) -> Option<MappingDoc> {    if let Some(s) = summary_path {
        if let Some(m) = store::load(store_dir, s) {
            return Some(m);
        }
    }
    for d in docs {
        if let Some(m) = store::load(store_dir, &d.path) {
            return Some(m);
        }
    }
    None
}

/// Open a (summary, sources) pair and produce a Session.
pub fn open_session(given: &Path, store_dir: &Path) -> Result<Session, AppError> {
    let pair = resolve_pair(given, store_dir)?;

    let mut docs = Vec::new();
    for (key, path) in &pair.docs {
        let (content, doc_hash) = read_text(path)?;
        let parsed = markdown::parse(&content);
        docs.push(SourceDoc {
            key: key.clone(),
            path: path.clone(),
            doc_hash,
            content,
            blocks: parsed.blocks,
        });
    }

    let mut session = Session {
        docs,
        summary_path: None,
        summary_hash: String::new(),
        summary_text: String::new(),
        notes_path: None,
        notes_text: String::new(),
        notes_hash: String::new(),
        entry_markers: Vec::new(),
        mapping: MappingDoc::empty("", "", "", &now_rfc3339()),
        watcher: None,
    };

    // Prior mapping (carries ui_state + pins + overrides) or a fresh one.
    if let Some(old) = load_prior(store_dir, pair.summary_path.as_deref(), &session.docs) {
        session.mapping = old;
    }
    session.sync_mapping_paths();

    if let Some(summary_path) = &pair.summary_path {
        let (summary_text, _) = read_text(summary_path)?;
        import_summary(&mut session, summary_path, &summary_text);
    }
    reload_notes(&mut session);

    session.sync_mapping_paths();
    persist(&session, store_dir)?;
    Ok(session)
}

/// Import a summary text into the session: parse → build (binds anchors per
/// source doc) → re-match.
pub fn import_summary(session: &mut Session, summary_path: &Path, summary_text: &str) {
    let parsed = summary::parse_summary(summary_text);
    let docs_ref: Vec<(String, &[BlockInfo])> = session
        .docs
        .iter()
        .map(|d| (d.key.clone(), d.blocks.as_slice()))
        .collect();
    let (topics, mut items) = summary::build_structure(&parsed, &docs_ref);

    let entry_markers: Vec<(usize, usize, String)> = parsed
        .entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.start_line, e.end_line, format!("s{}", i + 1)))
        .collect();

    let mut mapping = session.mapping.clone();
    mapping.topics = topics;
    mapping.items = items;
    mapping.summary_path = summary_path.to_string_lossy().to_string();
    mapping.generated_at = now_rfc3339();
    session.mapping = mapping;
    session.summary_path = Some(summary_path.to_path_buf());
    session.summary_text = summary_text.to_string();
    session.entry_markers = entry_markers;
    session.summary_hash = store::content_hash(summary_text.as_bytes());
    session.notes_path = Some(notes_path_for(summary_path));

    let docs_ref: Vec<(String, &[BlockInfo])> = session
        .docs
        .iter()
        .map(|d| (d.key.clone(), d.blocks.as_slice()))
        .collect();
    rematch(&docs_ref, &mut session.mapping.items);
}

/// Recompute ONE source document after it changed on disk. Returns the fresh
/// payload when something changed; Ok(None) when the disk content matches
/// what we have (e.g. our own save echoed by the watcher).
pub fn recompute_doc(
    session: &mut Session,
    doc_path: &Path,
    store_dir: &Path,
) -> Result<Option<DocumentPayload>, AppError> {
    let doc_path = dunce::canonicalize(doc_path).unwrap_or_else(|_| doc_path.to_path_buf());
    let idx = session
        .docs
        .iter()
        .position(|d| d.path == doc_path)
        .ok_or_else(|| AppError::NotFound(doc_path.display().to_string()))?;

    let (content, hash) = read_text(&session.docs[idx].path)?;
    if hash == session.docs[idx].doc_hash {
        return Ok(None);
    }
    let parsed = markdown::parse(&content);
    {
        let doc = &mut session.docs[idx];
        doc.content = content;
        doc.doc_hash = hash;
        doc.blocks = parsed.blocks;
    }
    let docs_ref: Vec<(String, &[BlockInfo])> = session
        .docs
        .iter()
        .map(|d| (d.key.clone(), d.blocks.as_slice()))
        .collect();
    rematch(&docs_ref, &mut session.mapping.items);
    session.sync_mapping_paths();
    persist(session, store_dir)?;
    Ok(Some(session.payload()))
}

/// Recompute after the summary file changed on disk.
pub fn recompute_summary(
    session: &mut Session,
    store_dir: &Path,
) -> Result<Option<DocumentPayload>, AppError> {
    let Some(summary_path) = session.summary_path.clone() else {
        return Ok(None);
    };
    if !summary_path.exists() {
        return Err(AppError::NotFound(summary_path.display().to_string()));
    }
    let (text, hash) = read_text(&summary_path)?;
    if hash == session.summary_hash {
        return Ok(None);
    }
    import_summary(session, &summary_path, &text);
    persist(session, store_dir)?;
    Ok(Some(session.payload()))
}

/// Save the full notes sidecar content. Last-write-wins: the notes file is
/// app-managed, so there is no conflict banner; external edits flow back
/// through the watcher (`recompute_notes`). Returns the new content hash.
pub fn write_notes(session: &mut Session, content: &str) -> Result<String, AppError> {
    let Some(path) = session.notes_path.clone() else {
        return Err(AppError::NotFound("没有配对的摘要，笔记不可用".to_string()));
    };
    // Atomic write (same pattern as write_document).
    let dir = path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&dir)?;
    let tmp = tempfile::Builder::new()
        .prefix(".lanread-notes-")
        .tempfile_in(&dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), content.as_bytes())?;
    tmp.persist(&path).map_err(|e| AppError::Io(e.error))?;

    let hash = store::content_hash(content.as_bytes());
    session.notes_text = content.to_string();
    session.notes_hash = hash.clone();
    Ok(hash)
}

/// Recompute after the notes file changed on disk. Returns the fresh payload
/// when something changed; Ok(None) when the disk content matches what we
/// have (e.g. our own save echoed by the watcher).
pub fn recompute_notes(session: &mut Session) -> Result<Option<DocumentPayload>, AppError> {
    let Some(path) = session.notes_path.clone() else {
        return Ok(None);
    };
    if !path.exists() {
        if session.notes_hash.is_empty() {
            return Ok(None);
        }
        // Deleted externally: reset to "no notes yet".
        session.notes_text = String::new();
        session.notes_hash = String::new();
        return Ok(Some(session.payload()));
    }
    let (text, hash) = read_text(&path)?;
    if hash == session.notes_hash {
        return Ok(None);
    }
    session.notes_text = text;
    session.notes_hash = hash;
    Ok(Some(session.payload()))
}

/// Save editor content back to ONE source file with conflict detection.
/// Returns the new content hash.
pub fn write_document(
    session: &mut Session,
    doc_path: &Path,
    content: &str,
    base_hash: &str,
    force: bool,
    store_dir: &Path,
) -> Result<String, AppError> {
    let doc_path = dunce::canonicalize(doc_path).unwrap_or_else(|_| doc_path.to_path_buf());
    let idx = session
        .docs
        .iter()
        .position(|d| d.path == doc_path)
        .ok_or_else(|| AppError::NotFound(doc_path.display().to_string()))?;

    // Conflict check against the CURRENT disk content: if another process
    // changed the file since the editor loaded it, refuse unless forced.
    let disk_hash = if session.docs[idx].path.exists() {
        store::content_hash(&fs::read(&session.docs[idx].path)?)
    } else {
        String::new()
    };
    if !base_hash.is_empty() && !force && disk_hash != base_hash {
        return Err(AppError::Conflict { disk_hash });
    }

    // Atomic write.
    let dir = session.docs[idx]
        .path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&dir)?;
    let tmp = tempfile::Builder::new()
        .prefix(".lanread-save-")
        .tempfile_in(&dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), content.as_bytes())?;
    tmp.persist(&session.docs[idx].path)
        .map_err(|e| AppError::Io(e.error))?;

    // Adopt the new content locally.
    let hash = store::content_hash(content.as_bytes());
    {
        let doc = &mut session.docs[idx];
        doc.content = content.to_string();
        doc.doc_hash = hash.clone();
        doc.blocks = markdown::parse(content).blocks;
    }
    let docs_ref: Vec<(String, &[BlockInfo])> = session
        .docs
        .iter()
        .map(|d| (d.key.clone(), d.blocks.as_slice()))
        .collect();
    rematch(&docs_ref, &mut session.mapping.items);
    session.sync_mapping_paths();
    persist(session, store_dir)?;
    Ok(hash)
}

pub fn save_ui_state(
    session: &mut Session,
    ui: crate::models::UiState,
    store_dir: &Path,
) -> Result<(), AppError> {
    session.mapping.ui_state = ui;
    persist(session, store_dir)?;
    Ok(())
}

pub fn persist(session: &Session, store_dir: &Path) -> Result<(), AppError> {
    store::save(store_dir, &session.mapping_key(), &session.mapping)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn write(path: &Path, content: &str) {
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).expect("mkdir");
        }
        fs::write(path, content).expect("write");
    }

    fn setup(name: &str) -> (tempfile::TempDir, tempfile::TempDir, PathBuf, PathBuf) {
        let docs = tempfile::tempdir().expect("docs tmp");
        let store = tempfile::tempdir().expect("store tmp");
        let doc = docs.path().join(name).join("doc.md");
        let sum = docs.path().join(name).join("doc.summary.md");
        (docs, store, doc, sum)
    }

    #[test]
    fn open_pairs_summary_and_binds_anchors() {
        let (_d, store, doc, sum) = setup("pair1");
        write(&doc, "# 标题\n\n第一段正文内容。\n\n第二段正文内容。\n");
        write(
            &sum,
            "---\nlanread:\n  source: ./doc.md\n---\n## 主题\n\n- [必读] 关于第一段的要点 [¶](lanread://L3)\n- 关于第二段的要点 [¶](lanread://L5)\n",
        );
        let mut session = open_session(&sum, store.path()).expect("open");
        assert_eq!(session.docs.len(), 1);
        assert_eq!(session.docs[0].path, doc);
        assert_eq!(session.mapping.items.len(), 2);
        assert_eq!(session.mapping.items[0].priority, crate::models::Priority::MustRead);
        let s0 = &session.mapping.items[0].sources[0];
        assert_eq!(s0.block_id, "b_2"); // heading b_1, para b_2
        assert_eq!(s0.status, crate::models::SourceStatus::Matched);
        assert_eq!(session.mapping.items[1].sources[0].block_id, "b_3");
        let payload = session.payload();
        assert_eq!(payload.docs.len(), 1);
        assert!(payload.docs[0].html.contains("data-block-id"));
        let _ = &mut session;
        let reloaded = open_session(&doc, store.path()).expect("reopen");
        assert_eq!(reloaded.mapping.items.len(), 2);
    }

    #[test]
    fn aggregate_summary_binds_anchors_per_doc() {
        let docs_dir = tempfile::tempdir().expect("docs tmp");
        let store = tempfile::tempdir().expect("store tmp");
        let dir = docs_dir.path();
        let a = dir.join("R26-alpha.md");
        let b = dir.join("R30-beta.md");
        let sum = dir.join("汇总.summary.md");
        write(&a, "甲文档第一段。\n\n甲文档第二段。\n");
        write(&b, "乙文档第一段。\n\n乙文档第二段。\n");
        write(
            &sum,
            "---\nlanread:\n  sources:\n    r26: ./R26-alpha.md\n    r30: ./R30-beta.md\n---\n## 总览\n\n- 跨文档要点 [¶](lanread://r26/L1) [¶](lanread://r30/L3)\n",
        );
        let session = open_session(&sum, store.path()).expect("open");
        assert_eq!(session.docs.len(), 2);
        assert_eq!(session.docs[0].key, "r26");
        assert_eq!(session.docs[1].key, "r30");
        let item = &session.mapping.items[0];
        assert_eq!(item.sources.len(), 2);
        assert_eq!(
            (item.sources[0].doc.as_str(), item.sources[0].block_id.as_str()),
            ("r26", "b_1")
        );
        assert_eq!(
            (item.sources[1].doc.as_str(), item.sources[1].block_id.as_str()),
            ("r30", "b_2")
        );
        // Block ids repeat across docs; the doc key disambiguates.
        assert_eq!(session.docs[0].blocks[0].id, "b_1");
        assert_eq!(session.docs[1].blocks[0].id, "b_1");
    }

    #[test]
    fn doc_change_produces_shifted_drifted_stale() {
        let (_d, store, doc, sum) = setup("pair2");
        write(&doc, "段落甲内容。\n\n段落乙拥有完全不同的文本。\n\n段落丙有着第三种独立表述。\n");
        write(&sum, "## 主题\n\n- 甲要点 [¶](lanread://L1)\n- 乙要点 [¶](lanread://L3)\n- 丙要点 [¶](lanread://L5)\n");
        let mut session = open_session(&doc, store.path()).expect("open");

        // Insert a new paragraph before 乙; rewrite 丙 completely.
        write(&doc, "段落甲内容。\n\n新插入的段落。\n\n段落乙拥有完全不同的文本。\n\n完全重写后的另一段全新文字。\n");
        let payload = recompute_doc(&mut session, &doc, store.path())
            .expect("recompute")
            .expect("changed");
        let items = &payload.mapping.items;
        // 甲: untouched at b_1 → id + hash still match.
        assert_eq!(items[0].sources[0].status, crate::models::SourceStatus::Matched);
        // 乙: its old id b_2 now wraps the inserted paragraph; hash missed,
        // similarity low → stale.
        assert_eq!(items[1].sources[0].status, crate::models::SourceStatus::Stale);
        // 丙: its old id b_3 now wraps 乙's moved text — dissimilar → stale.
        assert_eq!(items[2].sources[0].status, crate::models::SourceStatus::Stale);
    }

    #[test]
    fn save_conflict_detected_then_force_overwrites() {
        let (_d, store, doc, sum) = setup("pair5");
        write(&doc, "原始内容。\n");
        write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        let base = session.docs[0].doc_hash.clone();

        // External edit behind our back.
        write(&doc, "被外部修改的内容。\n");
        let err = write_document(&mut session, &doc, "我的编辑。\n", &base, false, store.path());
        match err {
            Err(AppError::Conflict { .. }) => {}
            other => panic!("expected conflict, got {:?}", other.map(|_| ())),
        }
        // Force wins.
        let hash = write_document(&mut session, &doc, "我的编辑。\n", &base, true, store.path())
            .expect("force save");
        assert_eq!(fs::read_to_string(&doc).expect("read"), "我的编辑。\n");
        assert_eq!(hash, session.docs[0].doc_hash);
        // Self-save echo is a no-op.
        assert!(recompute_doc(&mut session, &doc, store.path())
            .expect("echo")
            .is_none());
    }

    #[test]
    fn ui_state_roundtrip_and_multi_doc_persist_by_summary() {
        let docs_dir = tempfile::tempdir().expect("docs tmp");
        let store = tempfile::tempdir().expect("store tmp");
        let dir = docs_dir.path();
        let a = dir.join("A.md");
        let b = dir.join("B.md");
        let sum = dir.join("汇总.summary.md");
        write(&a, "甲内容。\n");
        write(&b, "乙内容。\n");
        write(
            &sum,
            "---\nlanread:\n  sources:\n    a: ./A.md\n    b: ./B.md\n---\n## 总览\n\n- 要点 [¶](lanread://a/L1)\n",
        );
        let mut session = open_session(&sum, store.path()).expect("open");
        let mut ui = crate::models::UiState::default();
        ui.split_ratio = 0.42;
        save_ui_state(&mut session, ui, store.path()).expect("save ui");
        let reopened = open_session(&sum, store.path()).expect("reopen");
        assert!((reopened.mapping.ui_state.split_ratio - 0.42).abs() < 1e-9);
        assert_eq!(reopened.mapping.doc_paths.len(), 2);
    }

    #[test]
    fn only_the_changed_doc_recomputes() {
        let docs_dir = tempfile::tempdir().expect("docs tmp");
        let store = tempfile::tempdir().expect("store tmp");
        let dir = docs_dir.path();
        let a = dir.join("A.md");
        let b = dir.join("B.md");
        let sum = dir.join("汇总.summary.md");
        write(&a, "甲第一段。\n\n甲第二段。\n");
        write(&b, "乙第一段。\n\n乙第二段。\n");
        write(
            &sum,
            "---\nlanread:\n  sources:\n    a: ./A.md\n    b: ./B.md\n---\n## 总览\n\n- 甲要点 [¶](lanread://a/L1)\n- 乙要点 [¶](lanread://b/L3)\n",
        );
        let mut session = open_session(&sum, store.path()).expect("open");
        // Change ONLY doc B.
        write(&b, "乙第一段。\n\n乙第二段被改写。\n");
        let payload = recompute_doc(&mut session, &b, store.path())
            .expect("recompute")
            .expect("changed");
        // A's anchor untouched, B's rewritten paragraph drifted.
        let items = &payload.mapping.items;
        assert_eq!(items[0].sources[0].status, crate::models::SourceStatus::Matched);
        assert_eq!(items[1].sources[0].doc, "b");
        // Echo is a no-op.
        assert!(recompute_doc(&mut session, &b, store.path())
            .expect("echo")
            .is_none());
    }

    #[test]
    fn notes_sidecar_roundtrip_and_echo_filter() {
        let (_d, store, doc, sum) = setup("pair6");
        write(&doc, "正文内容。\n");
        write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");
        let mut session = open_session(&doc, store.path()).expect("open");

        // Path derives from the summary, same directory.
        let notes_path = session.notes_path.clone().expect("notes path");
        assert_eq!(notes_path, sum.with_file_name("doc.notes.md"));
        assert!(!notes_path.exists());
        let before = session.payload().notes.expect("notes always present");
        assert!(before.content.is_empty());

        // First save creates the file (free-form markdown, user-owned).
        let hash = write_notes(&mut session, "# 我的思考\n\n主线是可控参数 [¶](lanread://s/k1)。\n")
            .expect("write notes");
        assert!(notes_path.exists());
        assert_eq!(hash, session.notes_hash);
        assert_eq!(
            session.payload().notes.expect("notes in payload").content,
            session.notes_text
        );

        // Self-save echo is a no-op.
        assert!(recompute_notes(&mut session).expect("echo").is_none());

        // External change flows back.
        write(&notes_path, "# 我的思考\n\n外部修改的内容。\n");
        let payload = recompute_notes(&mut session).expect("recompute").expect("changed");
        assert_eq!(
            payload.notes.expect("notes").content.contains("外部修改"),
            true
        );

        // Deletion resets to empty (no change when already empty).
        fs::remove_file(&notes_path).expect("remove");
        let payload = recompute_notes(&mut session).expect("recompute").expect("reset");
        assert!(payload.notes.expect("notes").content.is_empty());
        assert!(recompute_notes(&mut session).expect("still-empty").is_none());

        // Notes survive a session reopen (keyed by the summary's directory).
        write(&notes_path, "重开后仍在 [¶](lanread://s/k2)。\n");
        let reopened = open_session(&doc, store.path()).expect("reopen");
        assert_eq!(reopened.notes_text.contains("重开后仍在"), true);
    }

    #[test]
    fn notes_without_summary_are_unavailable() {
        let docs_dir = tempfile::tempdir().expect("docs tmp");
        let store = tempfile::tempdir().expect("store tmp");
        let doc = docs_dir.path().join("孤立.md");
        write(&doc, "没有摘要的文档。\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        assert!(session.notes_path.is_none());
        assert!(session.payload().notes.is_none());
        let err = write_notes(&mut session, "内容").expect_err("no summary");
        match err {
            AppError::NotFound(_) => {}
            other => panic!("expected NotFound, got {:?}", other),
        }
        assert!(recompute_notes(&mut session).expect("no-op").is_none());
    }
}
