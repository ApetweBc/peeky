import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

test("migrates jobs and persists scaffold execution fields", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-job-store-test-"));
  const databasePath = path.join(directory, "peeky.sqlite");
  const legacy = new DatabaseSync(databasePath);
  legacy.exec(`
    CREATE TABLE jobs (
      job_id TEXT PRIMARY KEY,
      project_name TEXT NOT NULL,
      prompt TEXT NOT NULL,
      session_id TEXT,
      status TEXT NOT NULL,
      workspace_dir TEXT,
      error TEXT,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
  legacy.prepare(`
    INSERT INTO jobs (job_id, project_name, prompt, status, created_at, updated_at)
    VALUES ('legacy', 'legacy-project', 'Continue work', 'queued', 'now', 'now')
  `).run();
  legacy.close();

  process.env.PEEKY_DATA_DIR = directory;
  const jobs = await import("./job-store.js");
  const { closeDatabase } = await import("./database.js");
  try {
    const legacyJob = jobs.listQueuedJobs().find((job) => job.jobId === "legacy");
    assert.equal(legacyJob?.mode, "continue");
    assert.equal(legacyJob?.template, null);

    jobs.createJob({
      jobId: "next-build",
      projectName: "web-app",
      prompt: "Build a dashboard",
      mode: "build",
      template: "nextjs",
    });
    const queued = jobs.getLatestJobForProject("web-app");
    assert.equal(queued?.mode, "build");
    assert.equal(queued?.template, "nextjs");
    assert.equal(jobs.getJobById("next-build")?.projectName, "web-app");
  } finally {
    closeDatabase();
    assert.equal((await fs.stat(directory)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(databasePath)).mode & 0o777, 0o600);
    await fs.rm(directory, { recursive: true, force: true });
  }
});
