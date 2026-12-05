import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { rollbackChanges } from "./workflow.js";

const execFileAsync = promisify(execFile);

test("rollback preserves a non-Git directory", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-rollback-test-"));
  process.env.PEEKY_DATA_DIR = path.join(directory, "data");
  const file = path.join(directory, "important.txt");
  await fs.writeFile(file, "preserve");
  try {
    const result = await rollbackChanges(directory);
    assert.equal(result.ok, false);
    assert.equal(await fs.readFile(file, "utf8"), "preserve");
    await assert.rejects(fs.access(path.join(directory, ".git")));
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});

test("rollback rejects an ancestor repository", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-parent-repo-test-"));
  process.env.PEEKY_DATA_DIR = path.join(directory, "data");
  const child = path.join(directory, "child");
  await fs.mkdir(child);
  await fs.writeFile(path.join(directory, "README.md"), "parent");
  await fs.writeFile(path.join(child, "important.txt"), "preserve");
  await execFileAsync("git", ["init"], { cwd: directory });
  await execFileAsync("git", ["config", "user.name", "Peeky Tests"], { cwd: directory });
  await execFileAsync("git", ["config", "user.email", "tests@peeky.local"], { cwd: directory });
  await execFileAsync("git", ["add", "-A"], { cwd: directory });
  await execFileAsync("git", ["commit", "-m", "initial"], { cwd: directory });
  try {
    const result = await rollbackChanges(child);
    assert.equal(result.ok, false);
    assert.match(result.stderr, /does not match/);
    assert.equal(await fs.readFile(path.join(child, "important.txt"), "utf8"), "preserve");
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
