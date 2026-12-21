# Changelog

## [0.4.0] - 2026-12-21

### Added

- **目录入参的正文冲突标记扫描**：新增可选构造项 `fileEnumerator`（目录 → 递归的全部文件相对路径；
  文件 → `null`）。注入后 `findConflicts(paths)` 与新增的 `scanConflictMarkers(paths)` 会把目录入参
  展开为目录内每个文件，再逐个调 `fileContentReader` 扫描正文标记；旧的「传目录只扫 status、正文
  静默漏掉」不再成立。底座仍不直接依赖 `fs`，列目录也由调用方注入。
- 新增 `scanConflictMarkers(paths)`：只做「文件正文里的冲突标记」判据、不调用 `svn status`；未配置
  `fileContentReader` 时明确抛错，单文件读取失败/返回 `null` 仍按旧语义跳过。
- **无法展开时不再静默放过**：未注入 `fileEnumerator` 又传了明显目录形态（`.`、空串或以 `/`／`\` 结尾）
  的路径时直接抛错；注入了枚举器但枚举失败时也带路径与原因抛错（`commit(..., assertNoConflicts)` 同样生效）。
  无后缀目录与同名的无后缀文件在未注入枚举器时无法区分，仍按文件处理（向后兼容）。
- README 英文与中文段同步补上 `fileEnumerator` / `scanConflictMarkers` 的用法与边界。

### Verified

- jest 新增 7 例：目录展开命中带标记文件、独立标记接口不调 `svn status`、目录路径去重、缺 reader 抛错、
  缺枚举器的目录形态抛错、枚举失败抛错、`commit([目录], assertNoConflicts)` 被目录内标记拦下；
  `npm run typecheck` 通过，`npm test` 150 例全绿。

## [0.3.2] - 2026-12-10

### Changed（行为收紧）

- **Windows 上只使用一个 svn：TortoiseSVN 自带的 `svn.exe`**（用户 2026-12-10 裁定「插件只能使用
  一个 svn，禁止使用 Cygwin 版 svn 重试」）。撤掉 0.3.0 引入的多候选回退：
  - 候选表从「TortoiseSVN + SlikSvn + VisualSVN + CollabNet + Cygwin」收敛为**只有 TortoiseSVN**
    （`WIN32_SVN_PATH`）；未配置 `svnBinaryPath` 时不再探测 PATH，也不再 spawn `where` / `which`。
  - 执行层遇到寻址类失败（`W155010` / `E155010` / `E200009`）或 `ENOENT` 时，**不再换下一个候选**，
    直接把该客户端的结果/错误交给调用方；`isAddressingFailure()` 保留为诊断分类函数，不再触发切换。
  - 非 Windows 平台仍用 `PATH` 里的 `svn`（同样只有一个客户端）。
- README 同步：删除「也支持 SlikSvn / VisualSVN」「Cygwin 已进候选」等表述，写明 Windows 只认
  TortoiseSVN，装在非默认位置时用 `svnBinaryPath` 指定。

### Verified

- `typecheck` 通过；`npm test` **143 例全绿**。原先锁定「候选回退」的 2 个用例改为锁定
  「寻址失败/ENOENT 时只调用一次、不再换客户端」；新增「未配置 `svnBinaryPath` 时 Windows
  只走 TortoiseSVN 固定路径」与「不再 spawn `where`/`which`」两个用例。

## [0.3.1] - 2026-12-08

### Fixed

- **短输出里的 GBK 中文不再被解成替换符**（用户报障「更新反馈的中文文件名乱码」）：
  `decodeSvnOutput` 的「坏字节占比」基准由**总字节数**改为**高位字节数（≥0x80）**。
  旧规则是「替换符 × 10 ≤ 总字节数就仍按 UTF-8」，而 `svn update` 只涉及少数文件时输出很短
  （只更新 1 个文件时仅 66 字节），ASCII 把比例稀释到 10% 以下，于是 GBK 的中文路径被当成
  UTF-8 解成 `�����ܱ�`。改为对高位字节取比例后：GBK 中文的替换符密度约 50%–75%，会被排除；
  而「UTF-8 文本里个别坏字节」的替换符只占极少数，仍按 UTF-8 返回（原有用例全部保持通过）。
- 影响面＝`svn update` 的反馈列表、提交反馈（`Sending`/`Transmitting` 行）、错误文本等
  **所有走 `decodeSvnOutput` 的单族输出**；`diff` 走 `decodeSvnDiffOutput`（0.2.1 已按行分流），
  不受影响，混排 diff 仍须用那个入口。

### Verified

- **144 例全绿**（新增 4 例：1 文件／3 文件／12 文件的 `update` 输出、提交反馈、UTF-8 对照）。
- 离线复现对照：同一份 66 字节 GBK 的 `update` 输出，修复前解出 6 个替换符（`工作周报` → `�����ܱ�`），修复后逐字正确；144 字节以上、12 文件的输出本来就能正确解码。
- 未在真实 svn 客户端上端到端复验（本机无 svn）。

## [0.3.0] - 2026-12-08

本版补的是「把非 ASCII 路径和提交信息**递给** svn」这一侧。0.2.x 把 Windows 安全做在了解码
（svn 的输出 → JS 字符串）上，这一侧一直是空的，于是 2026-12-08 vault-svn 报障——在 Obsidian 里
提交**新建**的中文路径 Markdown 必然失败——根因落在库里。

### Added

- **`add()` 的三个 Windows 中文环境开关**（全部可选，默认行为与 0.2.x 完全一致）：
  - `parents`：`svn add --parents`，自动补加尚未纳入版本控制的父目录（新建文件夹 + 文件时必需）；
  - `noAutoProps`：`svn add --no-auto-props`，跳过本机 `[auto-props]`（本机给 `*.md` 设了
    `svn:eol-style`，与 svn 的二进制探测撞车时会中止 add）；
  - `splitByDirectory`：按文件所在目录分组，每组以该目录为 cwd、只把**文件名**作为参数传给 svn。
    cwd 走 CreateProcess 的 Unicode 字段、不经命令行编码转换，因此「中文目录 + ASCII 文件名」
    这一类能绕开 `W155010 not found`。
- **`removeProperties(paths, names)`**：逐属性 `svn propdel`，属性不存在时静默跳过。用于清掉 svn
  内容探测写入的 `svn:mime-type=application/octet-stream` 与 `svn:executable` —— 留着会让文件在
  版本库里按二进制处理，`svn diff` 看不到差异、冲突也合不了。
- **`isAddressingFailure(stderr)`**（导出）：判断失败是否属于「该 svn 客户端无法寻址该路径」
  （`W155010` / `E155010` / `E200009` 的 target 不存在或非法）。
- **候选回退**：`WIN32_BINARY_CANDIDATES` 收录 Cygwin 版 `svn.exe`，并且执行层遇到寻址类失败时
  会**继续尝试下一个候选**（此前只有 `ENOENT` 才换候选）——原生客户端坏了能自动换到可用的那个，
  全部候选都失败时抛出的仍是 svn 的真实报错。
- **`SvnErrorKind` 新增 `pathNotFound` 与 `notVersioned`**：旧版把 `E155010` 与
  `not under version control` 都归进 `notWorkingCopy`，于是「中文路径寻址失败」会被报成
  「不是工作副本」，把排查方向带偏。`notVersioned` 是可自愈的一类（add 后重试），必须与
  「路径真的不存在」分开。

### Changed

- README 收窄表述：原先写「中文路径、提交信息与报错文本都不会被改写」，实际覆盖的是**输出解码**；
  现在明确写出输入侧的两道限制与对应开关。

### Verified

- `typecheck` 通过；**140 个用例**通过（新增 15 个，覆盖错误分类、三个 add 开关、属性清理与
  候选回退）。
- 未在本机端到端复验（本机没有 svn 客户端，用例全部基于 mock 的 `execFile`）。需要在装有
  TortoiseSVN/Cygwin svn 的机器上确认：`splitByDirectory` 对「中文目录 + ASCII 文件名」是否真能
  入库、`noAutoProps + removeProperties` 是否得到无属性入库、Cygwin 候选回退是否按预期命中。

## [0.2.1] - 2026-12-01

### Fixed

- **`diff` 的内容行不再被解成乱码（混排输出按行分流解码）**：原生 Windows svn（如 TortoiseSVN
  自带的 `svn.exe`）的 `svn diff` 输出是两种编码混在一起——`Index:` / `---` / `+++` 这些
  **路径行按本机代码页（中文 Windows 即 GBK）**打印，`@@` 之后的**文件内容行是文件原字节**
  （UTF-8 仓库即 UTF-8）。0.2.0 把这整份输出交给一个解码器判一次编码，结果取决于
  「替换符×10 与输出字节数」的比值：**小 diff 落到 GBK 分支，把用户要读的内容全解坏**
  （`任务详情` → `浠诲姟璇︽儏`），大 diff 只是错在随后被 `parseDiffOutput()` 丢弃的 header 行、
  所以看起来正常。这正是 2026-12-01 报障「变更比较视图中文乱码」的根因。
  现新增 `decodeSvnDiffOutput()`：结构行（hunk 外的 header、`@@`、`\ No newline`）用 latin1
  1:1 映射（不丢字节、ASCII 前缀照旧可识别），hunk 内容行逐行按「无损 UTF-8 → GBK」解。
  `SvnClient.diff()` 与「上一版本对比」的仓库 URL 路径改为先取原始字节（`runSvnRaw()`）再分流解码。
  `status` / `log` / `info` / 错误文本这类单族输出不受影响，行为不变。

### Added

- `decodeSvnDiffOutput()`（导出）：混排 `diff` 输出的按行分流解码，见上。
- `runSvnRaw()`（执行层导出）与 `SvnExecResult.rawStdout` / `rawStderr`：需要自行解码的调用方
  可以直接拿原始字节；`runSvn()` 行为不变（内部改为先取字节再整份解码）。

### Changed

- 仓库发布入口 `scripts/release.ps1` 改为**薄转发**：通用的发布判据与流程（闸门、显式官方
  registry、发布时扫描导致的可见延迟、shasum 三方一致验收、tag 与 CI 的版本一致性校验）集中
  维护在一份通用发布脚本里，仓库这一份只固定本仓库默认值并原样透传参数——避免同一套判据在仓库内
  再存第二份。入口按「`-GenericScript` → 环境变量 `NPM_RELEASE_SCRIPT` → 技能根下的
  `scripts/npm-release.ps1`」顺序定位通用脚本，三处都找不到时明确报错并给出获取方式（退出码 2）。
- 该入口不写入任何本机路径与技能名（全部由环境变量推导），因此可安全保留在公开仓库中。

## [0.2.0] - 2026-09-29

### Fixed（正确性）

- **编码不再损坏文本**：解码改为「无损 UTF-8 优先 → GBK/GB18030 择优 → 显式编码」，删除旧版
  「最小替换字符计数」策略与硬编码乱码字表。旧版实测会把 `璐璐的报告` 变成 `?????`、
  把含个别坏字节的正常文本整段变成 latin1 乱码（`latin1` 解码永不产生 U+FFFD，
  而 iconv 的 `?` 替换符又完全不计分，导致最差候选胜出）。
- **中文报错与中文路径不再乱码**：`runRawUtf8` 会把 svn 的 stderr 也强制按 UTF-8 解读，
  中文 Windows 上任何 svn 报错都会变成 `���ǹ�������`；`getWorkingCopyRoot()` 走同一通道，
  中文工作副本路径会得到含 U+FFFD 的不可用路径，进而让 `runSync` 误报「本机未检测到 svn」。
  现统一走同一解码器。
- **update 不再丢冲突**：解析真实的 4 个状态列（内容 / 属性 / 锁 / 树冲突），覆盖
  `C`(冲突) `G`(合并) `R`(替换) `E`(已存在) `B`(阻塞) 与属性-only 修改、shadowed 行；
  旧版只认 `A/U/D`，而 **svn 有冲突时退出码仍是 0**，因此冲突会彻底静默。
- **diff 不再丢内容行**：`---` / `+++` 的 header 判定移入 hunk 之外；旧版会把 hunk 内
  「删除的内容以 `--` 开头」（diff 行 `---x`）与「新增的内容以 `++` 开头」整行丢弃。
- **log 的 XML 实体统一解码**（含数字实体）：旧版只对 status 的路径解码，提交信息里的
  `&`/`<` 原样显示，且含 `&` 的路径无法与变更清单匹配，**提交者归属静默丢失**。
- **status 不再误映射或丢弃**：`external` 不再被当成 `added`（独立为 `external`）；
  `obstructed` / `incomplete` / `replaced` / `ignored` 不再静默消失；
  `props="modified"`（属性-only 修改）与 `tree-conflicted="true"`（树冲突）现在可见；
  截断的 `<entry>` 不再吞掉紧随其后的条目。
- **collectChanges 不再吞点文件**：旧版 `startsWith(".")` 会把 `.obsidian/app.json` 这类
  点文件当作目录项丢掉；目录变更项（`M  dir/`）也不再产生 `file: ""` 的伪条目。
- **diff() 不再用错误信息掩盖真因**：svn 不可用时旧版报的是「未配置文件内容读取器」，
  现同时带出原始 svn 错误；降级为内容预览也不再吞掉认证/超时/超限类错误。
- **`@` 路径转义**：含 `@` 的文件名会被 svn 当作 peg revision（`E205000`），现在补尾部 `@`。
- **输入校验不再误伤合法文件名**：命令通过 `execFile` 执行（无 shell），`& ; | $ \`` 不构成注入，
  旧版一律拒绝会让 `a&b.md`、`a;b.md` 无法提交；现只拒绝控制字符（NUL/CR/LF），
  参数注入由 `safePathArg`（`-` 前缀与 `@` 转义）负责。
