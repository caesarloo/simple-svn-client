/**
 * `diff` 混排编码的分流解码（v0.2.1）。
 *
 * 实测形态（2026-12-01，TortoiseSVN svn.exe）：`Index:` / `---` / `+++` 这些程序自己
 * 生成的路径行按本机代码页（GBK）打印，`@@` 之后的文件内容行是文件原字节（UTF-8）。
 * 整份判一次编码时，小 diff 会落到 GBK 分支、把内容全解坏——本文件锁定修复后的行为。
 */
import iconv from "iconv-lite";
import { decodeSvnDiffOutput, decodeSvnOutput, parseDiffOutput } from "../src/index";

const REL_PATH = "研发台账/2026-10-22_测试案例评审需发送评审邮件.md";
const gbk = (text: string): Buffer => iconv.encode(text, "gbk");

interface BuildOptions {
  /** 路径行编码（原生 Windows svn = gbk；Cygwin svn = utf8） */
  pathEncoding: "gbk" | "utf8";
  /** hunk 内容行编码（仓库文件编码；本库场景 = utf8） */
  contentEncoding: "utf8" | "gbk";
  /** 追加在首个 hunk 之后的行（用于构造多 hunk / 边界） */
  extraLines?: string[];
  /** 行尾；默认 "\n" */
  eol?: "\n" | "\r\n";
}

function buildDiff(options: BuildOptions): Buffer {
  const eol = options.eol ?? "\n";
  const path = options.pathEncoding === "gbk" ? gbk(REL_PATH) : Buffer.from(REL_PATH, "utf8");
  const header = Buffer.concat([
    Buffer.from("Index: ", "ascii"),
    path,
    Buffer.from(eol, "ascii"),
    Buffer.from("===================================================================" + eol, "ascii"),
    Buffer.from("--- ", "ascii"),
    path,
    Buffer.from("\t(revision 123)" + eol, "ascii"),
    Buffer.from("+++ ", "ascii"),
    path,
    Buffer.from("\t(working copy)" + eol, "ascii"),
  ]);
  const bodyText = [
    "@@ -1,4 +1,4 @@",
    " ---",
    "-任务详情: 测试案例评审需发送评审邮件",
    "+任务详情: 测试案例评审需发送评审邮件（已补）",
    " 提出人:",
    "   - 李洪明",
    ...(options.extraLines ?? []),
  ].join(eol) + eol;
  const body =
    options.contentEncoding === "utf8" ? Buffer.from(bodyText, "utf8") : iconv.encode(bodyText, "gbk");
  return Buffer.concat([header, body]);
}

