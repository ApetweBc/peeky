import { execFile } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs/promises";
import path from "node:path";
import { createGitEnv } from "../runtime/child-env.js";
import { envText } from "../runtime/env.js";

const execFileAsync = promisify(execFile);

export interface GitCommandResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
}

async function git(args: string[], cwd: string): Promise<GitCommandResult> {
  const hooksDir = path.resolve(envText("PEEKY_DATA_DIR") ?? "data", "git-hooks-disabled");
  await fs.mkdir(hooksDir, { recursive: true, mode: 0o700 });
  try {
    const { stdout, stderr } = await execFileAsync(
      "git",
      ["-c", `core.hooksPath=${hooksDir}`, ...args],
      {
        cwd,
        maxBuffer: 1024 * 1024,
        timeout: 30_000,
        env: { ...createGitEnv(), GIT_TERMINAL_PROMPT: "0" },
      }
    );
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & {
      stdout?: string;
      stderr?: string;
      code?: number | string;
    };
    return {
      ok: false,
      stdout: String(e.stdout ?? "").trim(),
      stderr: String(e.stderr ?? e.message ?? err).trim(),
      exitCode: typeof e.code === "number" ? e.code : null,
    };
  }
}

async function verifyWorkspaceRepository(workspaceDir: string): Promise<void> {
  const workspace = await fs.realpath(workspaceDir);
  const topLevel = await git(["rev-parse", "--show-toplevel"], workspaceDir);
  if (!topLevel.ok || !topLevel.stdout) {
    throw new Error("Workspace is not a Git repository");
  }
  const repository = await fs.realpath(topLevel.stdout);
  if (repository !== workspace) {
    throw new Error("Git repository root does not match the project workspace");
  }
}

export async function ensureGitRepo(workspaceDir: string): Promise<void> {
  await fs.mkdir(workspaceDir, { recursive: true });
  const inside = await git(["rev-parse", "--is-inside-work-tree"], workspaceDir);
  if (!inside.ok) {
    const init = await git(["init"], workspaceDir);
    if (!init.ok) throw new Error(init.stderr || "Failed to initialize git repository");
  }
  await verifyWorkspaceRepository(workspaceDir);
  const name = await git(["config", "user.name"], workspaceDir);
  if (!name.ok || !name.stdout) await git(["config", "user.name", "Peeky"], workspaceDir);
  const email = await git(["config", "user.email"], workspaceDir);
  if (!email.ok || !email.stdout) await git(["config", "user.email", "peeky@local"], workspaceDir);
}

async function hasHeadCommit(workspaceDir: string): Promise<boolean> {
  const result = await git(["rev-parse", "--verify", "HEAD"], workspaceDir);
  return result.ok;
}

export async function getCurrentBranch(workspaceDir: string): Promise<string | null> {
  const result = await git(["branch", "--show-current"], workspaceDir);
  return result.ok && result.stdout ? result.stdout : null;
}

export async function createJobBranch(
  workspaceDir: string,
  projectName: string,
  mode: "build" | "continue" | "reply"
): Promise<string | null> {
  await ensureGitRepo(workspaceDir);
  const safeProject = projectName.replace(/[^a-zA-Z0-9-_]/g, "-").toLowerCase();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const branch = `peeky/${mode}/${safeProject}/${stamp}`.slice(0, 120);
  if (!(await hasHeadCommit(workspaceDir))) {
    await git(["add", "-A", "--", "."], workspaceDir);
    const commit = await git(
      ["commit", "--allow-empty", "-m", `chore: initialize ${safeProject}`],
      workspaceDir
    );
    if (!commit.ok) throw new Error(commit.stderr || "Failed to create initial commit");
  }
  const checkout = await git(["checkout", "-b", branch], workspaceDir);
  if (!checkout.ok) throw new Error(checkout.stderr || "Failed to create job branch");
  return branch;
}

export async function getGitDiffSummary(workspaceDir: string): Promise<string> {
  await ensureGitRepo(workspaceDir);
  const branch = await getCurrentBranch(workspaceDir);
  const status = await git(["status", "--short"], workspaceDir);
  const diffStat = await git(["diff", "--stat"], workspaceDir);
  const stagedStat = await git(["diff", "--cached", "--stat"], workspaceDir);
  const lines = [
    `Branch: ${branch ?? "(detached)"}`,
    status.stdout ? `Changes:\n${status.stdout}` : "Changes: clean",
  ];
  if (stagedStat.stdout) lines.push(`Staged:\n${stagedStat.stdout}`);
  if (diffStat.stdout) lines.push(`Unstaged:\n${diffStat.stdout}`);
  const text = lines.join("\n\n");
  return text.length > 3500 ? `${text.slice(0, 3500)}\n…truncated` : text;
}

export async function commitAllChanges(
  workspaceDir: string,
  message: string
): Promise<GitCommandResult & { committed: boolean }> {
  await ensureGitRepo(workspaceDir);
  const add = await git(["add", "-A", "--", "."], workspaceDir);
  if (!add.ok) return { ...add, committed: false };
  const status = await git(["status", "--porcelain"], workspaceDir);
  if (!status.stdout) {
    return { ok: true, stdout: "Nothing to commit.", stderr: "", exitCode: 0, committed: false };
  }
  const commit = await git(["commit", "-m", message], workspaceDir);
  return { ...commit, committed: commit.ok };
}

export async function rollbackChanges(workspaceDir: string): Promise<GitCommandResult> {
  try {
    await verifyWorkspaceRepository(workspaceDir);
  } catch (err) {
    return {
      ok: false,
      stdout: "",
      stderr: err instanceof Error ? err.message : String(err),
      exitCode: 1,
    };
  }
  const head = await git(["rev-parse", "--verify", "HEAD"], workspaceDir);
  if (!head.ok) {
    return { ok: false, stdout: "", stderr: "Repository has no HEAD commit to roll back to", exitCode: 1 };
  }
  const reset = await git(["reset", "--hard", "HEAD"], workspaceDir);
  if (!reset.ok) return reset;
  const clean = await git(["clean", "-fd", "--", "."], workspaceDir);
  if (!clean.ok) return clean;
  const status = await git(["status", "--short"], workspaceDir);
  return {
    ok: true,
    stdout: status.stdout ? `Remaining:\n${status.stdout}` : "Workspace rolled back to HEAD.",
    stderr: "",
    exitCode: 0,
  };
}

export async function createPullRequest(
  workspaceDir: string,
  title?: string
): Promise<GitCommandResult> {
  await ensureGitRepo(workspaceDir);
  const branch = await getCurrentBranch(workspaceDir);
  if (!branch) return { ok: false, stdout: "", stderr: "No current branch", exitCode: 1 };
  const push = await git(["push", "-u", "origin", branch], workspaceDir);
  if (!push.ok) return push;
  try {
    const args = ["pr", "create", "--fill"];
    if (title) args.splice(2, 1, "--title", title, "--body", title);
    const { stdout, stderr } = await execFileAsync("gh", args, {
      cwd: workspaceDir,
      maxBuffer: 1024 * 1024,
      timeout: 30_000,
      env: { ...createGitEnv(true), GIT_TERMINAL_PROMPT: "0" },
    });
    return { ok: true, stdout: stdout.trim(), stderr: stderr.trim(), exitCode: 0 };
  } catch (err) {
    const e = err as NodeJS.ErrnoException & { stdout?: string; stderr?: string; code?: number | string };
    return {
      ok: false,
      stdout: String(e.stdout ?? "").trim(),
      stderr: String(e.stderr ?? e.message ?? err).trim(),
      exitCode: typeof e.code === "number" ? e.code : null,
    };
  }
}