- **`execSvn` 的 `code` 类型**：二进制缺失时旧版返回字符串 `"ENOENT"`（类型却声明为 `number`）
  且丢弃诊断；现归一为数字 `127`，并新增可选 `error` 字段。
- **`runSync`**：`repoDir` 传绝对路径时不再拼成 `cwd/C:/abs/repo`（旧版静默回退且无提示）；
  update 带出冲突时 `ok=false` 并在 message 说明冲突数；`snapshot.date` 改用**本地时区**
  ISO（旧版是 UTC，而注释写「最近同步时间」）。
- **frontmatter 解析**：带引号的值不再保留引号；缩进嵌套不再冒充顶层键
  （旧版 `nested:\n  k: v` 会产出 `{nested: null, k: "v"}`）。
- **其他**：输出缓冲上限统一为 64 MiB 且可配（旧版 executor 64 MiB / client 10 MiB 不一致）；
  `add` 去掉 `--force`（旧版会把 ignored 文件一并加入）；`log(limit)` 与 `cat(rev)` 增加参数校验；
  空文件预览返回 0 行（旧版产出 1 行空行）。

### Added

- **冲突守卫**：`SvnClient.findConflicts()` / `hasConflicts()` / `assertNoConflicts()`，
  以及 `commit(..., { assertNoConflicts: true })` 与 `SvnClientOptions.assertNoConflictsOnCommit`。
  判据为「`svn status` 状态位 + 文件内容冲突标记」双保险（跨机同步的脏 `wc.db` 会骗过前者）。
