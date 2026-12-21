"""Generate fixtures/sample-long.md + fixtures/sample-long.summary.md.

The summary's anchors are computed from the generated document's actual line
numbers, so the pair is always in sync. Re-run after editing the generator:

    python fixtures/gen_fixture.py
"""

import io
import os

HERE = os.path.dirname(os.path.abspath(__file__))

lines = []
anchors = {}  # name -> (start, end)


def add(text=""):
    lines.append(text)
    return len(lines)


def block_range(start):
    return (start, len(lines))


# ---------- Title & intro ----------
s = add("# Lanread 联调样本：离散数学中的偏序结构")
add()
s = add(
    "本文档用于验证 Lanread 阅读器在长文档下的解析、锚点与高亮行为。"
    "文档包含中文段落、代码块、表格、紧凑与松散列表、三类手动注释块、普通引用以及内嵌原始 HTML。"
)
anchors["intro"] = block_range(s)
add()

# ---------- Chapter 1: 定义 ----------
add("## 一、偏序集的定义")
add()
s = add(
    "偏序集（partially ordered set，poset）是定义在集合上的二元关系，"
    "需同时满足自反、反对称、传递三条公理。形式化地说，若 R 是集合 S 上的偏序关系，"
    "则对任意 a, b, c ∈ S："
)
anchors["def_intro"] = block_range(s)
add()
s = add("三条公理分别如下表所示。")
add()
s = add("| 公理 | 表述 | 直观含义 |")
add("|------|------|----------|")
add("| 自反性 | a ≼ a | 每个元素与自身可比 |")
add("| 反对称性 | a ≼ b 且 b ≼ a ⟹ a = b | 不存在双向的严格序 |")
add("| 传递性 | a ≼ b 且 b ≼ c ⟹ a ≼ c | 序可以沿链传播 |")
anchors["axiom_table"] = block_range(s)
add()
s = add(
    "注意：满足自反性的关系必然在集合的对角线上成立；反对称性排除了“互逆对”的存在；"
    "传递性保证了序结构的传递闭包与关系本身一致。"
)
anchors["axiom_note_para"] = block_range(s)
add()
add("> ! 教材第 3 章把反对称性写成 ¬(a ≺ b ∧ b ≺ a)，这个写法与 a ≼ b ∧ b ≼ a ⟹ a = b 在非严格序下等价，但容易和严格序混淆。")
add()
add("> ? 为什么哈斯图省略传递边之后仍然能唯一确定原偏序？")
add()
add("> * 记忆技巧：偏序 = “部分”可比 + “有序”可传递，对比全序只差一个“完全性”。")
add()
s = add("> 普通引用：偏序的概念最早由 Hausdorff 于 1914 年系统化。")
anchors["plain_quote"] = block_range(s)
add()

# ---------- Chapter 2: Hasse 图 ----------
add("## 二、Hasse 图")
add()
s = add(
    "Hasse 图（哈斯图）是偏序集的简化可视化：省略自反边与传递边，仅保留覆盖关系"
    "（cover relation）。若 a ≺ b 且不存在 c 使 a ≺ c ≺ b，则称 b 覆盖 a。"
)
anchors["hasse_intro"] = block_range(s)
add()
s = add("绘制 Hasse 图的算法步骤：")
add()
add("- 计算所有覆盖对（a 覆盖 b 当且仅当 a ≺ b 且区间 [a, b] 内没有其他元素）；")
add("- 将每个元素画成顶点，覆盖对画成边，被覆盖者置于下方；")
add("- 按层的秩（rank）对齐顶点，使同层元素水平对齐。")
anchors["hasse_steps"] = block_range(s)
add()
s = add("下面用 Python 生成一个 2×2 布尔格的覆盖关系：")
add()
add("```python")
add("from itertools import combinations")
add("")
add("def covers(S):")
add('    """计算子集格的覆盖关系。"""')
add("    result = []")
add("    elems = list(S)")
add("    for a, b in combinations(elems, 2):")
add("        if a < b and not any(a < c < b for c in elems):")
add("            result.append((a, b))")
add("    return result")
add("")
add("print(covers({1, 2, 3}))")
add("```")
anchors["bool_code"] = block_range(s)
add()
s = add("上述代码的核心是 any(a < c < b for c in elems)：只要存在中间元素，(a, b) 就不是覆盖对。")
anchors["code_explain"] = block_range(s)
add()
s = add("布尔格 B(2) 的 Hasse 图结构：")
add()
add("| 层 | 元素 | 秩 |")
add("|----|------|-----|")
add("| 顶层 | {1,2,3} | 3 |")
add("| 中层 | {1,2}, {1,3}, {2,3} | 2 |")
add("| 底层 | ∅ | 0 |")
anchors["bool_table"] = block_range(s)
add()
add("> * Hasse 图的层数等于最长链的长度，这一点在格论里叫“高度”。")
add()

