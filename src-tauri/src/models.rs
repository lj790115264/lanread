//! Core data structures shared by the Rust core and the WebView (via IPC).

use serde::{Deserialize, Serialize};

pub const SCHEMA_VERSION: u32 = 1;

/// Block kinds registered for anchor matching (design §4.1).
pub const BLOCK_KINDS: [&str; 6] = [
    "paragraph",
    "heading",
    "code",
    "blockquote",
    "list_item",
    "table_row",
];

/// Manual note types attached to `> !` / `> ?` / `> *` blockquotes (design §4.5).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
pub enum NoteType {
    #[serde(rename = "doubt")]
    Doubt,
    #[serde(rename = "question")]
    Question,
    #[serde(rename = "insight")]
    Insight,
}

impl NoteType {
    pub fn as_str(&self) -> &'static str {
        match self {
            NoteType::Doubt => "doubt",
            NoteType::Question => "question",
            NoteType::Insight => "insight",
        }
    }
}

/// One anchorable block of the source document.
///
/// `norm_text` / `norm_hash` are internal (used by the matcher and stored in
/// the mapping JSON per-source); they are skipped when sending block lists to
/// the WebView to keep payloads lean.
#[derive(Debug, Clone, Serialize)]
pub struct BlockInfo {
    pub id: String,
    pub kind: &'static str,
    pub start_line: usize,
    pub end_line: usize,
    pub start_byte: usize,
    pub end_byte: usize,
    pub excerpt: String,
    #[serde(skip_serializing)]
    pub norm_text: String,
    #[serde(skip_serializing)]
    pub norm_hash: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Priority {
    #[serde(rename = "must_read")]
    MustRead,
    #[serde(rename = "suggested")]
    Suggested,
    #[serde(rename = "optional")]
    Optional,
}

impl Default for Priority {
    fn default() -> Self {
        Priority::Suggested
    }
}

impl Priority {
    pub fn rank(&self) -> u8 {
        match self {
            Priority::MustRead => 2,
            Priority::Suggested => 1,
            Priority::Optional => 0,
        }
    }
}

/// Match status of a source anchor after the 4-level fallback (design §4.2).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SourceStatus {
    Matched,
    Shifted,
    Drifted,
    Stale,
}

/// One anchor from a summary item, resolved (or not) to a source block.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Source {
    /// Source document key (front matter `sources:` key). Empty = the
    /// primary/only document (legacy single-source summaries).
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub doc: String,
    pub block_id: String,
    pub norm_hash: String,
    pub excerpt: String,
    /// Anchor as written in the summary, e.g. "L12-L18".
    pub anchor_lines: String,
    pub status: SourceStatus,
    /// Normalized text of the anchored block at anchor time; used by level-3
    /// similarity. Not in the original design schema; optional for compat.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub norm_text: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Item {
    pub id: String,
    /// Fingerprint of (topic + normalized summary text); identifies "the
    /// same summary point" across summary re-imports.
    pub item_key: String,
    pub topic_id: String,
    pub priority: Priority,
    pub summary: String,
    pub sources: Vec<Source>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Topic {
    pub id: String,
    pub title: String,
    pub priority: Priority,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UiState {
    pub split_ratio: f64,
    pub last_active_summary_id: Option<String>,
    pub summary_scroll_ratio: f64,
    pub doc_scroll_ratio: f64,
    /// "reading" | "editing"
    pub view_mode: String,
    /// Notes column toggle (persists the toolbar switch).
    #[serde(default = "default_true")]
    pub notes_visible: bool,
    /// Notes column width as a fraction of the remaining space (doc + notes).
    #[serde(default = "default_notes_ratio")]
    pub notes_ratio: f64,
}

fn default_true() -> bool {
    true
}

fn default_notes_ratio() -> f64 {
    0.24
}

impl Default for UiState {
    fn default() -> Self {
        UiState {
            split_ratio: 0.38,
            last_active_summary_id: None,
            summary_scroll_ratio: 0.0,
            doc_scroll_ratio: 0.0,
            view_mode: "reading".to_string(),
            notes_visible: true,
            notes_ratio: 0.24,
        }
    }
}

/// The persisted mapping document (design §3.2, adapted: no AI/model fields;
/// the summary is produced by an external skill and imported by the reader).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MappingDoc {
    pub schema_version: u32,
    /// Primary (first) source document path; legacy single-doc field.
    pub doc_path: String,
    /// All source document paths, primary first (multi-source summaries).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub doc_paths: Vec<String>,
    pub summary_path: String,
    pub doc_hash: String,
    pub generated_at: String,
    #[serde(default)]
    pub topics: Vec<Topic>,
    #[serde(default)]
    pub items: Vec<Item>,
    #[serde(default)]
    pub ui_state: UiState,
}

impl MappingDoc {
    pub fn empty(doc_path: &str, summary_path: &str, doc_hash: &str, generated_at: &str) -> Self {
        MappingDoc {
            schema_version: SCHEMA_VERSION,
            doc_path: doc_path.to_string(),
            doc_paths: Vec::new(),
            summary_path: summary_path.to_string(),
            doc_hash: doc_hash.to_string(),
            generated_at: generated_at.to_string(),
            topics: Vec::new(),
            items: Vec::new(),
            ui_state: UiState::default(),
        }
    }

    pub fn item_by_id(&self, id: &str) -> Option<&Item> {
        self.items.iter().find(|i| i.id == id)
    }
}

/// One source document of the session (single-doc sessions have exactly one).
#[derive(Debug, Clone, Serialize)]
pub struct DocPayload {
    /// Front matter `sources:` key, or the file stem for auto-paired docs.
    pub key: String,
    pub path: String,
    pub doc_hash: String,
    /// Raw source text (passed through to the built-in editor).
    pub content: String,
    pub html: String,
    pub blocks: Vec<BlockInfo>,
}

/// The free-form personal notes sidecar file (`<stem>.notes.md`, one whole
/// Markdown document). Content is shipped raw; the WebView owns it verbatim
/// and embeds `[¶](lanread://s/<item_key>)` anchors for item associations.
#[derive(Debug, Clone, Serialize)]
pub struct NotesInfo {
    pub path: String,
    pub content: String,
}

/// Full payload returned when a document is opened / reloaded / changed.
#[derive(Debug, Clone, Serialize)]
pub struct DocumentPayload {
    /// All source documents (one element for legacy single-doc summaries).
    pub docs: Vec<DocPayload>,
    /// Key of the document the right pane should show first.
    pub active_doc: String,
    pub summary_path: Option<String>,
    pub mapping: MappingDoc,
    pub summary_exists: bool,
    /// Summary rendered as a readable document; anchor-bearing blocks carry
    /// `data-item-id` (None when no summary is paired).
    pub summary_html: Option<String>,
    /// Personal notes sidecar (None when no summary is paired).
    pub notes: Option<NotesInfo>,
}

#[derive(Debug, Clone, Serialize)]
pub struct SaveResult {
    pub doc_hash: String,
}

/// IPC error shape: a stable machine-readable `code` plus message.
#[derive(Debug, Clone, Serialize)]
pub struct CmdError {
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disk_hash: Option<String>,
}

impl CmdError {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        CmdError {
            code: code.to_string(),
            message: message.into(),
            disk_hash: None,
        }
    }

    pub fn conflict(message: impl Into<String>, disk_hash: String) -> Self {
        CmdError {
            code: "conflict".to_string(),
            message: message.into(),
            disk_hash: Some(disk_hash),
        }
    }
}
