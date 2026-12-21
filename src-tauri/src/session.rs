//! Session core: open a (source, summary) pair, keep parsed blocks + mapping
//! in memory, and recompute on file changes. Deliberately Tauri-free so the
//! whole flow is unit-testable; `commands.rs` adds IPC + watcher plumbing.

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Duration;

use notify::Watcher as _;

use crate::matcher::rematch;
use crate::markdown;
use crate::models::{BlockInfo, CmdError, DocumentPayload, MappingDoc};
use crate::store::{self, StoreError};
use crate::summary;

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("文件不存在或不可读: {0}")]
    NotFound(String),
    #[error("文件不是有效的 UTF-8 文本: {0}")]
    NotUtf8(String),
    #[error("摘要的 lanread.source 指向不存在的文件: {0}")]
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

/// A (doc, summary) pair resolved from one user-given file.
#[derive(Debug, Clone)]
pub struct PairResolution {
    pub doc_path: PathBuf,
    pub summary_path: Option<PathBuf>,
}

/// Decide which of the two roles the given path plays and locate its partner.
pub fn resolve_pair(given: &Path, store_dir: &Path) -> Result<PairResolution, AppError> {
    let given = dunce::canonicalize(given)
        .map_err(|_| AppError::NotFound(given.display().to_string()))?;
    let name = given
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_default();

    // Obvious summary naming: <stem>.summary.md → sibling source.
    if let Some(stem) = name.strip_suffix(".summary.md") {
        let doc = given.with_file_name(format!("{}.md", stem));
        if doc.exists() {
            return Ok(PairResolution {
                doc_path: doc,
                summary_path: Some(given),
            });
        }
    }

    // Front matter hint: read the file and look for lanread.source.
    if let Ok((content, _)) = read_text(&given) {
        let parsed = summary::parse_summary(&content);
        if let Some(hint) = parsed.source_hint {
            let base = given.parent().unwrap_or(Path::new("."));
            let candidate = base.join(&hint);
            let candidate = dunce::canonicalize(&candidate).ok();
            let candidate = candidate.filter(|p| p.is_file());
            if let Some(doc) = candidate {
                // Only treat as summary if the hint does not point at itself.
                if doc != given {
                    return Ok(PairResolution {
                        doc_path: doc,
                        summary_path: Some(given),
                    });
                }
            } else if !hint.is_empty() {
                // The file claims a source that we cannot find: treat the
                // given file as a summary of an unknown source.
                if name.ends_with(".md") {
                    return Err(AppError::SourceHintMissing(hint));
                }
            }
        }
    }

    // Otherwise: the given file is the source document. Auto-pair a sibling
    // <stem>.summary.md, or fall back to the stored mapping's summary.
    let stem = given.file_stem().map(|s| s.to_string_lossy().to_string()).unwrap_or_default();
    let sibling = given.with_file_name(format!("{}.summary.md", stem));
    let summary_path = if sibling.exists() {
        Some(sibling)
    } else {
        store::load(store_dir, &given).and_then(|m| {
            let p = PathBuf::from(&m.summary_path);
            if !m.summary_path.is_empty() && p.exists() {
                Some(p)
            } else {
                None
            }
        })
    };
    Ok(PairResolution {
        doc_path: given,
        summary_path,
    })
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
    let mut watcher = notify::recommended_watcher(move |res: Result<notify::Event, notify::Error>| {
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

/// Everything held in memory for the open document pair.
pub struct Session {
    pub doc_path: PathBuf,
    pub summary_path: Option<PathBuf>,
    pub doc_hash: String,
    pub summary_hash: String,
    pub content: String,
    /// Raw summary text (kept for document-mode rendering).
    pub summary_text: String,
    /// (start_line, end_line, item_id) markers inside the summary file.
    pub entry_markers: Vec<(usize, usize, String)>,
    pub blocks: Vec<BlockInfo>,
    pub mapping: MappingDoc,
    pub watcher: Option<WatcherHandle>,
}

impl Session {
    pub fn payload(&self) -> DocumentPayload {
        DocumentPayload {
            doc_path: self.doc_path.to_string_lossy().to_string(),
            summary_path: self
                .summary_path
                .as_ref()
                .map(|p| p.to_string_lossy().to_string()),
            doc_hash: self.doc_hash.clone(),
            content: self.content.clone(),
            html: markdown::parse(&self.content).html,
            blocks: self.blocks.clone(),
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
        }
    }
}

/// Import a summary text into the session: parse → build → bind anchors →
/// inherit pinned/manual_override → re-match.
pub fn import_summary(session: &mut Session, summary_path: &Path, summary_text: &str) {
    let parsed = summary::parse_summary(summary_text);
    let (topics, mut items) = summary::build_structure(&parsed, &session.blocks);

    // (start_line, end_line, item_id) markers for document-mode rendering;
    // entries and items are built 1:1 and in order.
    let entry_markers: Vec<(usize, usize, String)> = parsed
        .entries
        .iter()
        .enumerate()
        .map(|(i, e)| (e.start_line, e.end_line, format!("s{}", i + 1)))
        .collect();

    store::inherit_state(&session.mapping, &mut items);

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

    rematch(&session.blocks, &mut session.mapping.items);
}

/// Open a (source, summary) pair and produce a Session. `store_dir` is where
/// mapping JSONs live.
pub fn open_session(given: &Path, store_dir: &Path) -> Result<Session, AppError> {
    let pair = resolve_pair(given, store_dir)?;
    let (content, doc_hash) = read_text(&pair.doc_path)?;
    let parsed_doc = markdown::parse(&content);

    let mut session = Session {
        doc_path: pair.doc_path.clone(),
        summary_path: None,
        doc_hash,
        summary_hash: String::new(),
        content,
        summary_text: String::new(),
        entry_markers: Vec::new(),
        blocks: parsed_doc.blocks,
        mapping: MappingDoc::empty(
            &pair.doc_path.to_string_lossy(),
            "",
            "",
            &now_rfc3339(),
        ),
        watcher: None,
    };
    session.mapping.doc_hash = session.doc_hash.clone();

    // Prior mapping (carries ui_state + pins + overrides) or a fresh one.
    if let Some(old) = store::load(store_dir, &pair.doc_path) {
        session.mapping = old;
    }

    if let Some(summary_path) = &pair.summary_path {
        let (summary_text, _) = read_text(summary_path)?;
        import_summary(&mut session, summary_path, &summary_text);
    }

    session.mapping.doc_hash = session.doc_hash.clone();
    persist(&session, store_dir)?;
    Ok(session)
}

/// Recompute after the source file changed on disk. Returns the payload when
/// something changed; Ok(None) when the disk content matches what we have
/// (e.g. our own save echoed by the watcher).
pub fn recompute_doc(session: &mut Session, store_dir: &Path) -> Result<Option<DocumentPayload>, AppError> {
    let (content, hash) = read_text(&session.doc_path)?;
    if hash == session.doc_hash {
        return Ok(None);
    }
    let parsed = markdown::parse(&content);
    session.content = content;
    session.doc_hash = hash;
    session.blocks = parsed.blocks;
    rematch(&session.blocks, &mut session.mapping.items);
    session.mapping.doc_hash = session.doc_hash.clone();
    persist(session, store_dir)?;
    Ok(Some(session.payload()))
}

/// Recompute after the summary file changed on disk.
pub fn recompute_summary(session: &mut Session, store_dir: &Path) -> Result<Option<DocumentPayload>, AppError> {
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

/// Manual source override: bind the item to explicitly chosen blocks.
/// norm_hash / excerpt are recomputed from the CURRENT blocks (design §4.3).
pub fn apply_override(
    session: &mut Session,
    summary_id: &str,
    block_ids: &[String],
    store_dir: &Path,
) -> Result<(), AppError> {
    let mut sources = Vec::new();
    for bid in block_ids {
        if let Some(b) = session.blocks.iter().find(|b| &b.id == bid) {
            let anchor = if b.start_line == b.end_line {
                format!("L{}", b.start_line)
            } else {
                format!("L{}-L{}", b.start_line, b.end_line)
            };
            sources.push(crate::models::Source {
                block_id: b.id.clone(),
                norm_hash: b.norm_hash.clone(),
                excerpt: b.excerpt.clone(),
                anchor_lines: anchor,
                status: crate::models::SourceStatus::Matched,
                norm_text: b.norm_text.clone(),
            });
        }
    }
    let item = session
        .mapping
        .items
        .iter_mut()
        .find(|i| i.id == summary_id)
        .ok_or_else(|| AppError::NotFound(format!("summary item {}", summary_id)))?;
    if sources.is_empty() {
        return Err(AppError::NotFound("no valid block ids".to_string()));
    }
    item.sources = sources;
    item.manual_override = true;
    persist(session, store_dir)?;
    Ok(())
}

pub fn toggle_pin(session: &mut Session, summary_id: &str, pinned: bool, store_dir: &Path) -> Result<(), AppError> {
    let item = session
        .mapping
        .items
        .iter_mut()
        .find(|i| i.id == summary_id)
        .ok_or_else(|| AppError::NotFound(format!("summary item {}", summary_id)))?;
    item.pinned = pinned;
    persist(session, store_dir)?;
    Ok(())
}

/// Save editor content back to the source file with conflict detection.
/// Returns the new content hash.
pub fn write_document(
    session: &mut Session,
    content: &str,
    base_hash: &str,
    force: bool,
    store_dir: &Path,
) -> Result<String, AppError> {
    // Conflict check against the CURRENT disk content (not our cached hash):
    // if another process changed the file since the editor loaded it, refuse
    // unless forced.
    let disk_hash = if session.doc_path.exists() {
        store::content_hash(&fs::read(&session.doc_path)?)
    } else {
        String::new()
    };
    if !base_hash.is_empty() && !force && disk_hash != base_hash {
        return Err(AppError::Conflict { disk_hash });
    }

    // Atomic write.
    let dir = session
        .doc_path
        .parent()
        .map(|p| p.to_path_buf())
        .unwrap_or_else(|| PathBuf::from("."));
    fs::create_dir_all(&dir)?;
    let tmp = tempfile::Builder::new()
        .prefix(".lanread-save-")
        .tempfile_in(&dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), content.as_bytes())?;
    tmp.persist(&session.doc_path)
        .map_err(|e| AppError::Io(e.error))?;

    // Adopt the new content locally.
    session.content = content.to_string();
    session.doc_hash = store::content_hash(content.as_bytes());
    let parsed = markdown::parse(&session.content);
    session.blocks = parsed.blocks;
    rematch(&session.blocks, &mut session.mapping.items);
    session.mapping.doc_hash = session.doc_hash.clone();
    persist(session, store_dir)?;
    Ok(session.doc_hash.clone())
}

pub fn save_ui_state(session: &mut Session, ui: crate::models::UiState, store_dir: &Path) -> Result<(), AppError> {
    session.mapping.ui_state = ui;
    persist(session, store_dir)?;
    Ok(())
}

pub fn persist(session: &Session, store_dir: &Path) -> Result<(), AppError> {
    store::save(store_dir, &session.doc_path, &session.mapping)?;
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
        assert_eq!(session.doc_path, doc);
        assert_eq!(session.mapping.items.len(), 2);
        assert_eq!(session.mapping.items[0].priority, crate::models::Priority::MustRead);
        let s0 = &session.mapping.items[0].sources[0];
        assert_eq!(s0.block_id, "b_2"); // heading b_1, para b_2
        assert_eq!(s0.status, crate::models::SourceStatus::Matched);
        assert_eq!(session.mapping.items[1].sources[0].block_id, "b_3");
        // Persisted.
        let _ = &mut session;
        let reloaded = open_session(&doc, store.path()).expect("reopen");
        assert_eq!(reloaded.mapping.items.len(), 2);
    }

    #[test]
    fn doc_change_produces_shifted_drifted_stale() {
        let (_d, store, doc, sum) = setup("pair2");
        write(&doc, "段落甲内容。\n\n段落乙拥有完全不同的文本。\n\n段落丙有着第三种独立表述。\n");
        write(&sum, "## 主题\n\n- 甲要点 [¶](lanread://L1)\n- 乙要点 [¶](lanread://L3)\n- 丙要点 [¶](lanread://L5)\n");
        let mut session = open_session(&doc, store.path()).expect("open");

        // Insert a new paragraph before 乙; rewrite 丙 completely.
        write(&doc, "段落甲内容。\n\n新插入的段落。\n\n段落乙拥有完全不同的文本。\n\n完全重写后的另一段全新文字。\n");
        let payload = recompute_doc(&mut session, store.path()).expect("recompute").expect("changed");
        let items = &payload.mapping.items;
        // 甲: untouched at b_1 → id + hash still match.
        assert_eq!(items[0].sources[0].status, crate::models::SourceStatus::Matched);
        // 乙: its old id b_2 now wraps the inserted paragraph; hash missed,
        // similarity low → stale.
        assert_eq!(items[1].sources[0].status, crate::models::SourceStatus::Stale);
        // 丙: its old id b_3 now wraps 乙's moved text — dissimilar → stale.
        assert_eq!(items[2].sources[0].status, crate::models::SourceStatus::Stale);
        let _ = payload;
    }

    #[test]
    fn override_protects_and_recomputes_fingerprint() {
        let (_d, store, doc, sum) = setup("pair3");
        write(&doc, "第一段。\n\n第二段。\n");
        write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        apply_override(&mut session, "s1", &["b_2".to_string()], store.path()).expect("override");
        let item = &session.mapping.items[0];
        assert!(item.manual_override);
        assert_eq!(item.sources[0].block_id, "b_2");
        assert_eq!(item.sources[0].norm_hash, session.blocks[1].norm_hash);
        assert_eq!(item.sources[0].anchor_lines, "L3");
    }

    #[test]
    fn summary_reimport_inherits_pin_and_override() {
        let (_d, store, doc, sum) = setup("pair4");
        write(&doc, "第一段。\n\n第二段。\n");
        write(&sum, "## 主题\n\n- 要点一 [¶](lanread://L1)\n- 要点二 [¶](lanread://L3)\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        toggle_pin(&mut session, "s1", true, store.path()).expect("pin");
        apply_override(&mut session, "s2", &["b_2".to_string()], store.path()).expect("override");

        // Same text → same item keys → state carries over.
        write(&sum, "## 主题\n\n- 要点一 [¶](lanread://L1)\n- 要点二 [¶](lanread://L3)\n- 新增要点 [¶](lanread://L1)\n");
        recompute_summary(&mut session, store.path()).expect("reimport");
        assert_eq!(session.mapping.items.len(), 3);
        assert!(session.mapping.items[0].pinned);
        assert!(session.mapping.items[1].manual_override);
        assert_eq!(session.mapping.items[1].sources[0].block_id, "b_2");
        assert!(!session.mapping.items[2].manual_override);
    }

    #[test]
    fn save_conflict_detected_then_force_overwrites() {
        let (_d, store, doc, sum) = setup("pair5");
        write(&doc, "原始内容。\n");
        write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        let base = session.doc_hash.clone();

        // External edit behind our back.
        write(&doc, "被外部修改的内容。\n");
        let err = write_document(&mut session, "我的编辑。\n", &base, false, store.path());
        match err {
            Err(AppError::Conflict { .. }) => {}
            other => panic!("expected conflict, got {:?}", other.map(|_| ())),
        }
        // Force wins.
        let hash = write_document(&mut session, "我的编辑。\n", &base, true, store.path()).expect("force save");
        assert_eq!(fs::read_to_string(&doc).expect("read"), "我的编辑。\n");
        assert_eq!(hash, session.doc_hash);
        // Self-save echo is a no-op.
        assert!(recompute_doc(&mut session, store.path()).expect("echo").is_none());
    }

    #[test]
    fn ui_state_roundtrip() {
        let (_d, store, doc, sum) = setup("pair6");
        write(&doc, "内容。\n");
        write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");
        let mut session = open_session(&doc, store.path()).expect("open");
        let mut ui = crate::models::UiState::default();
        ui.split_ratio = 0.42;
        save_ui_state(&mut session, ui.clone(), store.path()).expect("save ui");
        let reopened = open_session(&doc, store.path()).expect("reopen");
        assert!((reopened.mapping.ui_state.split_ratio - 0.42).abs() < 1e-9);
        let _ = ui;
    }
}
