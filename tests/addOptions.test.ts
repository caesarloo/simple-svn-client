/**
 * v0.3.0 新增能力的用例：
 * - 错误分类把「路径找不到」与「不是工作副本」分开（errors.ts）
 * - add 的三个 Windows 中文环境开关（--parents / --no-auto-props / splitByDirectory）
 * - removeProperties（清掉 svn 内容探测写入的二进制属性）
 * - 候选回退：原生 svn 无法寻址中文路径时自动换下一个候选
 *
 * 全部基于 mock 的 execFile，不依赖本机是否安装 svn。
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { SvnClient, classifySvnError, clearBinaryCandidatesCache, isAddressingFailure } from "../src/index";

jest.mock("node:child_process", () => {
  const { promisify } = jest.requireActual("node:util") as typeof import("node:util");
  const execFile = jest.fn();
  // 与真实 child_process.execFile 同一契约：promisify 后 resolve {stdout, stderr}
  (execFile as unknown as { [promisify.custom]: unknown })[promisify.custom] = function (
    file: string,
    args: string[],
    options: unknown
  ): Promise<{ stdout: Buffer; stderr: Buffer }> {
    return new Promise((resolve, reject) => {
      (execFile as unknown as jest.Mock)(file, args, options, (err: Error | null, stdout: Buffer, stderr: Buffer) => {
        if (err) {
          reject(err);
          return;
        }
        resolve({ stdout, stderr });
      });
    });
  };
  return { execFile };
});

const mockExecFile = execFile as unknown as jest.Mock;

interface ExecCall {
  bin: string;
  args: string[];
  cwd: string;
}

type Route = { stdout?: string; stderr?: string; code?: number } | null;

/** 按 (bin, args, cwd) 分发；返回 null 视为未预期的调用（以失败回调，测试断言会暴露） */
function mockRouted(handler: (bin: string, args: string[], cwd: string) => Route): ExecCall[] {
  const calls: ExecCall[] = [];
  mockExecFile.mockImplementation(
    (
      bin: string,
      args: string[],
      options: { cwd?: string },
      cb: (err: Error | null, stdout: Buffer, stderr: Buffer) => void
    ) => {
      if (bin === "where" || bin === "which") {
        cb(null, Buffer.from(""), Buffer.from(""));
        return;
      }
      const cwd = options?.cwd ?? "";
      calls.push({ bin, args, cwd });
      const route = handler(bin, args, cwd);
      if (!route) {
        const err = new Error(`unexpected svn args: ${args.join(" ")}`) as Error & { code?: number; stderr?: Buffer };
        err.code = 1;
        err.stderr = Buffer.from("unexpected");
        cb(err, Buffer.from(""), err.stderr);
        return;
      }
      if (route.code && route.code !== 0) {
        const err = new Error(`Command failed: svn ${args.join(" ")}`) as Error & { code?: number; stderr?: Buffer };
        err.code = route.code;
        err.stderr = Buffer.from(route.stderr ?? "", "utf8");
        cb(err, Buffer.from(""), err.stderr);
        return;
      }
      cb(null, Buffer.from(route.stdout ?? "", "utf8"), Buffer.from(route.stderr ?? "", "utf8"));
    }
  );
  return calls;
}

beforeEach(() => {
  mockExecFile.mockReset();
  clearBinaryCandidatesCache();
});

describe("classifySvnError：寻址失败不再被报成「不是工作副本」", () => {
  test("E155010 → pathNotFound", () => {
    expect(classifySvnError({ stderr: "svn: E155010: The node 'X' was not found." })).toBe("pathNotFound");
  });

  test("W155010（原生 svn 对非 ASCII 路径参数的典型表现）→ pathNotFound", () => {
    expect(classifySvnError({ stderr: "svn: warning: W155010: The node 'X' was not found." })).toBe("pathNotFound");
  });

  test("E155007 → notWorkingCopy（仍然是「不是工作副本」）", () => {
    expect(classifySvnError({ stderr: "svn: E155007: 'C:\\x' is not a working copy" })).toBe("notWorkingCopy");
  });

  test("未纳入版本控制 → notVersioned（可自愈，与路径不存在分开）", () => {
    expect(classifySvnError({ stderr: "svn: E200005: 'a.md' is not under version control" })).toBe("notVersioned");
  });

  test("E200009 Illegal target → pathNotFound", () => {
    expect(
      classifySvnError({ stderr: "svn: E200009: Illegal target for the requested operation" })
    ).toBe("pathNotFound");
  });

  test("E200009 的其他原因（如已受控）不误判成 pathNotFound", () => {
    expect(
      classifySvnError({ stderr: "svn: E200009: Could not add all targets because some targets are already versioned" })
    ).toBe("unknown");
  });
});

