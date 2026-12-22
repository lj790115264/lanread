// TODO(diag): 验证真实 HSBC 摘要文件的解析与渲染（诊断后删除）
use std::path::Path;

#[test]
fn real_hsbc_summary_renders_without_frontmatter() {
    let sum = Path::new("C:/home/doc/git/feature_20261209_hsbc/HSBC回盘新格式.summary.md");
    if !sum.exists() {
        // 依赖本机真实文件，缺失时跳过。
        eprintln!("skip: real summary file not found");
        return;
    }
    let session = tauri_app_lib::session::open_session(
        sum,
        tempfile::tempdir().expect("store").path(),
    )
    .expect("open real summary");
    let payload = session.payload();
    let html = payload
        .summary_html
        .clone()
        .expect("summary html must exist");
    // front matter 键不得作为正文出现（锚点协议 "lanread://" 属合法内容）。
    let head: String = html.chars().take(400).collect();
    assert!(!html.contains("sources:"), "front matter leaked into render: {}", head);
    assert!(!html.contains("data-sourcepos"));
    let head: String = html.chars().take(600).collect();
    eprintln!("diag: html head = {}", head);
    eprintln!("diag: item-id count = {}", html.matches("data-item-id").count());
    assert!(html.contains("data-item-id=\"s1\""));
    println!(
        "diag: items={} docs={} html_len={}",
        payload.mapping.items.len(),
        payload.docs.len(),
        html.len()
    );
    for d in &payload.docs {
        println!("diag doc: key={} path={}", d.key, d.path);
    }
    assert!(payload.summary_html.is_some());
}
