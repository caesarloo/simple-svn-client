/**
 * SVN 错误类型与分类（纯函数，零 I/O）
 *
 * v0.2.0 新增 `kind` 分类，修掉旧版「所有失败都压成 code=1、超时与输出超限无法区分」的问题。
 * 向后兼容：构造签名仍为 `new SvnError(message, stderr, code)`，`code` 仍是进程退出码（数字），
 * `stderr` 仍是解码后的错误文本。
 */

/**
 * 失败种类：便于调用方分诊（超时 / 未安装 / 非工作副本 / 路径找不到 / 未纳入版本控制 /
 * 冲突 / 认证 / 输出超限 / 已取消）
 *
 * v0.3.0 新增 `pathNotFound` 与 `notVersioned`：
 * - 旧版把 `E155010` 与 `not under version control` 一并归成 `notWorkingCopy`，
 *   于是「中文路径传参损坏导致 svn 找不到该路径」会被报成「不是工作副本」，
 *   把排查方向带偏（2026-12-08 vault-svn 报障的实际情况）；
 * - `notVersioned` 是可自愈的一类（调用方 `svn add` 后重试即可），
 *   与「路径真的不存在/无法寻址」必须分开，否则调用方无法决定是否重试。
 */
export type SvnErrorKind =
  | "notFound"
  | "notWorkingCopy"
  | "pathNotFound"
  | "notVersioned"
  | "conflict"
  | "auth"
  | "timeout"
  | "outputLimit"
  | "aborted"
  | "unknown";

export interface SvnErrorOptions {
  kind?: SvnErrorKind;
  cause?: unknown;
}

export class SvnError extends Error {
  readonly name = "SvnError";
  /** 失败种类（分诊用；`code` 仍是进程退出码） */
  readonly kind: SvnErrorKind;
  /** 原始错误（Node execFile 错误对象） */
  readonly cause?: unknown;

  constructor(message: string, public stderr = "", public code = 1, options: SvnErrorOptions = {}) {
    super(message);
    this.kind = options.kind ?? "unknown";
    if (options.cause !== undefined) {
      this.cause = options.cause;
    }
  }
}

/** 各类失败的 stderr 判据（Apache Subversion 错误码为稳定契约） */
const KIND_PATTERNS: Array<{ kind: SvnErrorKind; pattern: RegExp }> = [
  // E155007 才是「不是工作副本」；E155010 是「该路径在工作副本里找不到」，两者不能混
  { kind: "notWorkingCopy", pattern: /E155007|is not a working copy|不是工作副本/i },
  // 寻址失败：路径没找到（含 Windows 客户端对非 ASCII 参数编码损坏的典型表现 W155010）
  {
    kind: "pathNotFound",
    pattern: /E155010|W155010|E200009[^\r\n]*(?:Illegal target|targets don'?t exist|targets do not exist)/i,
  },
  // 未纳入版本控制：可自愈（add 后重试），与「路径不存在」分开
  { kind: "notVersioned", pattern: /is not under version control|W200005|不在版本控制下/i },
  { kind: "conflict", pattern: /E155015|remains in conflict|E155027|conflict/i },
  { kind: "auth", pattern: /E170001|E215004|Authentication failed|authorization failed|认证失败/i },
];

export interface ClassifySvnErrorInput {
  stderr?: string;
  /** Node execFile 的错误对象（用于识别超时/输出超限/取消） */
  raw?: { killed?: boolean; signal?: string | null; code?: string | number; message?: string };
}

/**
 * 依据 Node 错误对象与已解码 stderr 判定失败种类。
 * 超时 / 输出超限 / 取消优先于 stderr 文本判据（它们没有 svn 侧的 stderr）。
 */
export function classifySvnError(input: ClassifySvnErrorInput): SvnErrorKind {
  const raw = input.raw;
  const errCode = raw?.code;
  const message = raw?.message ?? "";

  if (errCode === "ABORT_ERR" || raw?.signal === "SIGABRT") {
    return "aborted";
  }
  if (
    errCode === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ||
    /maxBuffer|stdout maxBuffer/i.test(message)
  ) {
    return "outputLimit";
  }
  if (
    errCode === "ETIMEDOUT" ||
    raw?.killed === true ||
    /timed out|timeout/i.test(message)
  ) {
    return "timeout";
  }
  if (errCode === "ENOENT") {
    return "notFound";
  }

  const stderr = input.stderr ?? "";
  for (const { kind, pattern } of KIND_PATTERNS) {
    if (pattern.test(stderr)) {
      return kind;
    }
  }
  return "unknown";
}

/** 把 Node 的 `err.code`（可能是字符串，如 "ENOENT"）归一化为数字退出码 */
export function normalizeExitCode(errCode: unknown): number {
  if (typeof errCode === "number" && Number.isFinite(errCode)) {
    return errCode;
  }
  // ENOENT（二进制缺失 / cwd 无效）按「命令不可执行」语义归一
  if (errCode === "ENOENT") {
    return 127;
  }
  return 1;
}
