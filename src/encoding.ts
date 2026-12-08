/**
 * SVN 输出编码解码（纯函数，零 I/O）
 *
 * v0.2.0 重写，修掉 v0.1.3 的静默数据损坏缺陷：
 *
 * 旧实现的策略是「先按 U+FFFD 替换字符计数取最小者，再在其中偏向 utf8」，但有三个漏洞：
 *   1. `iconv.decode(buf, "latin1")` 是 1:1 映射，永不产生 U+FFFD，因此恒为「最小替换字符」
 *      的优胜者 → 只要候选集里有 latin1，正常文本就可能被整体解成 latin1 乱码；
 *   2. iconv 对无法映射的字节输出的是 `?`（U+003F）而非 U+FFFD，旧计分完全不计 `?`
 *      → 「把整行字符替换成问号」这种最差候选反而得 0 分、胜出（实测 "璐璐的报告" → "?????"）；
 *   3. `hasMojibakeHint` 的硬编码字表里混进了合法汉字（璐/鍙/閭/姹/鎴），
 *      含这些字的正常中文也会被送进「修复」链。
 *
 * 新策略（可预测、不猜谜）：
 *   - 显式 `encoding` 优先；
 *   - `auto`：先做**无损 UTF-8 判定**（fatal decoder），合法 UTF-8 直接返回，绝不改写；
 *   - 非 UTF-8 时仅在 GBK / GB18030 之间按「替换字符 + 控制字符」计分择优（GBK 优先）；
 *   - latin1 只允许显式指定（避免成为兜底赢家）；
 *   - 不再做逐行 recode 猜谜，也不再使用乱码线索字表。
 */
import { TextDecoder } from "node:util";
import iconv from "iconv-lite";

/** 支持的输出编码；"auto" 表示无损 UTF-8 优先 + GBK 回退 */
export type SvnOutputEncoding = "auto" | "utf8" | "gbk" | "gb18030" | "latin1";

export interface DecodeSvnOutputOptions {
  /** 输出编码；默认 "auto" */
  encoding?: SvnOutputEncoding;
}

const UTF8_DECODER = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** U+FFFD 替换字符计数（iconv 与 Node 解码器的统一失败标记） */
export function countReplacementChars(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 0xfffd) {
      count += 1;
    }
  }
  return count;
}

/**
 * 非法控制字符计数。
 * 统计 C0 控制符（除 \t \n \r）、NUL（可选）与 C1 控制符（U+0080-U+009F）。
 * C1 也计入是因为 latin1 解码会把 0x80-0x9F 字节映射成 C1 控制符——这是「选错编码」的强信号。
 */
export function countInvalidControlChars(text: string, includeNull = false): number {
  let count = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code === 0 && includeNull) {
      count += 1;
      continue;
    }
    if ((code >= 1 && code <= 8) || code === 11 || code === 12 || (code >= 14 && code <= 31)) {
      count += 1;
      continue;
    }
    if (code >= 0x80 && code <= 0x9f) {
      count += 1;
    }
  }
  return count;
}

/** 字节是否为无损 UTF-8（合法且不含替换字符） */
export function isLosslessUtf8(buf: Buffer): boolean {
  if (buf.length === 0) {
    return true;
  }
  try {
    UTF8_DECODER.decode(buf);
    return true;
  } catch {
    return false;
  }
}

/** 候选编码的「错误分」：替换字符权重最高，其次非法控制字符 */
function decodeErrorScore(text: string): number {
  return countReplacementChars(text) * 100 + countInvalidControlChars(text) * 10;
}

/**
 * 解码 SVN 输出字节。
 *
 * @param input 原始字节（或已是字符串时原样返回）
 * @param options.encoding 显式编码；缺省 "auto"
 */
export function decodeSvnOutput(
  input: Buffer | string | undefined | null,
  options: DecodeSvnOutputOptions = {}
): string {
  if (input === undefined || input === null) {
    return "";
  }
  if (typeof input === "string") {
    return input;
  }
  if (input.length === 0) {
    return "";
  }

  const requested = options.encoding ?? "auto";
  if (requested !== "auto") {
    return iconv.decode(input, requested);
  }

  // 1) 合法 UTF-8 直接返回：中文（UTF-8 仓库）、ASCII、XML 输出都走这里，零风险
  if (isLosslessUtf8(input)) {
    return UTF8_DECODER.decode(input);
  }

  // 2) 少数字节损坏的 UTF-8：坏字节占比低时仍按 UTF-8 返回
  //    （v0.3.1 修正基准：比例按**高位字节数**算，不再按总字节数）。
  //
  //    旧版用「替换符 × 10 ≤ 总字节数」，ASCII 会把比例稀释：`svn update` 只涉及
  //    1 个文件时输出仅 66 字节（ASCII 占大头），6 个替换符 ×10 = 60 ≤ 66 就命中，
  //    GBK 的中文路径被解成 `�����ܱ�`（2026-12-08 离线复现；3 个文件以上反而正常）。
  //    改为对高位字节数（≥0x80）取比例：GBK 中文的替换符密度约 50%–75%，会被排除；
  //    而「UTF-8 文本里个别坏字节」的替换符只占极少数，仍按 UTF-8 返回。
  const highByteCount = countHighBytes(input);
  const utf8Loose = iconv.decode(input, "utf8");
  const utf8Bad = countReplacementChars(utf8Loose) + countInvalidControlChars(utf8Loose);
  if (utf8Bad > 0 && highByteCount > 0 && utf8Bad * 4 <= highByteCount) {
    return utf8Loose;
  }

  // 3) 非 UTF-8：只在 GBK / GB18030 之间择优（Windows svn 中文输出的实际编码）
  const gbk = iconv.decode(input, "gbk");
  const gbkScore = decodeErrorScore(gbk);
  if (gbkScore === 0) {
    return gbk;
  }
  const gb18030 = iconv.decode(input, "gb18030");
  const gb18030Score = decodeErrorScore(gb18030);
  if (gb18030Score < gbkScore) {
    return gb18030;
  }
  // 两者都有损时仍优先 GBK（目标场景），保证结果可预测；latin1 不在兜底候选内
  return gbk;
}

