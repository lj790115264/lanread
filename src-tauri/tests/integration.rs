//! End-to-end pipeline tests (no Tauri runtime): open → highlight payload →
//! doc edit → status transitions → override → summary re-import, plus the
//! multi-source aggregate flow.

use std::fs;
use std::path::Path;

use tauri_app_lib::models::{Priority, SourceStatus};
use tauri_app_lib::session;

fn write(path: &Path, content: &str) {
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
    assert_eq!(session.docs.len(), 1);
    assert_eq!(session.docs[0].path, doc);
    assert_eq!(session.mapping.items.len(), 3);
    assert_eq!(session.mapping.items[0].priority, Priority::MustRead);

    let payload = session.payload();
    let primary = &payload.docs[0];
    // HTML carries block ids; note line excluded from registration.
    assert!(primary.html.contains("data-block-id=\"b_1\""), "{}", primary.html);
    assert!(primary.html.contains("data-note-type=\"doubt\""), "{}", primary.html);
    assert_eq!(primary.blocks.len(), 5, "heading + 2 paras + code + tail, note excluded");
    assert!(primary.blocks.iter().all(|b| b.norm_text != "这个证明存疑"));
    // All anchors bound & matched.
    assert!(payload
        .mapping
        .items
        .iter()
        .flat_map(|i| &i.sources)
        .all(|s| s.status == SourceStatus::Matched));

    // 2. Pin + override survive a doc edit; statuses degrade correctly.
    session::toggle_pin(&mut session, "s1", true, store.path()).expect("pin");
    let doc_key = session.docs[0].key.clone();
    session::apply_override(
        &mut session,
        "s2",
        &doc_key,
        &["b_4".to_string()],
        store.path(),
    )
    .expect("override");

    write(
        &doc,
        "# 偏序集\n\n新开头段落。\n\n偏序集的定义依赖三条公理：自反、反对称、传递。\n\nHasse 图通过省略传递边简化偏序的可视化。\n\n```rust\nlet x = 1;\n```\n\n> ! 这个证明存疑\n\n正文收尾。\n",
    );
    let p2 = session::recompute_doc(&mut session, &doc, store.path())
        .expect("recompute")
        .expect("changed");
    let items = &p2.mapping.items;
    // s1 anchored the first paragraph; its id b_2 now holds the new opener,
    // dissimilar → stale.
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
    // Fresh s1 anchor re-resolved to the shifted position (L5 → b_3).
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
fn aggregate_summary_spans_multiple_docs() {
    let docs = tempfile::tempdir().expect("docs");
    let store = tempfile::tempdir().expect("store");
    let dir = docs.path();
    let a = dir.join("R26-alpha.md");
    let b = dir.join("R30-beta.md");
    let sum = dir.join("汇总.summary.md");

    write(&a, "甲文档标题\n\n甲第一段内容。\n\n甲第二段内容。\n");
    write(&b, "乙文档标题\n\n乙第一段内容。\n\n乙第二段内容。\n");
    write(
        &sum,
        "---\nlanread:\n  sources:\n    r26: ./R26-alpha.md\n    r30: ./R30-beta.md\n---\n## 总览\n\n- [必读] 跨文档要点，甲乙各有落点 [¶](lanread://r26/L3) [¶](lanread://r30/L5)\n- 甲单独要点 [¶](lanread://r26/L1)\n",
    );

    let mut session = session::open_session(&sum, store.path()).expect("open");
    assert_eq!(session.docs.len(), 2);
    assert_eq!(session.docs[0].key, "r26");
    assert_eq!(session.docs[1].key, "r30");

    let payload = session.payload();
    assert_eq!(payload.docs.len(), 2);
    assert_eq!(payload.active_doc, "r26");
    assert!(payload.docs[0].html.contains("data-block-id"));
    assert!(payload.docs[1].html.contains("data-block-id"));

    // Each anchor bound inside its OWN document (block ids repeat across
    // docs — b_2 exists in both — and must not cross).
    let items = &payload.mapping.items;
    assert_eq!(items[0].sources.len(), 2);
    assert_eq!(
        (items[0].sources[0].doc.as_str(), items[0].sources[0].block_id.as_str()),
        ("r26", "b_2")
    );
    assert_eq!(
        (items[0].sources[1].doc.as_str(), items[0].sources[1].block_id.as_str()),
        ("r30", "b_3")
    );
    assert_eq!(
        (items[1].sources[0].doc.as_str(), items[1].sources[0].block_id.as_str()),
        ("r26", "b_1")
    );
    assert!(items
        .iter()
        .flat_map(|i| &i.sources)
        .all(|s| s.status == SourceStatus::Matched));

    // Edit only r30: rewrite the anchored paragraph (L5, dissimilar) —
    // its anchor degrades to stale while r26's stays matched.
    write(&b, "乙文档标题\n\n乙第一段内容。\n\n乙第二段被完全重写。\n");
    let p2 = session::recompute_doc(&mut session, &b, store.path())
        .expect("recompute")
        .expect("changed");
    let items = &p2.mapping.items;
    assert_eq!(items[0].sources[0].status, SourceStatus::Matched, "r26 anchor untouched");
    assert_eq!(
        (items[0].sources[1].doc.as_str(), items[0].sources[1].status),
        ("r30", SourceStatus::Stale)
    );

    // Override in doc r30 keeps the doc key on the source.
    session::apply_override(
        &mut session,
        "s1",
        "r30",
        &["b_2".to_string()],
        store.path(),
    )
    .expect("override");
    let sources = &session.mapping.items[0].sources;
    assert!(sources.iter().any(|s| s.doc == "r30" && s.block_id == "b_2"));

    // Mapping persists keyed by the summary; reopen keeps everything.
    let reopened = session::open_session(&sum, store.path()).expect("reopen");
    assert_eq!(reopened.mapping.items.len(), 2);
    assert_eq!(reopened.mapping.doc_paths.len(), 2);
    assert!(reopened.mapping.items[0].manual_override);
}