describe("decodeSvnDiffOutput（v0.2.1 混排 diff 分流解码）", () => {
  test("原生 Windows svn 的混排输出：内容行正确，不再被 header 的 GBK 带偏", () => {
    const mixed = buildDiff({ pathEncoding: "gbk", contentEncoding: "utf8" });
    const text = decodeSvnDiffOutput(mixed);

    expect(text).toContain("-任务详情: 测试案例评审需发送评审邮件");
    expect(text).toContain("+任务详情: 测试案例评审需发送评审邮件（已补）");
    expect(text).not.toContain("浠诲姟璇︽儏");
    expect(text).toContain("@@ -1,4 +1,4 @@");
    expect(text).toContain("===================================================================");
  });

  test("对照：同一份混排字节走整份判码（decodeSvnOutput）会把内容解坏", () => {
    const mixed = buildDiff({ pathEncoding: "gbk", contentEncoding: "utf8" });
    // 混排输出整份只能选一种编码：GBK header 解码干净 → 落 GBK 分支，UTF-8 的内容行被解坏
    // （这正是 decodeSvnDiffOutput 存在的理由；v0.3.1 改的是「短输出」误判，不改变混排结论）
    expect(mixed.length).toBeLessThan(4096);
    const legacy = decodeSvnOutput(mixed);
    expect(legacy).not.toContain("测试案例评审需发送评审邮件（已补）");
  });

  test("解析后的 DiffLine 内容逐字正确（视图直接渲染的就是它）", () => {
    const mixed = buildDiff({ pathEncoding: "gbk", contentEncoding: "utf8" });
    const parsed = parseDiffOutput(REL_PATH, decodeSvnDiffOutput(mixed), "working-copy");
    const added = parsed.lines.find((line) => line.type === "added");
    const deleted = parsed.lines.find((line) => line.type === "deleted");
    expect(added?.content).toBe("任务详情: 测试案例评审需发送评审邮件（已补）");
    expect(deleted?.content).toBe("任务详情: 测试案例评审需发送评审邮件");
    expect(parsed.lines.some((line) => line.content.includes("浠诲姟"))).toBe(false);
  });

  test("Cygwin svn（整份 UTF-8）同样走通", () => {
    const utf8Diff = buildDiff({ pathEncoding: "utf8", contentEncoding: "utf8" });
    const text = decodeSvnDiffOutput(utf8Diff);
    expect(text).toContain("+任务详情: 测试案例评审需发送评审邮件（已补）");
    const parsed = parseDiffOutput(REL_PATH, text, "working-copy");
    expect(parsed.lines.length).toBe(5);
  });

  test("内容行本身是 GBK（GBK 仓库文件）时按 GBK 回退", () => {
    const gbkContent = buildDiff({ pathEncoding: "gbk", contentEncoding: "gbk" });
    const text = decodeSvnDiffOutput(gbkContent);
    expect(text).toContain("+任务详情: 测试案例评审需发送评审邮件（已补）");
  });

  test("hunk 内以 `-` 开头、内容形似 `Index: `/`--- ` 的行不会被当新文件头", () => {
    const mixed = buildDiff({
      pathEncoding: "gbk",
      contentEncoding: "utf8",
      extraLines: ["-Index: 这是一行被删掉的正文", "-+++ 同上", "+@@ 也是正文"],
    });
    const text = decodeSvnDiffOutput(mixed);
    const parsed = parseDiffOutput(REL_PATH, text, "working-copy");
    const contents = parsed.lines.map((line) => line.content);
    expect(contents).toContain("Index: 这是一行被删掉的正文");
    expect(contents).toContain("+++ 同上");
    expect(contents).toContain("@@ 也是正文");
  });

  test("`\\ No newline at end of file` 是结构行，不进入内容", () => {
    const mixed = buildDiff({
      pathEncoding: "gbk",
      contentEncoding: "utf8",
      extraLines: ["\\ No newline at end of file"],
    });
    const parsed = parseDiffOutput(REL_PATH, decodeSvnDiffOutput(mixed), "working-copy");
    expect(parsed.lines.every((line) => !line.content.startsWith("\\ No newline"))).toBe(true);
  });

  test("多 hunk：两段内容都保留", () => {
    const mixed = buildDiff({
      pathEncoding: "gbk",
      contentEncoding: "utf8",
      extraLines: ["@@ -20,2 +20,2 @@", " 第二段上下文", "+第二段新增"],
    });
    const parsed = parseDiffOutput(REL_PATH, decodeSvnDiffOutput(mixed), "working-copy");
    expect(parsed.lines.map((line) => line.content)).toContain("第二段新增");
    expect(parsed.lines.map((line) => line.content)).toContain("第二段上下文");
  });

  test("CRLF 行尾原样保留", () => {
    const crlf = buildDiff({ pathEncoding: "gbk", contentEncoding: "utf8", eol: "\r\n" });
    const text = decodeSvnDiffOutput(crlf);
    expect(text).toContain("\r\n");
    expect(text).not.toContain("\r\r\n");
  });

  test("空输入与字符串输入", () => {
    expect(decodeSvnDiffOutput(undefined)).toBe("");
    expect(decodeSvnDiffOutput(null)).toBe("");
    expect(decodeSvnDiffOutput(Buffer.alloc(0))).toBe("");
    expect(decodeSvnDiffOutput("已解码的 diff")).toBe("已解码的 diff");
  });
});
