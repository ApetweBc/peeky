import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  startSleepProtection,
  stopSleepProtection,
} from "./sleep-prevention.js";
import { createJobBranch } from "../git/workflow.js";
import { materializeProjectTemplate } from "../templates/scaffolds.js";
import {
  stopTrackedJobs,
  stopTrackedProjectJob,
  terminateChild,
  trackActiveChild,
} from "./process-registry.js";
import { createChildEnv, createOpenCodeEnv } from "../runtime/child-env.js";
import { requireProjectName } from "../projects/project-name.js";
import { ensureProjectWorkspace, writeManagedFileAtomic } from "../projects/workspace.js";
import { envText } from "../runtime/env.js";

export interface RunJobInput {
  projectName: string;
  prompt: string;
  sessionId?: string;
  baseDir?: string;
  timeoutMs?: number;
  mode?: "build" | "continue" | "reply";
  model?: string;
  template?: string;
  onProgress?: (message: string) => void;
}

export interface RunJobResult {
  workspaceDir: string;
  exitCode: number | null;
  logPath: string;
  rawOutput: string;
  gitBranch: string | null;
  summary: ParsedRunSummary;
}

export interface ParsedRunSummary {
  sessionId: string | null;
  finalText: string;
  toolsUsed: string[];
  errors: string[];
}

function maxJobOutputBytes(): number {
  const configured = Number(process.env.PEEKY_MAX_JOB_OUTPUT_BYTES ?? 1_000_000);
  return Number.isInteger(configured) && configured >= 1024 ? configured : 1_000_000;
}

export async function runOpenCodeJob(input: RunJobInput): Promise<RunJobResult> {
  input = { ...input, projectName: requireProjectName(input.projectName) };
  const safeProject = input.projectName;
  const workspaceDir = await ensureProjectWorkspace(input.projectName, input.baseDir);
  const templatePath = path.resolve("opencode.json");
  const logPath = path.join(workspaceDir, "opencode-run.jsonl");
  const timeoutMs = input.timeoutMs ?? 15 * 60 * 1000;

  if (input.template && (input.mode ?? "continue") === "build") {
    await materializeProjectTemplate(
      input.template,
      workspaceDir,
      input.onProgress,
      input.projectName
    );
  }
  const openCodeConfig = await fs.readFile(templatePath, "utf8");
  await writeManagedFileAtomic(path.join(workspaceDir, "opencode.json"), openCodeConfig);

  let gitBranch: string | null = null;
  try {
    gitBranch = await createJobBranch(workspaceDir, safeProject, input.mode ?? "continue");
    if (gitBranch) input.onProgress?.(`Created git branch: ${gitBranch}`);
  } catch (err) {
    console.warn("Failed to create git branch:", err);
  }

  const stateDir = path.resolve(
    envText("PEEKY_OPENCODE_STATE_DIR") ??
      path.join(path.resolve(envText("PEEKY_DATA_DIR") ?? "data"), "opencode-state")
  );
  await fs.mkdir(stateDir, { recursive: true, mode: 0o700 });

  // Open VS Code to the target project folder without blocking the run
  const codeProcess = spawn("code", [workspaceDir], {
    detached: true,
    stdio: "ignore",
    env: createChildEnv(),
  });
  codeProcess.on("error", (err) => {
    console.error("Unable to open VS Code:", err);
  });
  codeProcess.unref();

  const args = ["run", "--auto", "--format", "json"];
  const model = input.model ?? process.env.PEEKY_OPENCODE_MODEL;
  if (model) {
    args.push("--model", model);
  }
  if (input.sessionId) {
    args.push("--session", input.sessionId);
  }
  args.push("--", input.prompt);

  return new Promise((resolve, reject) => {
    const child = spawn("opencode", args, {
      cwd: workspaceDir,
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...createOpenCodeEnv(),
        PWD: workspaceDir,
        XDG_STATE_HOME: stateDir,
      },
    });
    const untrack = trackActiveChild(input.projectName, child);
    const caffeinate = child.pid ? startSleepProtection(child.pid) : null;
    let timedOut = false;
    let outputLimitExceeded = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const timeoutTimer = setTimeout(() => {
      timedOut = true;
      terminateChild(child, "SIGTERM");
      forceTimer = setTimeout(() => terminateChild(child, "SIGKILL"), 2000);
    }, timeoutMs);

    const cleanup = () => {
      clearTimeout(timeoutTimer);
      if (forceTimer) clearTimeout(forceTimer);
      untrack();
      stopSleepProtection(caffeinate);
    };

    let rawOutput = "";
    let outputBytes = 0;
    let settled = false;

    const writeLog = async () => {
      await writeManagedFileAtomic(logPath, rawOutput);
    };

    const appendOutput = (chunk: Buffer) => {
      if (outputLimitExceeded) return;
      const remaining = Math.max(0, maxJobOutputBytes() - outputBytes);
      const accepted = Math.min(remaining, chunk.length);
      if (accepted > 0) {
        const text = chunk.subarray(0, accepted).toString();
        rawOutput += text;
        outputBytes += accepted;
        reportProgress(text, input.onProgress);
      }
      if (accepted < chunk.length) {
        outputLimitExceeded = true;
        rawOutput += "\n[Job output limit reached; process terminated]\n";
        terminateChild(child, "SIGKILL");
      }
    };

    child.stdout.on("data", appendOutput);
    child.stderr.on("data", appendOutput);

    child.on("error", async (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      rawOutput += `${err.message}\n`;
      try {
        await writeLog();
      } finally {
        reject(err);
      }
    });

    child.on("close", async (code) => {
      if (settled) return;
      settled = true;
      if (timedOut) terminateChild(child, "SIGKILL");
      cleanup();
      try {
        await writeLog();
        const summary = parseOpenCodeJsonl(rawOutput);
        if (timedOut) summary.errors.push(`Job timed out after ${timeoutMs}ms`);
        if (outputLimitExceeded) {
          summary.errors.push(`Job output exceeded ${maxJobOutputBytes()} bytes`);
        }
        resolve({
          workspaceDir,
          exitCode: code,
          logPath,
          rawOutput,
          gitBranch,
          summary,
        });
      } catch (err) {
        reject(err);
      }
    });
  });
}

