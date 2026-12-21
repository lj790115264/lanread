//! Validates the generated联调样本 (fixtures/sample-long.*) against the real
//! pipeline: parsing, anchor binding, sanitizing, at 3000+ lines.

use std::path::Path;
use std::sync::OnceLock;

use tauri_app_lib::models::SourceStatus;
use tauri_app_lib::session;

fn repo_root() -> &'static Path {
    static ROOT: OnceLock<std::path::PathBuf> = OnceLock::new();
    ROOT.get_or_init(|| {
        let mut dir = std::env::current_dir().expect("cwd");
        while !dir.join("fixtures").join("sample-long.md").exists() {
            if !dir.pop() {
                panic!("fixtures/sample-long.md not found upward from {:?}", std::env::current_dir());
            }
        }
        dir
    })
}

#[test]
fn fixture_pair_binds_all_anchors() {
    let root = repo_root();
    let summary = root.join("fixtures").join("sample-long.summary.md");
    let session = session::open_session(&summary, tempfile::tempdir().expect("store").path())
        .expect("open fixture pair");

    let payload = session.payload();
    let primary = &payload.docs[0];

    // Long doc parses into plenty of blocks.
    assert!(primary.blocks.len() > 300, "blocks: {}", primary.blocks.len());

    // All summary items exist with sources; every anchor lands matched.
    assert!(payload.mapping.items.len() >= 16, "items: {}", payload.mapping.items.len());
    for item in &payload.mapping.items {
        assert!(!item.sources.is_empty(), "item {} has no sources", item.id);
        for src in &item.sources {
            assert_eq!(src.status, SourceStatus::Matched, "item {} src {}", item.id, src.anchor_lines);
        }
    }

    // Sanitizing & injection hold at scale.
    assert!(primary.html.contains("data-block-id"));
    assert!(primary.html.contains("data-note-type=\"doubt\""));
    assert!(primary.html.contains("data-note-type=\"question\""));
    assert!(primary.html.contains("data-note-type=\"insight\""));
    assert!(!primary.html.contains("<script"));
    assert!(!primary.html.contains("data-sourcepos"));

    // Summary renders as a readable document: entries marked, links intact.
    let summary_html = payload.summary_html.expect("summary html");
    assert!(summary_html.contains("data-item-id=\"s1\""), "{}", &summary_html[..600]);
    assert_eq!(summary_html.matches("data-item-id").count(), payload.mapping.items.len());
    assert!(summary_html.contains("lanread://"));
    assert!(!summary_html.contains("<script"));
}
