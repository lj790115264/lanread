//! Mapping JSON persistence: path-hashed storage location + atomic writes
//! (design §3.1). Mappings live under `<app_data>/mappings/` and never touch
//! the document's own directory.

use std::fs;
use std::path::{Path, PathBuf};

use sha2::{Digest, Sha256};

use crate::models::MappingDoc;

#[derive(Debug, thiserror::Error)]
pub enum StoreError {
    #[error("io error: {0}")]
    Io(#[from] std::io::Error),
    #[error("json error: {0}")]
    Json(#[from] serde_json::Error),
}

/// Canonicalized, case-folded path string (Windows paths are
/// case-insensitive; folding avoids duplicate mapping files).
fn canonical_key(path: &Path) -> String {
    let canon = dunce::canonicalize(path).unwrap_or_else(|_| path.to_path_buf());
    let s = canon.to_string_lossy().to_string();
    if cfg!(windows) {
        s.to_lowercase()
    } else {
        s
    }
}

/// sha256 hex of the normalized absolute path → mapping file stem.
pub fn path_key(path: &Path) -> String {
    let mut hasher = Sha256::new();
    hasher.update(canonical_key(path).as_bytes());
    hex::encode(hasher.finalize())
}

pub fn mapping_file(dir: &Path, doc_path: &Path) -> PathBuf {
    dir.join(format!("{}.json", path_key(doc_path)))
}

/// sha256 hex of file content (used for doc_hash / conflict detection).
pub fn content_hash(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    format!("sha256:{}", hex::encode(hasher.finalize()))
}

pub fn load(dir: &Path, doc_path: &Path) -> Option<MappingDoc> {
    let file = mapping_file(dir, doc_path);
    let text = fs::read_to_string(file).ok()?;
    serde_json::from_str(&text).ok()
}

/// Load the mapping for a (summary, docs) pair: prefer the summary-keyed
/// file (multi-source + new single-source saves), fall back to any
/// doc-keyed legacy file so old mappings keep working.
pub fn load_multi(
    dir: &Path,
    summary_path: Option<&Path>,
    doc_paths: &[PathBuf],
) -> Option<MappingDoc> {
    if let Some(s) = summary_path {
        if let Some(m) = load(dir, s) {
            return Some(m);
        }
    }
    for p in doc_paths {
        if let Some(m) = load(dir, p) {
            return Some(m);
        }
    }
    None
}

/// Atomic write: temp file in the same directory, then rename over the
/// target (tempfile::persist handles Windows replace semantics).
pub fn save(dir: &Path, doc_path: &Path, mapping: &MappingDoc) -> Result<(), StoreError> {
    fs::create_dir_all(dir)?;
    let file = mapping_file(dir, doc_path);
    let json = serde_json::to_string_pretty(mapping)?;
    let tmp = tempfile::Builder::new()
        .prefix(".lanread-")
        .suffix(".tmp")
        .tempfile_in(dir)?;
    std::io::Write::write_all(&mut tmp.as_file(), json.as_bytes())?;
    tmp.persist(&file).map_err(|e| StoreError::Io(e.error))?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{Item, MappingDoc, Priority, Source, SourceStatus, UiState};

    fn sample(doc_path: &str) -> MappingDoc {
        MappingDoc {
            schema_version: 1,
            doc_paths: vec![],
            doc_path: doc_path.into(),
            summary_path: "x.summary.md".into(),
            doc_hash: "sha256:abc".into(),
            generated_at: "2026-12-21T00:00:00Z".into(),
            topics: vec![],
            items: vec![Item {
                id: "s1".into(),
                item_key: "key1".into(),
                topic_id: "t1".into(),
                priority: Priority::Suggested,
                summary: "要点".into(),
                sources: vec![Source {
                    doc: String::new(),
                    block_id: "b_1".into(),
                    norm_hash: "fnv1a64:00".into(),
                    excerpt: "原文".into(),
                    anchor_lines: "L1".into(),
                    status: SourceStatus::Matched,
                    norm_text: "原文".into(),
                }],
            }],
            ui_state: UiState::default(),
        }
    }

    #[test]
    fn save_and_load_roundtrip() {
        let dir = tempfile::tempdir().expect("tmp");
        let doc = std::path::Path::new("/tmp/notes/discrete.md");
        let mapping = sample("/tmp/notes/discrete.md");
        save(dir.path(), doc, &mapping).expect("save");
        let loaded = load(dir.path(), doc).expect("loaded");
        assert_eq!(loaded.items.len(), 1);
        assert_eq!(loaded.items[0].item_key, "key1");
    }

    #[test]
    fn path_key_is_stable_and_case_insensitive_on_windows() {
        let dir = tempfile::tempdir().expect("tmp");
        let a = std::path::Path::new("/tmp/notes/Doc.md");
        let b = std::path::Path::new("/tmp/notes/doc.md");
        let key_a = mapping_file(dir.path(), a);
        let key_b = mapping_file(dir.path(), b);
        if cfg!(windows) {
            assert_eq!(key_a, key_b);
        } else {
            assert_ne!(key_a, key_b);
        }
        // Stable across calls.
        assert_eq!(path_key(a), path_key(a));
    }

    #[test]
    fn atomic_save_overwrites_existing() {
        let dir = tempfile::tempdir().expect("tmp");
        let doc = std::path::Path::new("/tmp/notes/x.md");
        let mapping = sample("/tmp/notes/x.md");
        save(dir.path(), doc, &mapping).expect("save1");
        save(dir.path(), doc, &mapping).expect("save2");
        let loaded = load(dir.path(), doc).expect("loaded");
        assert_eq!(loaded.items.len(), 1);
        // No temp leftovers.
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .expect("readdir")
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().starts_with(".lanread-"))
            .collect();
        assert!(leftovers.is_empty());
    }
}
