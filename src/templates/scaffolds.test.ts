import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

import {
  materializeProjectTemplate,
  materializeResolvedProjectTemplate,
  parseGitTemplateUrl,
  resolveProjectTemplate,
} from "./scaffolds.js";
import { stopTrackedProjectJob } from "../jobs/process-registry.js";

const execFileAsync = promisify(execFile);

async function temporaryDirectory(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "peeky-scaffold-test-"));
}

async function createGitFixture(includeSymlink = false): Promise<string> {
  const directory = await temporaryDirectory();
  await fs.writeFile(path.join(directory, "README.md"), "# Fixture scaffold\n");
  await fs.writeFile(path.join(directory, "app.ts"), "export const ready = true;\n");
  if (includeSymlink) await fs.symlink("app.ts", path.join(directory, "linked-app.ts"));
  await execFileAsync("git", ["init"], { cwd: directory });
  await execFileAsync("git", ["config", "user.name", "Peeky Tests"], { cwd: directory });
  await execFileAsync("git", ["config", "user.email", "tests@peeky.local"], { cwd: directory });
  await execFileAsync("git", ["add", "-A"], { cwd: directory });
  await execFileAsync("git", ["commit", "-m", "fixture"], { cwd: directory });
  return directory;
}

test("resolves built-in and curated templates", () => {
  assert.deepEqual(resolveProjectTemplate("REACT"), {
    kind: "prompt",
    id: "react",
    label: "React + TypeScript",
  });
  const next = resolveProjectTemplate("nextjs");
  assert.equal(next?.kind, "cli");
  assert.equal(next.id, "nextjs");
  const fastapi = resolveProjectTemplate("fastapi");
  assert.deepEqual(fastapi, {
    kind: "git",
    id: "fastapi",
    label: "Full Stack FastAPI",
    url: "https://github.com/fastapi/full-stack-fastapi-template",
  });
});

test("constructs curated scaffold commands", () => {
  const expectations = new Map([
    ["nextjs", "npx"],
    ["expo", "npx"],
    ["django", "django-admin"],
    ["rails", "rails"],
    ["laravel", "laravel"],
    ["vite:react-ts", "npm"],
    ["vite:vue-ts", "npm"],
  ]);
  for (const [id, command] of expectations) {
    const template = resolveProjectTemplate(id);
    assert.equal(template?.kind, "cli", id);
    if (template?.kind !== "cli") continue;
    assert.equal(template.definition.command, command);
    assert.ok(template.definition.args("/tmp/project").includes("/tmp/project"), id);
  }
  const vite = resolveProjectTemplate("vite:vue-ts");
  assert.equal(vite?.kind, "cli");
  if (vite?.kind === "cli") assert.ok(vite.definition.args("project").includes("vue-ts"));
});

test("validates and canonicalizes Git template URLs", () => {
  assert.equal(
    parseGitTemplateUrl("https://GitHub.com/ExampleOrg/MyStarter/"),
    "https://github.com/ExampleOrg/MyStarter"
  );
  assert.equal(
    resolveProjectTemplate("https://gitlab.com/example/starter.git")?.kind,
    "git"
  );
  for (const url of [
    "http://github.com/example/starter",
    "file:///tmp/starter",
    "git@github.com:example/starter.git",
    "https://user:token@github.com/example/starter",
    "https://github.com/example/starter/tree/main",
    "https://github.com/example/starter?token=secret",
    "https://localhost/example/starter",
    "https://example.com/example/starter",
  ]) {
    assert.equal(parseGitTemplateUrl(url), null, url);
  }
  assert.equal(resolveProjectTemplate("vite:unknown"), null);
});