- **`SvnClient.diffSummarizeEntries()`**：保留变更类型字符与目录标记；`diffSummarize()` 改为返回纯路径。
- **新选项**：`logger`（可注入，默认静默）、`outputEncoding`、`maxBufferBytes`、`signal`（可取消）、
  `normalizeDiff`、`legacyStatusMapping`。
- **`SvnError.kind`** 失败分类（`notFound` / `notWorkingCopy` / `conflict` / `auth` / `timeout` /
  `outputLimit` / `aborted` / `unknown`）与 `name`（旧版是 `"Error"`，日志无法区分）。
- **纯函数解析器与编码器已导出**（`parseStatusXml` / `parseUpdateOutput` / `parseDiffOutput` /
  `parseLogXml` / `parseSummarizeOutput` / `decodeSvnOutput` …），便于用真实 svn 输出 fixture 直接单测。
  源码拆分为 `encoding.ts` / `errors.ts` / `exec.ts` / `parsers.ts` + 门面 `svnClient.ts`。
- **返回结构扩展**：`runSync` 新增 `conflicts`；`UpdateResult` 新增 `conflicts` 与
  `summary.conflicted|merged|replaced|propertyModified`；`SvnStatusEntry` 新增
  `propertyModified` / `treeConflicted` / `revision` / `rawItem`。
