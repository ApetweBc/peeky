import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

test("deletion locks reject jobs and failed jobs do not create unhandled rejections", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-queue-test-"));
  const previous = {
    data: process.env.PEEKY_DATA_DIR,
    projects: process.env.PEEKY_PROJECTS_DIR,
    path: process.env.PATH,
  };
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);
  process.on("unhandledRejection", onUnhandled);
  process.env.PEEKY_DATA_DIR = path.join(directory, "data");
  process.env.PEEKY_PROJECTS_DIR = path.join(directory, "projects");
  process.env.PATH = "";
  const queue = await import("./queue.js");
  const { stopTrackedJobs } = await import("./process-registry.js");
  const { closeDatabase } = await import("../persistence/database.js");
  try {
    assert.equal(queue.beginProjectDeletion("Foo"), true);
    assert.throws(
      () => queue.enqueueOpenCodeJob({ projectName: "foo", prompt: "test" }),
      /being deleted/
    );
    queue.endProjectDeletion("FOO");

    const { promise } = queue.enqueueOpenCodeJob({
      projectName: "failed-project",
      prompt: "test",
      mode: "build",
    });
    await assert.rejects(promise);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.deepEqual(unhandled, []);
  } finally {
    await stopTrackedJobs();
    closeDatabase();
    process.off("unhandledRejection", onUnhandled);
    if (previous.data === undefined) delete process.env.PEEKY_DATA_DIR;
    else process.env.PEEKY_DATA_DIR = previous.data;
    if (previous.projects === undefined) delete process.env.PEEKY_PROJECTS_DIR;
    else process.env.PEEKY_PROJECTS_DIR = previous.projects;
    if (previous.path === undefined) delete process.env.PATH;
    else process.env.PATH = previous.path;
    await fs.rm(directory, { recursive: true, force: true });
  }
});
