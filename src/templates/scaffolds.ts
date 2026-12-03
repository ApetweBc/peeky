import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { PROJECT_TEMPLATES } from "./project-templates.js";
import {
  terminateChild,
  trackActiveChild,
  wasChildCancelled,
} from "../jobs/process-registry.js";

export interface CliScaffold {
  id: string;
  label: string;
  command: string;
  args: (destination: string) => string[];
}

export type ResolvedProjectTemplate =
  | { kind: "prompt"; id: string; label: string }
  | { kind: "cli"; id: string; label: string; definition: CliScaffold }
  | { kind: "git"; id: string; label: string; url: string };

const VITE_VARIANTS = [
  "vanilla",
  "vanilla-ts",
  "vue",
  "vue-ts",
  "react",
  "react-ts",
  "preact",
  "preact-ts",
  "lit",
  "lit-ts",
  "svelte",
  "svelte-ts",
  "solid",
  "solid-ts",
  "qwik",
  "qwik-ts",
] as const;

const CLI_SCAFFOLDS: CliScaffold[] = [
  {
    id: "nextjs",
    label: "Next.js",
    command: "npx",
    args: (destination) => ["create-next-app@latest", destination, "--yes"],
  },
  {
    id: "expo",
    label: "React Native Expo",
    command: "npx",
    args: (destination) => ["create-expo-app@latest", destination, "--yes"],
  },
  {
    id: "django",
    label: "Django",
    command: "django-admin",
    args: (destination) => ["startproject", "config", destination],
  },
  {
    id: "rails",
    label: "Ruby on Rails",
    command: "rails",
    args: (destination) => ["new", destination, "--skip-git"],
  },
  {
    id: "laravel",
    label: "Laravel",
    command: "laravel",
    args: (destination) => ["new", destination, "--php", "--no-interaction"],
  },
];

const GIT_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org"]);
const FASTAPI_REPOSITORY = "https://github.com/fastapi/full-stack-fastapi-template";
const PEEKY_WORKSPACE_FILES = new Set(["opencode.json", "opencode-run.jsonl"]);

export function listScaffoldIds(): string[] {
  return [
    ...CLI_SCAFFOLDS.map((scaffold) => scaffold.id),
    ...VITE_VARIANTS.map((variant) => `vite:${variant}`),
    "fastapi",
  ];
}

export function parseGitTemplateUrl(raw: string): string | null {
  try {
    const url = new URL(raw.trim());
    const hostname = url.hostname.toLowerCase().replace(/^www\./, "");
    const pathname = url.pathname.replace(/\/+$/, "");
    const segments = pathname.split("/").filter(Boolean);
    if (
      url.protocol !== "https:" ||
      !GIT_HOSTS.has(hostname) ||
      url.username ||
      url.password ||
      (url.port && url.port !== "443") ||
      url.search ||
      url.hash ||
      segments.length !== 2 ||
      segments.some((segment) => !segment || segment === "." || segment === "..")
    ) {
      return null;
    }
    return `https://${hostname}${pathname}`;
  } catch {
    return null;
  }
}

export function resolveProjectTemplate(raw: string): ResolvedProjectTemplate | null {
  const value = raw.trim();
  const normalized = value.toLowerCase();
  const prompt = PROJECT_TEMPLATES.find((template) => template.id === normalized);
  if (prompt) return { kind: "prompt", id: prompt.id, label: prompt.label };

  const cli = CLI_SCAFFOLDS.find((scaffold) => scaffold.id === normalized);
  if (cli) return { kind: "cli", id: cli.id, label: cli.label, definition: cli };

  if (normalized.startsWith("vite:")) {
    const variant = normalized.slice("vite:".length);
    if ((VITE_VARIANTS as readonly string[]).includes(variant)) {
      const definition: CliScaffold = {
        id: `vite:${variant}`,
        label: `Vite ${variant}`,
        command: "npm",
        args: (destination) => [
          "create",
          "vite@latest",
          destination,
          "--",
          "--template",
          variant,
          "--no-interactive",
        ],
      };
      return { kind: "cli", id: definition.id, label: definition.label, definition };
    }
  }

  if (normalized === "fastapi") {
    return {
      kind: "git",
      id: "fastapi",
      label: "Full Stack FastAPI",
      url: FASTAPI_REPOSITORY,
    };
  }

  const url = parseGitTemplateUrl(value);
  return url ? { kind: "git", id: url, label: "Git repository", url } : null;
}

function scaffoldTimeoutMs(): number {
  const configured = Number(process.env.PEEKY_SCAFFOLD_TIMEOUT_MS ?? 300_000);
  return Number.isFinite(configured) && configured >= 1000 ? configured : 300_000;
}