# ---------- Chapter 3: 极大元与最大元 ----------
add("## 三、极大元与最大元")
add()
s = add(
    "极大元（maximal element）与最大元（greatest element）是初学者最容易混淆的两个概念。"
    "极大元是“没有谁在它上面”的元素，可以有多个；最大元是“在所有人上面”的元素，若有则唯一。"
)
anchors["maximal_vs_greatest"] = block_range(s)
add()
s = add("形式化定义：")
add()
add("- m 是极大元 ⟺ 不存在 x ≠ m 使 m ≺ x；")
add("- g 是最大元 ⟺ 对任意 x，有 x ≼ g。")
anchors["max_defs"] = block_range(s)
add()
s = add("在一个松散列表里补充几个例子（这一节的子项会被独立解析为块）：")
add()
add("- 例子一：整除关系下，{2, 3, 4} 的极大元是 3 和 4（互不可比），没有最大元。")
add()
add("  2 与 3 不可比，2 与 4 可比，3 与 4 不可比——极大元不止一个时，最大元不存在。")
add()
add("- 例子二：{1, 2, 6} 在整除关系下，6 既是极大元也是最大元（链结构）。")
add()
add("  链（chain）上极大元与最大元重合。")
anchors["max_examples"] = block_range(s)
add()
add("> ? 非有限的偏序集（如 (ℕ, ≤)）的极大元可能不存在，教材的证明是否默认了有限性？")
add()

# ---------- Chapter 4: 链与反链 ----------
add("## 四、链与反链、Dilworth 定理")
add()
s = add(
    "链（chain）是两两可比的子集；反链（antichain）是两两不可比的子集。"
    "Dilworth 定理断言：有限偏序集中，最大反链的元素个数等于把全集划分为链所需的最少链数。"
)
anchors["dilworth"] = block_range(s)
add()
s = add(
    "对偶地，Mirsky 定理给出：最长链的长度等于把全集划分为反链所需的最少反链数。"
    "两者一个按“宽度”分解，一个按“高度”分解。"
)
anchors["mirsky"] = block_range(s)
add()
s = add("应用示意（任务调度分层）：")
add()
add("```rust")
add("fn levels(deps: &[(usize, usize)], n: usize) -> Vec<Vec<usize>> {")
add("    let mut level = vec![0usize; n];")
add("    for &(a, b) in deps {")
add("        level[b] = level[b].max(level[a] + 1);")
add("    }")
add("    let depth = level.iter().copied().max().unwrap_or(0);")
add("    let mut layers = vec![Vec::new(); depth + 1];")
add("    for (i, l) in level.iter().enumerate() {")
add("        layers[*l].push(i);")
add("    }")
add("    layers")
add("}")
add("```")
anchors["sched_code"] = block_range(s)
add()

# ---------- Chapter 5: 原始 HTML ----------
add("## 五、内嵌 HTML 的处理")
add()
s = add(
    "这一节验证净化：危险脚本会被移除，安全的换行与折叠块保留。以下是安全 HTML。"
)
anchors["html_intro"] = block_range(s)
add()
s = add(
    "<details><summary>点开看一段被净化的脚本</summary>"
    "<script>alert('xss')</script><b>这段加粗文字保留</b></details>"
)
anchors["html_block"] = block_range(s)
add()

# ---------- Chapters 6+: filler ----------
topics = [
    ("格与分配律", "格（lattice）是任意两个元素都有最小上界与最大下界的偏序集。分配格满足吸收律之外的分配等价式。"),
    ("全序与良序", "全序要求任意两元素可比；良序额外要求每个非空子集有最小元。自然数在通常的 ≤ 下是良序集，这是归纳法的基础。"),
    ("Zorn 引理", "Zorn 引理：若偏序集的每条链都有上界，则存在极大元。它与选择公理等价，是证明向量空间基存在性的标准工具。"),
    ("拓扑中的偏序", "Alexandrov 拓扑由上集（upper set）充当开集，把序结构与拓扑结构联结起来。"),
    ("序嵌入与不动点", "序嵌入要求保序映射；Tarski 不动点定理断言完备格上的保序映射存在最小与最大不动点。"),
    ("计数与枚举", "有限偏序集的线性扩张（linear extension）计数是 #P 完全问题，精确计数依赖动态规划或转移矩阵。"),
    ("计算复杂度", "比较偏序集两个元素的序关系只需要一次查询，但重建整个序结构需要 Ω(n log n) 次比较。"),
    ("数据库中的应用", "SQL 的 ORDER BY 产生全序投影；部分序索引（partial order index）在版本控制与事件溯源场景更贴合。"),
    ("版本演化的偏序", "Git 的提交历史是典型的偏序：分支并不可比，合并提交形成上界；rebase 是在偏序上重排线性扩张。"),
    ("因果与向量时钟", "向量时钟用逐分量 ≤ 定义因果序，Lamport 时间戳是其全序化近似。两者是分布式系统中偏序应用的经典案例。"),
    ("任务依赖与拓扑排序", "拓扑排序输出偏序的一个线性扩张；存在环则无解，这等价于检测偏序约束的传递闭包中出现了环。"),
    ("文档结构本身", "本文的章节结构也构成一个森林序：标题层级给出包含关系，段落的先后给出线性扩张。"),
]
chapter_no = 6
for title, body in topics:
    add(f"## {chapter_no}、{title}")
    add()
    s = add(body + " 这一节的内容与主线索相互独立，用于验证锚点在章节切换后的稳定性。")
    anchors[f"topic_{chapter_no}"] = block_range(s)
    add()
    s = add(
        "补充说明：本节的关键词在原文中反复出现，用于检验指纹归一化对重复措辞的区分能力"
        "——归一化哈希以整块文本为单位，措辞相同但内容不同的块哈希不同。"
    )
    add()
    add("```text")
    add(f"chapter {chapter_no} pseudo-outline")
    add("step 1: recall definitions")
    add("step 2: apply to examples")
    add("step 3: check boundary cases")
    add("```")
    add()
    chapter_no += 1

