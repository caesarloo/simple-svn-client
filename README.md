# @caesarloo/simple-svn-client

[English](#english) | [中文](#中文)

---

## English

A pure-Node SVN client: wraps the system `svn` executable with Windows-safe output decoding, strict
XML parsing, conflict guards and a typed domain layer. Shared by the
[vault-svn](https://github.com/caesarloo/obsidian-svn) and `ai-pm-tool` Obsidian plugins, but usable
in any Node.js project.

### What it does

- Wraps the system `svn` executable (no bundled binary) and uses exactly one client: on Windows
  TortoiseSVN's `svn.exe` (override with `svnBinaryPath`), elsewhere `svn` on `PATH`. It never falls
  back to another svn client.
- Decodes Windows output safely: lossless UTF-8 first, GBK fallback, explicit override when needed —
  Chinese paths, commit messages and error text in **svn's output** survive intact.
- Works around the two independent Windows limits that hit when **passing** non-ASCII paths *to* svn
  (see "Windows and non-ASCII paths"): `add(paths, { splitByDirectory })` groups calls by directory,
  `noAutoProps` skips local auto-props, and `removeProperties()` strips the binary properties svn's
  content probe adds. Native Windows clients (1.14 and older) still cannot take non-ASCII path
  arguments reliably; this is an accepted limit — the package does not switch to another svn client.
- Parses `status` / `update` / `diff` / `log` output into typed structures, including the update
  columns most wrappers drop: property updates, tree conflicts, and `C`/`G`/`R`/`E` statuses.
- Handles `diff`'s **mixed-encoding** output: a native Windows `svn` prints the `Index:` / `---` /
  `+++` path headers in the local code page (GBK) while hunk lines keep the file's own bytes (UTF-8).
  `diff` is decoded line-by-line, so the content you read is never mangled by the headers.
- Detects unresolved conflicts **before** committing, from both `svn status` and the conflict markers
  inside file content.
- Reports failures as a typed `SvnError` with a `kind` (timeout / output limit / not-found / conflict /
  auth …) instead of a single opaque exit code.

### Install

```bash
npm install @caesarloo/simple-svn-client
```

The `svn` command line client must be installed. On Windows this package uses **only** TortoiseSVN's
bundled client (`C:\Program Files\TortoiseSVN\bin\svn.exe`), so select "command line client tools"
during installation; if it lives elsewhere, point `svnBinaryPath` at it. Other platforms use `svn` on
`PATH`.

Verify:

```bash
node -e "require('@caesarloo/simple-svn-client').execSvn(['--version'], process.cwd()).then(r => console.log(r.code, r.stdout.trim()))"
```

### Usage

```ts
import { SvnClient, runSync } from "@caesarloo/simple-svn-client";

const client = new SvnClient("<path-to-working-copy>", {
  // Optional: read file content yourself (keeps this package free of `fs`)
  fileContentReader: async (relativePath) => myVaultAdapter.readBinary(relativePath),
  // Optional: list all files under a directory (recursively); return null for a file path.
  // Required when directory inputs should have their file *contents* scanned for conflict markers.
  fileEnumerator: async (relativePath) => listFilesRecursivelyOrNull(relativePath),
});

if (await client.isAvailable()) {
  const entries = await client.status();          // typed entries, sorted
  const update = await client.update();           // includes `conflicts`
  const diff = await client.diff("notes/a.md");   // normalized line numbers
}

// Full sync: availability → base revision → update → collect changes
const sync = await runSync("<path-to-working-copy>", "requirements");
console.log(sync.ok, sync.message, sync.snapshot);

// Conflict guard: refuse to commit while anything is unresolved
await client.assertNoConflicts(paths);            // throws SvnError(kind: "conflict")
await client.commit(paths, "message", { autoAdd: true, assertNoConflicts: true });

// Marker-only scan (no svn status): files or directories (directories need fileEnumerator)
const markers = await client.scanConflictMarkers(["notes", "notes/a.md"]);
```

Common operations: `status`, `update`, `diff`, `diffSummarize`, `log`, `logRange`, `cat`, `add`,
`removeProperties`, `delete`, `revert`, `resolve`, `commit`, `diffFrontmatterFields`, `collectChanges`,
`runSync`, `findConflicts`, `scanConflictMarkers`.

### Configuration

`new SvnClient(workingCopyPath, options?)` — every option is optional; the defaults suit Obsidian-style
vaults.

| Key | Default | Meaning |
| --- | --- | --- |
| `svnBinaryPath` | `""` | Explicit `svn` path; empty means Windows: TortoiseSVN's default path, other platforms: `svn` on `PATH`. Only one client is ever used |
| `enableDebugLog` | `false` | Use `console` as the logger |
| `logger` | `null` | Injectable logger (`debug`/`warn`/`error`); `null` keeps the client silent |
| `timeoutMs` | `60000` | Per-command timeout; `0` disables the timeout |
| `maxBufferBytes` | `64 MiB` | Output buffer limit per command |
| `outputEncoding` | `"auto"` | `auto` \| `utf8` \| `gbk` \| `gb18030` \| `latin1`; set explicitly when auto mode cannot pick the right one |
| `fileContentReader` | `null` | `(relativePath) => Promise<Buffer \| null>`; used for unversioned-file previews and conflict-marker scans |
| `fileEnumerator` | `null` | `(relativePath) => Promise<string[] \| null>`; for a directory returns **all** file paths under it (relative to the working copy, same base as `fileContentReader`; recursively), for a file returns `null`. Required for directory inputs to be expanded by `findConflicts` / `scanConflictMarkers` content checks (added in 0.3.3) |
| `signal` | – | `AbortSignal` to cancel running commands |
| `normalizeDiff` | `false` | When `true`, collapses whitespace-only changes and Markdown separator edits (the 0.1.x default) |
| `legacyStatusMapping` | `false` | Restores the 0.1.x status mapping (`external` → `added`, dropping rare statuses) |
| `assertNoConflictsOnCommit` | `false` | Check conflicts before every `commit` |

### Windows and non-ASCII paths

Two **independent** failure modes, with different fixes:

1. **Path arguments.** Native `svn.exe` (1.14 and older) converts the command line through the local
   code page, so non-ASCII paths can be mangled (`svn: warning: W155010: The node … was not found`).
   `cwd` is passed as UTF-16 and is *not* affected, so `add(paths, { splitByDirectory: true })` runs
   one `svn add` per directory and passes only file names. File names that are themselves non-ASCII
   still cannot be addressed by native Windows clients; this package accepts that limit rather than
   switching to another svn client (a `--targets` file remains a workaround).
2. **Binary misdetection.** svn's own binary heuristic (in `svn add` / `import`) treats text with many
   `0x80–0x9F` bytes as binary and sets `svn:mime-type=application/octet-stream`; if local
   `[auto-props]` also sets `svn:eol-style`, the add aborts with
   `E200009: Can't set 'svn:eol-style' … has binary mime type property`. Use
   `add(paths, { noAutoProps: true })` first, then
   `removeProperties(paths, ["svn:mime-type", "svn:executable"])`.

Both fixes are opt-in; the defaults keep 0.2.x behavior. A finding that adds nothing on add still
matters at commit time: a file stored with `svn:mime-type=application/octet-stream` cannot be
diffed or merged as text.

### Error handling

Write operations throw; read helpers (`cat`, `getRevision`, `getWorkingCopyRoot`, `isWorkingCopy`,
`isAvailable`) return `null`/`false`. `execSvn` never throws — check the returned `code`
(`127` = executable missing). Every thrown `SvnError` carries `stderr`, `code` and `kind`
(`notFound` \| `notWorkingCopy` \| `pathNotFound` \| `notVersioned` \| `conflict` \| `auth` \| `timeout` \| `outputLimit` \| `aborted` \| `unknown`).
`pathNotFound` covers a missing target **and** the case where the svn client could not address a
non-ASCII path; `notVersioned` is the self-healable one (add, then retry).

### Boundaries

- Does **not** bundle or download `svn`; the system client must be present.
- Does **not** implement the Subversion protocol — it is a CLI wrapper, not a library binding.
- Does **not** resolve conflicts automatically. `resolve()` defaults to `--accept working`, which
  *keeps* the conflict markers in the file; only use it when you intend to keep the working version.
- Does **not** read or write files by itself — the caller injects `fileContentReader`
  and, for directory expansion, `fileEnumerator` (this is what keeps the package free of Node's `fs`,
  as required for Obsidian community review).
- Does **not** merge revisions or rewrite history; it only exposes what `svn` reports.

### License

MIT

---

## 中文

纯 Node 的 SVN 客户端：封装系统 `svn` 可执行文件，附带 Windows 安全解码、严格 XML 解析、冲突守卫
与类型化领域层。由 [vault-svn](https://github.com/caesarloo/obsidian-svn) 与 `ai-pm-tool` 两个
Obsidian 插件共用，也可用于任意 Node.js 项目。

### 它做什么

- 封装系统 `svn` 可执行文件（不打包二进制），只使用一个客户端：Windows 上固定用 TortoiseSVN
  自带的 `svn.exe`（可用 `svnBinaryPath` 覆盖），其他平台用 `PATH` 里的 `svn`；不切换到其他客户端。
- 安全解码 Windows 输出：无损 UTF-8 优先、GBK 回退、必要时可显式指定 —— 中文路径、提交信息与
  报错文本在 **svn 的输出里** 不会被改写。
- 规避「把非 ASCII 路径**传给** svn」时才出现的两道 Windows 限制（见「Windows 与非 ASCII 路径」）：
  `add(paths, { splitByDirectory })` 按目录分组调用、`noAutoProps` 跳过本机 auto-props、
  `removeProperties()` 清掉 svn 内容探测写入的二进制属性。1.14 及更早的原生 Windows 客户端仍不能
  可靠接收非 ASCII 路径参数；这是本包接受的限制，不会因此改用其他 svn 客户端。
- 把 `status` / `update` / `diff` / `log` 的输出解析成类型化结构，并覆盖多数封装会丢掉的 update
  状态列：属性更新、树冲突，以及 `C`/`G`/`R`/`E` 等状态。
- 单独处理 `diff` 的**混排编码**：原生 Windows 的 `svn` 把 `Index:` / `---` / `+++` 路径头按本机
  代码页（GBK）打印、hunk 内容行保持文件原字节（UTF-8）；`diff` 按行分流解码，正文不会被路径头
  带成乱码。
- 提交前检查未解决的冲突：同时查 `svn status` 与文件内容里的冲突标记（两重保险）。
- 失败以类型化 `SvnError` 抛出，带 `kind`（超时 / 输出超限 / 未安装 / 冲突 / 认证 …），而不是
  一个无法分诊的退出码。

### 安装

```bash
npm install @caesarloo/simple-svn-client
```

需要已安装 `svn` 命令行客户端。Windows 上本包**只**使用 TortoiseSVN 自带的客户端
（`C:\Program Files\TortoiseSVN\bin\svn.exe`），安装时需勾选 "command line client tools"；
装在别处时用 `svnBinaryPath` 指定。其他平台使用 `PATH` 里的 `svn`。

验证：

```bash
node -e "require('@caesarloo/simple-svn-client').execSvn(['--version'], process.cwd()).then(r => console.log(r.code, r.stdout.trim()))"
```

### 使用

```ts
import { SvnClient, runSync } from "@caesarloo/simple-svn-client";

const client = new SvnClient("<工作副本路径>", {
  // 可选：由调用方读文件内容（本包因此不依赖 fs）
  fileContentReader: async (relativePath) => myVaultAdapter.readBinary(relativePath),
  // 可选：列出一个目录下的全部文件（含子目录，递归）；入参是文件时返回 null。
  // 要让 findConflicts / scanConflictMarkers 的目录入参连文件正文一起查，必须注入它。
  fileEnumerator: async (relativePath) => listFilesRecursivelyOrNull(relativePath),
});

if (await client.isAvailable()) {
  const entries = await client.status();          // 类型化条目，已排序
  const update = await client.update();           // 含 conflicts
  const diff = await client.diff("notes/a.md");   // 行号已对齐
}

// 完整同步：检测可用 → 取基线版本 → update → 收集变更
const sync = await runSync("<工作副本路径>", "产品需求");
console.log(sync.ok, sync.message, sync.snapshot);

// 冲突守卫：有未解决冲突时拒绝提交
await client.assertNoConflicts(paths);            // 抛 SvnError(kind: "conflict")
await client.commit(paths, "提交备注", { autoAdd: true, assertNoConflicts: true });

// 只看文件正文里的冲突标记（不查 svn 状态位）：可传文件或目录（目录需注入 fileEnumerator）
const markers = await client.scanConflictMarkers(["notes", "notes/a.md"]);
```

常用操作：`status`、`update`、`diff`、`diffSummarize`、`log`、`logRange`、`cat`、`add`、
`removeProperties`、`delete`、`revert`、`resolve`、`commit`、`diffFrontmatterFields`、`collectChanges`、
`runSync`、`findConflicts`、`scanConflictMarkers`。

> **目录入参的内容判据（0.3.3 新增）**：`findConflicts(paths)` / `scanConflictMarkers(paths)` 遇到目录时，
> 只在注入了 `fileEnumerator` 时才会展开为目录内每个文件逐个扫正文；没有注入枚举器又传了明显的目录形态
> （`.`、空串或以 `/`／`\` 结尾）会直接抛错，不再把它当文件静默跳过。普通无后缀路径在未注入枚举器时
> 仍按文件处理（向后兼容）——要覆盖目录内容，请注入 `fileEnumerator`，不要依赖路径写法。
> 新增独立的 `scanConflictMarkers(paths)`：只做正文标记判据、不调用 `svn status`，未配置
> `fileContentReader` 时直接抛错（避免把「没扫」当「没问题」）；单文件读取失败/返回 null 仍按旧语义跳过。

### 配置

`new SvnClient(workingCopyPath, options?)` —— 全部选项可选，缺省值适配 Obsidian 式 vault。

| 键 | 缺省 | 含义 |
| --- | --- | --- |
| `svnBinaryPath` | `""` | 显式指定 `svn` 路径；留空时 Windows 用 TortoiseSVN 默认路径，其他平台用 `PATH` 里的 `svn`。始终只用这一个客户端 |
| `enableDebugLog` | `false` | 把 `console` 作为日志器 |
| `logger` | `null` | 可注入日志器（`debug`/`warn`/`error`）；`null` 表示静默 |
| `timeoutMs` | `60000` | 单条命令超时；`0` 表示不设超时 |
| `maxBufferBytes` | `64 MiB` | 单条命令输出缓冲上限 |
| `outputEncoding` | `"auto"` | `auto` \| `utf8` \| `gbk` \| `gb18030` \| `latin1`；auto 判不准时可显式指定 |
| `fileContentReader` | `null` | `(relativePath) => Promise<Buffer \| null>`；用于未版本化文件预览与冲突标记扫描 |
| `fileEnumerator` | `null` | `(relativePath) => Promise<string[] \| null>`；入参是目录时返回该目录下**全部文件**相对工作副本的路径（与 `fileContentReader` 同一基准，含子目录，递归），是文件时返回 `null`。`findConflicts` / `scanConflictMarkers` 的目录入参要靠它才能展开做正文标记扫描（0.3.3 新增） |
| `signal` | – | `AbortSignal`，用于取消正在执行的命令 |
| `normalizeDiff` | `false` | 设为 `true` 时归并「仅空白不同」与 Markdown 分隔线改动（0.1.x 的默认行为） |
| `legacyStatusMapping` | `false` | 恢复 0.1.x 的状态映射（`external` → `added`，丢弃冷门状态） |
| `assertNoConflictsOnCommit` | `false` | 每次 `commit` 前自动检查冲突 |

### Windows 与非 ASCII 路径

这是**两道互相独立**的失败，修法不同：

1. **路径参数**。原生 `svn.exe`（1.14 及更早）会按本地代码页转换命令行，非 ASCII 路径因此可能
   被破坏（`svn: warning: W155010: The node … was not found`）。`cwd` 走的是 UTF-16，不受影响，
   所以 `add(paths, { splitByDirectory: true })` 按目录各跑一次 `svn add`、只传文件名。文件名
   本身含非 ASCII 时原生 Windows 客户端仍可能无法寻址；这是本包接受的限制，不会改用其他 svn
   客户端（可用 `--targets` 文件绕开）。
2. **二进制误判**。svn 自带的二进制探测（在 `svn add` / `import` 里）会把含较多 `0x80–0x9F` 字节
   的文本判成 binary，并写入 `svn:mime-type=application/octet-stream`；若本机 `[auto-props]` 又设了
   `svn:eol-style`，add 直接中止：
   `E200009: Can't set 'svn:eol-style' … has binary mime type property`。做法是先
   `add(paths, { noAutoProps: true })`，再
   `removeProperties(paths, ["svn:mime-type", "svn:executable"])`。

两个修法都是可选开关，默认行为与 0.2.x 一致。另外要注意：以
`svn:mime-type=application/octet-stream` 入库的文件，**提交时不会报错，但之后就看不 diff、合不了
冲突** —— 这一项必须在入库那一步处理掉。

### 错误处理

写操作抛错；读取类方法（`cat`、`getRevision`、`getWorkingCopyRoot`、`isWorkingCopy`、`isAvailable`）
返回 `null`/`false`。`execSvn` 从不抛错 —— 检查返回的 `code`（`127` = 可执行文件缺失）。
抛出的 `SvnError` 带 `stderr`、`code` 与 `kind`
（`notFound` \| `notWorkingCopy` \| `pathNotFound` \| `notVersioned` \| `conflict` \| `auth` \| `timeout` \| `outputLimit` \| `aborted` \| `unknown`）。
其中 `pathNotFound` 既表示「目标不存在」，也表示「该 svn 客户端无法寻址这个非 ASCII 路径」；
`notVersioned` 是**可自愈**的一类（add 后重试即可），两者必须分开判断。

### 边界（明确不做）

- **不**打包或下载 `svn`；必须由系统提供命令行客户端。
- **不**实现 Subversion 协议 —— 它是 CLI 封装，不是库级绑定。
- **不**自动解决冲突。`resolve()` 默认 `--accept working`，会把冲突标记**留在文件里**；
  只有确实打算保留工作区版本时才用它。
- **不**自行读写文件 —— 由调用方注入 `fileContentReader`；列目录同样由调用方注入 `fileEnumerator`
  （这也是本包完全不依赖 Node `fs`、满足 Obsidian 社区审核要求的原因）。
- **不**做版本合并或历史改写；只如实反映 `svn` 报告的内容。

### License

MIT
