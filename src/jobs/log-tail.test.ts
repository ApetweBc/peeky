import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { readLogTail } from "./log-tail.js";

test("reads only a bounded log tail and rejects symlinks", async () => {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), "peeky-log-tail-test-"));
  const file = path.join(directory, "job.jsonl");
  await fs.writeFile(file, Array.from({ length: 1000 }, (_, i) => `line-${i}`).join("\n"));
  try {
    const tail = await readLogTail(file, 1024, 5, 200);
    assert.match(tail, /line-999/);
    assert.ok(tail.length <= 200);
    assert.ok(tail.split("\n").length <= 5);
    const link = path.join(directory, "linked.jsonl");
    await fs.symlink(file, link);
    await assert.rejects(readLogTail(link), /Unsafe log file/);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
});