/** 高位字节数（≥0x80）：衡量「这份输出里有多少字节可能是多字节编码的一部分」 */
function countHighBytes(buf: Buffer): number {
  let count = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] >= 0x80) {
      count += 1;
    }
  }
  return count;
}

/** 行分割用：`\n` 不会出现在 UTF-8 多字节序列内部，按行切安全 */
const LF = 0x0a;
/** `\ No newline at end of file` 的行首 */
const BACKSLASH = 0x5c;

/** 行是否以给定 ASCII 文本开头（按字节比较，不依赖解码） */
function beginsWithAscii(line: Buffer, text: string): boolean {
  if (line.length < text.length) {
    return false;
  }
  for (let i = 0; i < text.length; i += 1) {
    if (line[i] !== text.charCodeAt(i)) {
      return false;
    }
  }
  return true;
}

/** hunk 内容行：整行按「无损 UTF-8 → GBK」解；同一族编码，不会被 header 带偏 */
function decodeDiffContentLine(line: Buffer): string {
  if (line.length === 0) {
    return "";
  }
  try {
    return UTF8_DECODER.decode(line);
  } catch {
    return iconv.decode(line, "gbk");
  }
}

/**
 * 解码 `svn diff` 的输出（按行的编码族分流，v0.2.1 新增）。
 *
 * 为什么不能复用 {@link decodeSvnOutput}：TortoiseSVN 这类**原生 Windows svn** 的 `diff` 输出是
 * **混排**的——`Index:`／`---`／`+++` 这些程序自己生成的路径行按本机代码页（GBK）打印，而 `@@`
 * 之后的文件内容行是**文件原字节**（UTF-8 仓库即 UTF-8）。整份判一次编码必然错一半，且错哪一半
 * 取决于输出字节数与替换符的比例：小 diff 错内容（用户能看见），大 diff 错 header（随后被
 * `parseDiffOutput()` 丢弃、看不见）。
 *
 * 分流规则：
 * - **结构行**（hunk 之外的一切、`@@`、`Index:`、`\ No newline` 等）用 latin1 1:1 映射——不丢字节、
 *   不产生替换符，且 ASCII 前缀保持原样，`parseDiffOutput()` 照常识别（header 行本就不进结果）；
 * - **内容行**（hunk 内以 `+`／`-`／空格开头的行）按「无损 UTF-8 → GBK」逐行解。
 *
 * 说明：显式 `encoding` 不作用于本函数——内容行就是文件字节，按文件编码解才是对的；
 * 结构行反正会被丢弃，latin1 只是为了不丢字节。
 */
export function decodeSvnDiffOutput(input: Buffer | string | undefined | null): string {
  if (input === undefined || input === null) {
    return "";
  }
  if (typeof input === "string") {
    return input;
  }
  if (input.length === 0) {
    return "";
  }

  const out: string[] = [];
  let inHunk = false;
  let start = 0;

  const pushLine = (end: number): void => {
    const line = input.subarray(start, end);
    start = end + 1;

    if (beginsWithAscii(line, "@@")) {
      // 新 hunk 头：其后是内容行（多 hunk / 多文件都靠它切换）
      inHunk = true;
      out.push(line.toString("latin1"));
      return;
    }
    if (beginsWithAscii(line, "Index: ")) {
      // 多文件 diff 的下一个文件头
      inHunk = false;
      out.push(line.toString("latin1"));
      return;
    }
    if (!inHunk) {
      // hunk 之外：文件头（`===`／`---`／`+++`）、属性段、二进制提示等，一律不解码
      out.push(line.toString("latin1"));
      return;
    }
    if (line.length > 0 && line[0] === BACKSLASH) {
      // `\ No newline at end of file`
      out.push(line.toString("latin1"));
      return;
    }
    out.push(decodeDiffContentLine(line));
  };

  for (let i = 0; i < input.length; i += 1) {
    if (input[i] === LF) {
      pushLine(i);
    }
  }
  if (start < input.length) {
    // 末尾无换行符的残行
    pushLine(input.length);
  }

  return out.join("\n");
}

