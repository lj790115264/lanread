//! End-to-end pipeline tests (no Tauri runtime): open → highlight payload →
//! doc edit → status transitions → override → summary re-import.

use std::fs;

use tauri_app_lib::models::{Priority, SourceStatus};
use tauri_app_lib::session;

fn write(path: &std::path::Path, content: &str) {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent).expect("mkdir");
    }
    fs::write(path, content).expect("write");
}

#[test]
fn full_pipeline() {
    let docs = tempfile::tempdir().expect("docs");
    let store = tempfile::tempdir().expect("store");
    let doc = docs.path().join("离散数学.md");
    let sum = docs.path().join("离散数学.summary.md");

    write(
        &doc,
        "# 偏序集\n\n偏序集的定义依赖三条公理：自反、反对称、传递。\n\nHasse 图通过省略传递边简化偏序的可视化。\n\n```rust\nlet x = 1;\n```\n\n> ! 这个证明存疑\n\n正文收尾。\n",
    );
    write(
        &sum,
        "---\nlanread:\n  source: ./离散数学.md\n---\n## 核心结论\n\n- [必读] 三条公理构成偏序 [¶](lanread://L3)\n- [建议] Hasse 图的取舍规则 [¶](lanread://L5)\n\n## 存疑\n\n- 证明的中间步骤需要复查 [¶](lanread://L9)\n",
    );

    // 1. Open from the summary side; pairing resolves via front matter.
    let mut session = session::open_session(&sum, store.path()).expect("open");
    assert_eq!(session.doc_path, doc);
    assert_eq!(session.mapping.items.len(), 3);
    assert_eq!(session.mapping.items[0].priority, Priority::MustRead);

    let payload = session.payload();
    // HTML carries block ids; note line excluded from registration.
    assert!(payload.html.contains("data-block-id=\"b_1\""), "{}", payload.html);
    assert!(payload.html.contains("data-note-type=\"doubt\""), "{}", payload.html);
    assert_eq!(payload.blocks.len(), 5, "heading + 2 paras + code + tail, note excluded");
    assert!(payload.blocks.iter().all(|b| b.norm_text != "这个证明存疑"));
    // All anchors bound & matched.
    assert!(payload
        .mapping
        .items
        .iter()
        .flat_map(|i| &i.sources)
        .all(|s| s.status == SourceStatus::Matched));

    // 2. Pin + override survive a doc edit; statuses degrade correctly.
    session::toggle_pin(&mut session, "s1", true, store.path()).expect("pin");
    session::apply_override(&mut session, "s2", &["b_4".to_string()], store.path()).expect("override");

    write(
        &doc,
        "# 偏序集\n\n新开头段落。\n\n偏序集的定义依赖三条公理：自反、反对称、传递。\n\nHasse 图通过省略传递边简化偏序的可视化。\n\n```rust\nlet x = 1;\n```\n\n> ! 这个证明存疑\n\n正文收尾。\n",
    );
    let p2 = session::recompute_doc(&mut session, store.path())
        .expect("recompute")
        .expect("changed");
    let items = &p2.mapping.items;
    // s1 anchored the first paragraph; its id b_2 now holds the new opener,
    // dissimilar → stale. Overridden s2 (b_4 = code block) unchanged → its
    // stored sources are protected but still re-matched: b_4 now holds the
    // tail paragraph → drifted (some overlap) or stale; never AI-replaced.
    assert_eq!(items[0].sources[0].status, SourceStatus::Stale);
    assert!(items[0].pinned, "pin survives doc churn");
    assert!(items[1].manual_override, "override flag survives");
    let override_status = items[1].sources[0].status;
    assert!(
        override_status == SourceStatus::Drifted || override_status == SourceStatus::Stale,
        "unexpected {:?}",
        override_status
    );

    // 3. Summary re-import with identical entry text for s1/s2 (only s3's
    // wording changes): item_key inheritance restores pin + override while
    // the fresh anchors rebind to the shifted positions.
    write(
        &sum,
        "---\nlanread:\n  source: ./离散数学.md\n---\n## 核心结论\n\n- [必读] 三条公理构成偏序 [¶](lanread://L5)\n- [建议] Hasse 图的取舍规则 [¶](lanread://L7)\n\n## 存疑\n\n- 证明的中间步骤需要逐条复查 [¶](lanread://L15)\n",
    );
    let p3 = session::recompute_summary(&mut session, store.path())
        .expect("reimport")
        .expect("changed");
    assert_eq!(p3.mapping.items.len(), 3);
    assert!(p3.mapping.items[0].pinned);
    // Fresh s1 anchor re-resolved to the shifted position (L4 → b_3).
    assert_eq!(p3.mapping.items[0].sources[0].block_id, "b_3");
    assert_eq!(p3.mapping.items[0].sources[0].status, SourceStatus::Matched);
    // manual_override keeps the user-chosen sources.
    assert!(p3.mapping.items[1].manual_override);
    assert_eq!(p3.mapping.items[1].sources[0].block_id, "b_4");

    // 4. Mappings persist across reopen.
    let reopened = session::open_session(&doc, store.path()).expect("reopen");
    assert_eq!(reopened.mapping.items.len(), 3);
    assert!(reopened.mapping.items[0].pinned);
    assert!((reopened.mapping.ui_state.split_ratio - 0.38).abs() < 1e-9);
}

#[test]
fn summary_without_source_hint_falls_back_to_sibling() {
    let docs = tempfile::tempdir().expect("docs");
    let store = tempfile::tempdir().expect("store");
    let doc = docs.path().join("notes.md");
    let sum = docs.path().join("notes.summary.md");
    write(&doc, "第一段。\n\n第二段。\n");
    write(&sum, "## 主题\n\n- 要点 [¶](lanread://L1)\n");

    let session = session::open_session(&sum, store.path()).expect("open");
    assert_eq!(session.doc_path, doc);
    assert_eq!(session.mapping.items.len(), 1);
}

#[test]
fn opening_plain_doc_without_summary_yields_empty_mapping() {
    let docs = tempfile::tempdir().expect("docs");
    let store = tempfile::tempdir().expect("store");
    let doc = docs.path().join("solo.md");
    write(&doc, "# 独立文档\n\n没有摘要也能读。\n");

    let session = session::open_session(&doc, store.path()).expect("open");
    assert!(session.mapping.items.is_empty());
    let payload = session.payload();
    assert!(payload.html.contains("data-block-id"));
    assert!(!payload.summary_exists);
}