# ---------- Pad to 3000+ lines ----------
pad_no = 1
while len(lines) < 3000:
    add(f"### 附录段落 {pad_no}")
    add()
    s = add(
        f"附录段落 {pad_no}：偏序结构在离散数学中无处不在——从集合包含到整除关系，"
        f"从子集格到任务依赖。这段填充文本让文档超过三千行，以验证长文档的首屏挂载与滚动性能。"
        f"第 {pad_no} 段强调第 {pad_no % 7 + 1} 种应用场景。"
    )
    if pad_no <= 3:
        anchors[f"pad_{pad_no}"] = block_range(s)
    add()
    pad_no += 1


def label(a, b):
    return f"L{a}" if a == b else f"L{a}-L{b}"


def ref(name):
    a, b = anchors[name]
    return f"[¶](lanread://{label(a, b)})"


# ---------- Summary ----------
summary = []
summary.append("---")
summary.append("lanread:")
summary.append("  source: ./sample-long.md")
summary.append("---")
summary.append("")
summary.append("## 核心定义")
summary.append("")
summary.append(f"- [必读] 偏序集 = 自反 + 反对称 + 传递三条公理的二元关系。 {ref('def_intro')}")
summary.append(f"- [必读] 三公理对照表：自反、反对称、传递的形式化表述与直观含义。 {ref('axiom_table')}")
summary.append(f"- [建议] 反对称性排除双向严格序，传递性保证传递闭包一致。 {ref('axiom_note_para')}")
summary.append(f"- [可选] 概念史：偏序由 Hausdorff 于 1914 年系统化。 {ref('plain_quote')}")
summary.append("")
summary.append("## Hasse 图与布尔格")
summary.append("")
summary.append(f"- [必读] Hasse 图只保留覆盖关系，省略自反边与传递边。 {ref('hasse_intro')}")
summary.append(f"- [建议] 绘制三步法：覆盖对 → 边 → 按秩分层。 {ref('hasse_steps')}")
summary.append(f"- [必读] 用 any(a < c < b) 判定覆盖对的 Python 实现。 {ref('bool_code')} {ref('code_explain')}")
summary.append(f"- [可选] 布尔格 B(2) 的分层结构表。 {ref('bool_table')}")
summary.append("")
summary.append("## 易错点")
summary.append("")
summary.append(f"- [必读] 极大元可有多个，最大元若有则唯一——链上两者重合。 {ref('maximal_vs_greatest')}")
summary.append(f"- [建议] 极大元/最大元的形式化定义两条。 {ref('max_defs')}")
summary.append(f"- [建议] 整除关系下 {{2,3,4}} 无最大元；链 {{1,2,6}} 上两者重合。 {ref('max_examples')}")
summary.append("")
summary.append("## 链与分解定理")
summary.append("")
summary.append(f"- [必读] Dilworth：最大反链大小 = 最少链划分。 {ref('dilworth')}")
summary.append(f"- [建议] Mirsky 对偶：最长链 = 最少反链划分。 {ref('mirsky')}")
summary.append(f"- [建议] 任务分层调度的 Rust 实现。 {ref('sched_code')}")
summary.append("")
summary.append("## 内嵌 HTML")
summary.append("")
summary.append(f"- [建议] 净化策略：script 移除、details/加粗保留。 {ref('html_intro')}（details 块本身不注册块 ID，锚点只给到前一段）")
summary.append("")
summary.append("## 延伸主题")
summary.append("")
for no, (title, _) in enumerate(topics, start=6):
    summary.append(f"- [可选] {title}：见 {ref(f'topic_{no}')}")
summary.append("")

with io.open(os.path.join(HERE, "sample-long.md"), "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(lines) + "\n")
with io.open(os.path.join(HERE, "sample-long.summary.md"), "w", encoding="utf-8", newline="\n") as f:
    f.write("\n".join(summary) + "\n")

print(f"doc lines: {len(lines)}")
print(f"anchors recorded: {len(anchors)}")
for name in ("def_intro", "axiom_table", "bool_code", "max_examples", "sched_code", "html_block", "topic_6", "pad_1"):
    print(" ", name, anchors.get(name))