test("materializes a local Git fixture without copying Git metadata", async () => {
  const source = await createGitFixture();
  const parent = await temporaryDirectory();
  const workspace = path.join(parent, "workspace");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "opencode.json"), "old");
  try {
    await materializeResolvedProjectTemplate(
      { kind: "git", id: "fixture", label: "Fixture", url: source },
      workspace
    );
    assert.equal(await fs.readFile(path.join(workspace, "README.md"), "utf8"), "# Fixture scaffold\n");
    await assert.rejects(fs.access(path.join(workspace, ".git")));
    await assert.rejects(fs.access(path.join(workspace, "opencode.json")));
  } finally {
    await fs.rm(source, { recursive: true, force: true });
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("rejects symlinks in Git scaffolds", async () => {
  const source = await createGitFixture(true);
  const parent = await temporaryDirectory();
  try {
    await assert.rejects(
      materializeResolvedProjectTemplate(
        { kind: "git", id: "fixture", label: "Fixture", url: source },
        path.join(parent, "workspace")
      ),
      /symbolic links/
    );
  } finally {
    await fs.rm(source, { recursive: true, force: true });
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("refuses to overwrite non-empty workspaces", async () => {
  const parent = await temporaryDirectory();
  const workspace = path.join(parent, "workspace");
  await fs.mkdir(workspace);
  await fs.writeFile(path.join(workspace, "existing.txt"), "keep");
  try {
    await assert.rejects(
      materializeResolvedProjectTemplate(
        { kind: "git", id: "fixture", label: "Fixture", url: "/unused" },
        workspace
      ),
      /non-empty project/
    );
    assert.equal(await fs.readFile(path.join(workspace, "existing.txt"), "utf8"), "keep");
    await materializeProjectTemplate("react", workspace);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("reports missing scaffold commands", async () => {
  const parent = await temporaryDirectory();
  try {
    await assert.rejects(
      materializeResolvedProjectTemplate(
        {
          kind: "cli",
          id: "missing",
          label: "Missing",
          definition: {
            id: "missing",
            label: "Missing",
            command: "peeky-command-that-does-not-exist",
            args: () => [],
          },
        },
        path.join(parent, "workspace")
      ),
      /Required command/
    );
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("preserves CLI symlinks and hides Peeky secrets from scaffold processes", async () => {
  const parent = await temporaryDirectory();
  const workspace = path.join(parent, "workspace");
  const previousToken = process.env.TELEGRAM_BOT_TOKEN;
  process.env.TELEGRAM_BOT_TOKEN = "secret-that-must-not-leak";
  const script = [
    "const fs = require('node:fs');",
    "const dest = process.argv[1];",
    "fs.mkdirSync(dest, { recursive: true });",
    "fs.writeFileSync(dest + '/app.ts', 'ready');",
    "fs.symlinkSync('app.ts', dest + '/linked-app.ts');",
    "fs.writeFileSync(dest + '/token.txt', String(process.env.TELEGRAM_BOT_TOKEN));",
  ].join(" ");
  try {
    await materializeResolvedProjectTemplate(
      {
        kind: "cli",
        id: "fixture",
        label: "Fixture",
        definition: {
          id: "fixture",
          label: "Fixture",
          command: process.execPath,
          args: (destination) => ["-e", script, destination],
        },
      },
      workspace
    );
    assert.equal(await fs.readlink(path.join(workspace, "linked-app.ts")), "app.ts");
    assert.equal(await fs.readFile(path.join(workspace, "token.txt"), "utf8"), "undefined");
  } finally {
    if (previousToken === undefined) delete process.env.TELEGRAM_BOT_TOKEN;
    else process.env.TELEGRAM_BOT_TOKEN = previousToken;
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("cancels running scaffold processes by project", async () => {
  const parent = await temporaryDirectory();
  const projectName = `cancel-${Date.now()}`;
  try {
    const promise = materializeResolvedProjectTemplate(
      {
        kind: "cli",
        id: "slow",
        label: "Slow",
        definition: {
          id: "slow",
          label: "Slow",
          command: process.execPath,
          args: () => [
            "-e",
            "process.on('SIGTERM', () => process.exit(0)); setTimeout(() => {}, 10000)",
          ],
        },
      },
      path.join(parent, "workspace"),
      undefined,
      projectName
    );
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.equal(stopTrackedProjectJob(projectName), true);
    await assert.rejects(promise, /cancelled/);
  } finally {
    await fs.rm(parent, { recursive: true, force: true });
  }
});

test("terminates scaffolds that exceed their timeout", async () => {
  const parent = await temporaryDirectory();
  const previous = process.env.PEEKY_SCAFFOLD_TIMEOUT_MS;
  process.env.PEEKY_SCAFFOLD_TIMEOUT_MS = "1000";
  try {
    await assert.rejects(
      materializeResolvedProjectTemplate(
        {
          kind: "cli",
          id: "slow",
          label: "Slow",
          definition: {
            id: "slow",
            label: "Slow",
            command: process.execPath,
            args: () => ["-e", "setTimeout(() => {}, 10000)"],
          },
        },
        path.join(parent, "workspace")
      ),
      /timed out/
    );
  } finally {
    if (previous === undefined) delete process.env.PEEKY_SCAFFOLD_TIMEOUT_MS;
    else process.env.PEEKY_SCAFFOLD_TIMEOUT_MS = previous;
    await fs.rm(parent, { recursive: true, force: true });
  }
});