- `SvnStatusKind` 新增 `replaced` / `obstructed` / `incomplete` / `external` / `ignored`。
- 二进制候选探测结果按「配置路径 + 平台」缓存（旧版每条命令都 spawn 一次 `where svn`）。

### Changed（升级需注意）

- `diff()` 默认**不再**归并「仅空白不同」的改动 —— 旧版会把 `-const a = f(x, y);` /
  `+const a=f(x,y);` 报告为「无差异」。需要旧行为请设 `normalizeDiff: true`。
- `diffSummarize()` 返回纯路径（旧版返回 `"M       path"` 形式的整行）。
- `resolve()` 默认策略仍是 `--accept working`，但已在文档中写明它会**保留冲突标记**，
  并支持 `options.accept` 指定其他策略。
- `SvnStatusKind` 取值集合变化见上；需要旧映射请设 `legacyStatusMapping: true`。
- `UpdateResult.summary` 新增 4 个计数字段：对旧结构做 `toEqual` 的调用方需同步更新。
- `execSvn` 现在也做候选探测（与 `SvnClient` 一致），ENOENT 归一为 `127`。

### Tests

- 39 → **115** 个用例；新增 `parsers` / `encoding` / `frontmatter` 纯函数测试（真实 svn 输出形态
  fixture：属性列、树冲突列、`--` 开头的内容行、XML 实体、自闭合 `<path/>`、GBK 中文）
  与 `svnClient.v2` 端到端修复用例。
