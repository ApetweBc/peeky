import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ensureProjectWorkspace, writeManagedFileAtomic } from "./workspace.js";
import { normalizeProjectName, requireProjectName } from "./project-name.js";

async function fixture(): Promise<string> {
  return fs.mkdtemp(path.join(os.tmpdir(), "peeky-workspace-test-"));
}

test("project names are canonical and length limited", () => {
  assert.equal(normalizeProjectName(" My App "), "my-app");
  assert.equal(requireProjectName("Foo"), "foo");
  assert.throws(() => requireProjectName("x".repeat(81)), /80 characters/);
  assert.throws(() => requireProjectName("---"), /letters or numbers/);
});

test("rejects a symlinked project workspace", async () => {
  const directory = await fixture();
  const base = path.join(directory, "projects");
  const outside = path.join(directory, "outside");
  await fs.mkdir(base, { recursive: true });
  await fs.mkdir(outside);
  await fs.symlink(outside, path.join(base, "project"));
  try {
    await assert.rejects(ensureProjectWorkspace("project", base), /symbolic link|outside/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("blank project path settings fall back to the home default", async () => {
  const directory = await fixture();
  const previousHome = process.env.HOME;
  const previousProjects = process.env.PEEKY_PROJECTS_DIR;
  process.env.HOME = directory;
  process.env.PEEKY_PROJECTS_DIR = "";
  try {
    const workspace = await ensureProjectWorkspace("demo");
    const expected = path.join(await fs.realpath(directory), "projects", "demo");
    assert.equal(workspace, expected);
  } finally {
    if (previousHome === undefined) delete process.env.HOME;
    else process.env.HOME = previousHome;
    if (previousProjects === undefined) delete process.env.PEEKY_PROJECTS_DIR;
    else process.env.PEEKY_PROJECTS_DIR = previousProjects;
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("atomic managed writes do not follow symlinks", async () => {
  const directory = await fixture();
  const target = path.join(directory, "target.txt");
  const managed = path.join(directory, "opencode.json");
  await fs.writeFile(target, "preserve");
  await fs.symlink(target, managed);
  try {
    await assert.rejects(writeManagedFileAtomic(managed, "replace"), /unsafe managed file/);
    assert.equal(await fs.readFile(target, "utf8"), "preserve");
    await fs.rm(managed);
    await writeManagedFileAtomic(managed, "replace");
    assert.equal(await fs.readFile(managed, "utf8"), "replace");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