function reportProgress(chunk: string, onProgress?: (message: string) => void): void {
  if (!onProgress) return;

  for (const line of chunk.split("\n")) {
    try {
      const event = JSON.parse(line.trim()) as {
        type?: string;
        part?: { tool?: string; text?: string };
      };

      if (event.type === "tool_use" && event.part?.tool) {
        onProgress(`Using tool: ${event.part.tool}`);
      } else if (event.type === "text" && event.part?.text) {
        onProgress("Writing response...");
      } else if (event.type === "error") {
        onProgress("Handling an error...");
      }
    } catch {
      // OpenCode may emit non-JSON diagnostic output.
    }
  }
}

export async function stopActiveJobs(): Promise<void> {
  await stopTrackedJobs();
}

export function stopProjectJob(projectName: string): boolean {
  return stopTrackedProjectJob(projectName);
}

export function parseOpenCodeJsonl(rawOutput: string): ParsedRunSummary {
  let sessionId: string | null = null;
  const textChunks: string[] = [];
  const toolsSet = new Set<string>();
  const errors: string[] = [];

  for (const line of rawOutput.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("{")) continue;

    try {
      const event = JSON.parse(trimmed);

      if (event.sessionID && !sessionId) {
        sessionId = event.sessionID;
      }

    if (event.type === "text" && event.part?.text) {
        const chunk = String(event.part.text).trim();
        if (chunk && textChunks[textChunks.length - 1] !== chunk) {
          textChunks.push(chunk);
        }
      } else if (event.type === "tool_use" && event.part?.tool) {
        toolsSet.add(event.part.tool);
      } else if (event.type === "error") {
        const msg =
          event.error?.data?.message ||
          event.message ||
          event.error?.name ||
          "Unknown OpenCode error";
          errors.push(msg);
      }
    } catch {
      // Ignore non-JSON stderr warnings
    }
  }

  return {
    sessionId,
    finalText: textChunks.join("\n\n").trim(),
    toolsUsed: Array.from(toolsSet),
    errors,
  };
}