- 覆盖率：语句 76.93% → **87.83%**，分支 57.81% → **72.94%**。

### Docs & build

- README 重写为中英双语（结构：它做什么 / 安装 / 使用 / 配置 / 错误处理 / 边界 / License）。
- `CHANGELOG.md` 现在随包发布；新增 `prepublishOnly` 发布闸门（typecheck + test）；
  `build` 先清理 `dist`（避免源文件重命名后旧产物残留进发布物）；
  `tsconfig.build.json` 改为显式 `files` 白名单并开启 `inlineSources`（旧 `.js.map` 指向包内不存在的
  `src/`，是死引用）。
- 修正历史条目日期与实际提交/发布时间不符的问题（0.1.0 → 2026-08-24，0.1.2 / 0.1.3 → 2026-08-26）。

## [0.1.3] - 2026-08-26

### Fixed
- `runSync(cwd, repoDir)` 的 `repoDir` 参数生效：自动探测真实工作副本根
  （`svn info --show-item wc-root`）——先探测 `cwd`，失败再探测 `cwd/repoDir`，以真实根为基准执行
  update/collectChanges。修复「SVN 工作副本位于 vault 子目录」时在非工作副本位置同步失败的问题；
  cwd 本身是工作副本根时行为与旧版完全一致（探测返回 cwd，零行为变化）。
- 新增 `SvnClient.getWorkingCopyRoot(): Promise<string | null>`（svn 1.8+；非工作副本返回 null）。

### Tests
- 新增 1 个用例：工作副本位于 cwd 子目录（vault 根非 SVN）时自动以真实仓库根同步（39 用例全绿）。

## [0.1.2] - 2026-08-26

### Fixed
- `diff()` 行号解析：`parseDiffOutput` 现在解析 hunk 头（`@@ -a,b +c,d @@`）的新文件起始行号，
  不再恒从 1 累计——当 hunk 不从文件第 1 行开始时（如 frontmatter 无变更、hunk 直接从正文开始），
  `DiffLine.lineNumber` 与实际文件行号一致（消费方可正确用行号判定 frontmatter 区块）；
  多 hunk 各自重置行号，兼容省略 `,count` 的单行 hunk 头（`@@ -4 +4 @@`）。

### Tests
- 新增 3 个用例：hunk 非首行起始的行号、多 hunk 行号重置、省略 `,count` 的 hunk 头（38 用例全绿）。

## [0.1.1] - 2026-08-24

### Changed
- 移除对 Node 内置 `fs` 模块的全部依赖（Obsidian 社区审核合规）：
  - svn 二进制候选不再做文件存在性预探测——缺失二进制由 `execFile` 的 ENOENT 回退依次尝试下一候选；
  - 未版本化/新增文件的 diff 预览改为经注入的 `SvnClientOptions.fileContentReader(relativePath) => Promise<Buffer | null>` 读取，
    未配置该回调时预览抛明确错误（`diff()` 的已版本化路径不受影响）。

### Fixed
- ENOENT 诊断增强：Node `spawn` 对「cwd 无效」与「二进制缺失」返回相同的 ENOENT（无法从 error 对象区分），
  最终「未找到 svn 可执行文件」错误消息补充候选路径与当前工作副本路径提示，便于区分两类原因
  （保持零 fs 依赖与「child_process 仅剩 svn」的合规承诺，不额外探测 cwd）。

### Tests
- 新增 5 个用例：`fileContentReader` 未配置抛错 / 配置后正常返回 / 返回 null 抛读取失败、
  首个候选 ENOENT 回退下一候选成功、全部候选 ENOENT 时错误含 cwd 提示（35 用例全绿）。

## [0.1.0] - 2026-08-24

### Added
- `SvnClient` unified implementation merged from the vault-svn (`obsidian-svn`) and `ai-pm-tool`
  plugins: status/update/diff/add/delete/revert/resolve/commit + log/logRange/diffSummarize/cat.
- Windows GBK output decoding with multi-encoding heuristic and mojibake repair.
- Automatic svn binary discovery (configured path → PATH → common install locations).
- Input validation (command injection / path traversal) and `--password` masking.
- `execSvn` low-level executor (never throws), `SvnError`, `isSvnWorkingCopy`, `runSync`.
- `diffFrontmatterFields` / `collectChanges` frontmatter-aware change collection.
- `parseFrontmatter` / `extractFrontmatterBlock` simplified YAML frontmatter parsing.
- `generateSummaryWithFallback` natural-language change summary (from vault-svn's summaryService).
- Jest test suite covering parsing, decoding, validation, commit auto-add, and full sync flow.
