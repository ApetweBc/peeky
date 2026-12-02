import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";

import {
  startSleepProtection,
  stopSleepProtection,
} from "./sleep-prevention.js";
import { createJobBranch } from "../git/workflow.js";

export interface RunJobInput {
  projectName: string;
  prompt: string;
  sessionId?: string;
  baseDir?: string;
  timeoutMs?: number;
  mode?: "build" | "continue" | "reply";
  model?: string;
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

const activeChildren = new Set<ReturnType<typeof spawn>>();
const activeProjects = new Map<string, ReturnType<typeof spawn>>();

export async function runOpenCodeJob(input: RunJobInput): Promise<RunJobResult> {
  const safeProject = input.projectName.replace(/[^a-zA-Z0-9-_]/g, "-");
  const baseDir =
    input.baseDir ??
    path.resolve(
      process.env.PEEKY_PROJECTS_DIR ?? path.join(process.env.HOME ?? "", "projects")
    );
  const workspaceDir = path.join(baseDir, safeProject);
  const templatePath = path.resolve("opencode.json");
  const logPath = path.join(workspaceDir, "opencode-run.jsonl");
  const timeoutMs = input.timeoutMs ?? 15 * 60 * 1000;

  await fs.mkdir(workspaceDir, { recursive: true });
  await fs.copyFile(templatePath, path.join(workspaceDir, "opencode.json"));

  let gitBranch: string | null = null;
  try {
    gitBranch = await createJobBranch(workspaceDir, safeProject, input.mode ?? "continue");
    if (gitBranch) input.onProgress?.(`Created git branch: ${gitBranch}`);
  } catch (err) {
    console.warn("Failed to create git branch:", err);
  }

  const stateDir = path.resolve(
    process.env.PEEKY_OPENCODE_STATE_DIR ??
      path.join(path.resolve(process.env.PEEKY_DATA_DIR ?? "data"), "opencode-state")
  );
  await fs.mkdir(stateDir, { recursive: true });

  // Open VS Code to the target project folder without blocking the run
  const codeProcess = spawn("code", [workspaceDir], {
    detached: true,
    stdio: "ignore",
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
  args.push(input.prompt);

  return new Promise((resolve, reject) => {
    const child = spawn("opencode", args, {
      cwd: workspaceDir,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        PWD: workspaceDir,
        XDG_STATE_HOME: stateDir,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
    activeChildren.add(child);
    activeProjects.set(input.projectName, child);
    const caffeinate = child.pid ? startSleepProtection(child.pid) : null;

    const cleanup = () => {
      activeChildren.delete(child);
      if (activeProjects.get(input.projectName) === child) {
        activeProjects.delete(input.projectName);
      }
      stopSleepProtection(caffeinate);
    };

    let rawOutput = "";
    let settled = false;

    const writeLog = async () => {
      await fs.writeFile(logPath, rawOutput, "utf8");
    };

    child.stdout.on("data", (chunk) => {
      const text = chunk.toString();
      rawOutput += text;
      reportProgress(text, input.onProgress);
    });
    child.stderr.on("data", (chunk) => {
      const text = chunk.toString();
      rawOutput += text;
      reportProgress(text, input.onProgress);
    });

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
      cleanup();
      try {
        await writeLog();
        resolve({
          workspaceDir,
          exitCode: code,
          logPath,
          rawOutput,
          gitBranch,
          summary: parseOpenCodeJsonl(rawOutput),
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
  const children = [...activeChildren];
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGTERM");
    }
  }

  if (children.length === 0) return;
  await new Promise((resolve) => setTimeout(resolve, 2000));

  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      child.kill("SIGKILL");
    }
  }
}

export function stopProjectJob(projectName: string): boolean {
  const child = activeProjects.get(projectName);
  if (!child || child.exitCode !== null || child.signalCode !== null) return false;
  child.kill("SIGTERM");
  return true;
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