function scaffoldEnvironment(): NodeJS.ProcessEnv {
  const allowed = [
    "PATH",
    "HOME",
    "USER",
    "LOGNAME",
    "SHELL",
    "TMPDIR",
    "TMP",
    "TEMP",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TERM",
    "PYENV_ROOT",
    "RBENV_ROOT",
    "ASDF_DATA_DIR",
    "MISE_DATA_DIR",
    "VOLTA_HOME",
    "NVM_DIR",
    "COMPOSER_HOME",
    "SystemRoot",
    "WINDIR",
    "COMSPEC",
    "PATHEXT",
  ];
  const env: NodeJS.ProcessEnv = { CI: "1", GIT_TERMINAL_PROMPT: "0" };
  for (const key of allowed) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

async function runScaffoldCommand(
  command: string,
  args: string[],
  label: string,
  onProgress?: (message: string) => void,
  projectName?: string
): Promise<void> {
  onProgress?.(`Preparing ${label} scaffold...`);
  await new Promise<void>((resolve, reject) => {
    let output = "";
    let timedOut = false;
    let settled = false;
    let forceTimer: ReturnType<typeof setTimeout> | undefined;
    const child = spawn(command, args, {
      shell: false,
      detached: process.platform !== "win32",
      stdio: ["ignore", "pipe", "pipe"],
      env: scaffoldEnvironment(),
    });
    const untrack = projectName ? trackActiveChild(projectName, child) : undefined;
    const timer = setTimeout(() => {
      timedOut = true;
      terminateChild(child, "SIGTERM");
      forceTimer = setTimeout(() => terminateChild(child, "SIGKILL"), 2000);
    }, scaffoldTimeoutMs());
    const cleanup = () => {
      clearTimeout(timer);
      if (forceTimer) clearTimeout(forceTimer);
      untrack?.();
    };
    const append = (chunk: Buffer) => {
      output = `${output}${chunk.toString()}`.slice(-4000);
    };
    child.stdout.on("data", append);
    child.stderr.on("data", append);
    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      const code = (err as NodeJS.ErrnoException).code;
      reject(
        new Error(
          code === "ENOENT"
            ? `Required command "${command}" is not installed or is not on PATH.`
            : `${label} scaffold failed: ${err.message}`
        )
      );
    });
    child.on("close", (code, signal) => {
      if (settled) return;
      settled = true;
      if (timedOut) {
        terminateChild(child, "SIGKILL");
        cleanup();
        reject(new Error(`${label} scaffold timed out.`));
        return;
      }
      if (wasChildCancelled(child)) {
        cleanup();
        reject(new Error(`${label} scaffold was cancelled.`));
        return;
      }
      if (code !== 0) terminateChild(child, "SIGKILL");
      cleanup();
      if (code === 0) {
        resolve();
        return;
      }
      reject(
        new Error(
          signal
            ? `${label} scaffold terminated by ${signal}.`
            : `${label} scaffold failed${output.trim() ? `:\n${output.trim()}` : ` with exit code ${code}.`}`
        )
      );
    });
  });
}

async function assertWorkspaceAvailable(workspaceDir: string): Promise<void> {
  await fs.mkdir(workspaceDir, { recursive: true });
  const entries = await fs.readdir(workspaceDir);
  const conflicting = entries.filter((entry) => !PEEKY_WORKSPACE_FILES.has(entry));
  if (conflicting.length > 0) {
    throw new Error(
      "Cannot apply a scaffold to a non-empty project. Choose a new project name or use /continue."
    );
  }
}

async function assertNoSymlinks(directory: string): Promise<void> {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    if (entry.isSymbolicLink()) {
      throw new Error("Git scaffold contains symbolic links, which are not supported.");
    }
    if (entry.isDirectory()) await assertNoSymlinks(path.join(directory, entry.name));
  }
}

async function copyScaffold(sourceDir: string, workspaceDir: string): Promise<void> {
  const entries = await fs.readdir(sourceDir);
  if (entries.filter((entry) => entry !== ".git").length === 0) {
    throw new Error("Scaffold did not generate any project files.");
  }
  for (const entry of PEEKY_WORKSPACE_FILES) {
    await fs.rm(path.join(workspaceDir, entry), { force: true });
  }
  for (const entry of entries) {
    if (entry === ".git") continue;
    await fs.cp(path.join(sourceDir, entry), path.join(workspaceDir, entry), {
      recursive: true,
      force: false,
      errorOnExist: true,
      verbatimSymlinks: true,
      filter: (source) => path.basename(source) !== ".git",
    });
  }
}

export async function materializeResolvedProjectTemplate(
  template: ResolvedProjectTemplate,
  workspaceDir: string,
  onProgress?: (message: string) => void,
  projectName?: string
): Promise<void> {
  if (template.kind === "prompt") return;
  await assertWorkspaceAvailable(workspaceDir);
  const temporaryDir = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-scaffold-"));
  const sourceDir = path.join(temporaryDir, "project");
  try {
    if (template.kind === "git") {
      onProgress?.(`Cloning ${template.label} scaffold...`);
      await runScaffoldCommand(
        "git",
        ["clone", "--depth", "1", "--", template.url, sourceDir],
        template.label,
        onProgress,
        projectName
      );
      await assertNoSymlinks(sourceDir);
    } else {
      await runScaffoldCommand(
        template.definition.command,
        template.definition.args(sourceDir),
        template.label,
        onProgress,
        projectName
      );
    }
    await copyScaffold(sourceDir, workspaceDir);
    onProgress?.(`${template.label} scaffold ready.`);
  } finally {
    await fs.rm(temporaryDir, { recursive: true, force: true });
  }
}

export async function materializeProjectTemplate(
  rawTemplate: string,
  workspaceDir: string,
  onProgress?: (message: string) => void,
  projectName?: string
): Promise<void> {
  const template = resolveProjectTemplate(rawTemplate);
  if (!template) throw new Error(`Unknown project template "${rawTemplate}".`);
  await materializeResolvedProjectTemplate(template, workspaceDir, onProgress, projectName);
}