describe("isAddressingFailure：只认寻址类错误码", () => {
  test("W155010／E155010／Illegal target 命中", () => {
    expect(isAddressingFailure("svn: warning: W155010: The node 'x' was not found.")).toBe(true);
    expect(isAddressingFailure("svn: E155010: The node 'x' was not found.")).toBe(true);
    expect(isAddressingFailure("svn: E200009: Illegal target for the requested operation")).toBe(true);
  });

  test("普通失败不命中", () => {
    expect(isAddressingFailure("svn: E155007: 'C:\\x' is not a working copy")).toBe(false);
    expect(isAddressingFailure("svn: E170001: Authentication failed")).toBe(false);
  });
});

describe("SvnClient.add 的 Windows 中文环境开关", () => {
  test("默认行为不变：不带任何额外开关", async () => {
    const calls = mockRouted(() => ({ stdout: "A         a.md\n" }));
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });
    await client.add(["a.md"]);
    const addCall = calls.find((c) => c.args[0] === "add");
    expect(addCall?.args).toEqual(["add", "a.md", "--non-interactive"]);
    expect(addCall?.cwd).toBe("C:\\wc");
  });

  test("parents / noAutoProps 映射为 --parents 与 --no-auto-props", async () => {
    const calls = mockRouted(() => ({ stdout: "" }));
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });
    await client.add(["工作周报/2026-12-08.md"], { parents: true, noAutoProps: true });
    const addCall = calls.find((c) => c.args[0] === "add");
    expect(addCall?.args).toContain("--parents");
    expect(addCall?.args).toContain("--no-auto-props");
  });

  test("splitByDirectory：cwd 切到文件所在目录、参数只传文件名", async () => {
    const calls = mockRouted(() => ({ stdout: "A         x\n" }));
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });
    await client.add(["工作周报/2026-12-08.md", "工作周报/2026-12-01.md", "notes/a.md"], {
      splitByDirectory: true,
    });

    const addCalls = calls.filter((c) => c.args[0] === "add");
    expect(addCalls).toHaveLength(2); // 两个目录 → 两次调用

    const weekly = addCalls.find((c) => c.args.includes("2026-12-08.md"));
    expect(weekly).toBeDefined();
    expect(weekly?.cwd.endsWith("工作周报")).toBe(true);
    // 中文目录名只出现在 cwd 里，参数里不再有路径分隔符
    expect(weekly?.args).not.toContain("工作周报/2026-12-08.md");
    expect(weekly?.args.some((a) => a.includes("/"))).toBe(false);

    const notes = addCalls.find((c) => c.args.includes("a.md"));
    expect(notes?.cwd.endsWith("notes")).toBe(true);
  });
});

describe("SvnClient.removeProperties：清掉内容探测写入的二进制属性", () => {
  test("逐属性 propdel，属性不存在不抛错", async () => {
    const calls = mockRouted((_bin, args) => {
      if (args[0] !== "propdel") {
        return null;
      }
      if (args[1] === "svn:mime-type") {
        return { stdout: "" };
      }
      return { code: 1, stderr: "svn: warning: W200017: Property 'svn:executable' not found on 'a.md'" };
    });
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });

    await expect(client.removeProperties(["a.md"], ["svn:mime-type", "svn:executable"])).resolves.toBeUndefined();
    const propdels = calls.filter((c) => c.args[0] === "propdel").map((c) => c.args[1]);
    expect(new Set(propdels)).toEqual(new Set(["svn:mime-type", "svn:executable"]));
  });

  test("非法属性名被拒绝（不让它进命令行参数）", async () => {
    mockRouted(() => ({ stdout: "" }));
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });
    await expect(client.removeProperties(["a.md"], ["-r"])).rejects.toThrow("属性名非法");
  });
});

describe("候选回退：原生 svn 无法寻址时换下一个候选", () => {
  test("裸名 svn 报 W155010，随后候选成功即返回成功", async () => {
    const calls = mockRouted((bin) => {
      if (bin === "svn") {
        return {
          code: 1,
          stderr:
            "svn: warning: W155010: The node 'C:\\wc\\工作周报\\2026-12-08.md' was not found.\n" +
            "svn: E200009: Could not add all targets because some targets don't exist",
        };
      }
      return { stdout: "A         工作周报/2026-12-08.md\n" };
    });
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });

    const output = await client.add(["工作周报/2026-12-08.md"]);

    expect(output).toContain("A");
    expect(calls[0].bin).toBe("svn");
    expect(calls.length).toBeGreaterThan(1); // 确实换过候选
  });

  test("所有候选都失败时，抛出的仍是 svn 的真实报错", async () => {
    mockRouted(() => ({
      code: 1,
      stderr: "svn: warning: W155010: The node 'x' was not found.",
    }));
    const client = new SvnClient("C:\\wc", { svnBinaryPath: "svn" });

    await expect(client.add(["x.md"])).rejects.toThrow(/W155010/);
  });
});
