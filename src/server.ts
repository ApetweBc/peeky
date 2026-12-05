import "dotenv/config";

import express from "express";
import {
  enqueueOpenCodeJob,
  QueueLimitError,
  recoverQueuedJobs,
  stopJobQueue,
} from "./jobs/queue.js";
import { stopActiveJobs } from "./jobs/runner.js";
import { sendJobNotification } from "./notifications/notify.js";
import { migrateLegacySessions } from "./persistence/session-store.js";
import { markInterruptedJobsFailed } from "./persistence/job-store.js";
import { installShutdownHandlers } from "./runtime/shutdown.js";
import { startTelegramPoller } from "./telegram/poller.js";
import { requireProjectName } from "./projects/project-name.js";
import { envText } from "./runtime/env.js";

async function main(): Promise<void> {
  await migrateLegacySessions();
  const interruptedJobs = markInterruptedJobsFailed();
  const recoveredJobs = recoverQueuedJobs();
  if (interruptedJobs > 0) {
    console.log(`Marked ${interruptedJobs} interrupted job(s) as failed`);
  }
  if (recoveredJobs > 0) {
    console.log(`Recovered ${recoveredJobs} queued job(s)`);
  }

  const app = express();
  app.use(express.json({ limit: "64kb" }));

  const port = Number(process.env.PORT ?? 3030);
  const host = envText("PEEKY_HOST") ?? "127.0.0.1";
  const bridgeToken = process.env.BRIDGE_TOKEN ?? "";
  const abortController = new AbortController();

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "peeky" });
  });

  app.post("/api/build", async (req, res) => {
    if (!bridgeToken || req.header("x-bridge-token") !== bridgeToken) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { projectName, prompt, sessionId } = req.body ?? {};
    if (typeof projectName !== "string" || typeof prompt !== "string" || !projectName || !prompt) {
      return res.status(400).json({ error: "projectName and prompt are required strings" });
    }
    if (sessionId !== undefined && typeof sessionId !== "string") {
      return res.status(400).json({ error: "sessionId must be a string" });
    }

    let canonicalProjectName: string;
    try {
      canonicalProjectName = requireProjectName(projectName);
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }

    try {
      const { promise } = enqueueOpenCodeJob({
        projectName: canonicalProjectName,
        prompt,
        mode: sessionId ? "continue" : "build",
        ...(sessionId !== undefined ? { sessionId } : {}),
      });
      const result = await promise;
      console.log(`Completed job for ${canonicalProjectName} with exit code ${result.exitCode}`);

      const status =
        result.exitCode === 0 && result.summary.errors.length === 0
          ? "completed"
          : "failed";

      await sendJobNotification({
        projectName: canonicalProjectName,
        workspaceDir: result.workspaceDir,
        status,
        exitCode: result.exitCode,
        sessionId: result.summary.sessionId,
        toolsUsed: result.summary.toolsUsed,
        finalText: result.summary.finalText,
        errors: result.summary.errors,
      });
      return res.status(result.exitCode === 0 ? 200 : 500).json({
        status: result.exitCode === 0 ? "completed" : "failed",
        projectName: canonicalProjectName,
        workspaceDir: result.workspaceDir,
        exitCode: result.exitCode,
        logPath: result.logPath,
      });
    } catch (err) {
      if (err instanceof QueueLimitError) {
        return res.status(503).json({ error: err.message });
      }
      console.error(`Job failed for ${canonicalProjectName}`);
      return res.status(500).json({
        status: "failed",
        projectName: canonicalProjectName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const server = app.listen(port, host);
  server.on("error", (err) => {
    console.error("Bridge server error:", err);
    abortController.abort();
    process.exitCode = 1;
  });
  installShutdownHandlers({
    server,
    abortController,
    stopJobs: async () => {
      stopJobQueue();
      await stopActiveJobs();
    },
  });
  server.once("listening", () => {
    console.log(`Bridge listening on http://${host}:${port}`);
    startTelegramPoller(abortController.signal);
  });
}

void main().catch((err) => {
  console.error("Bridge startup failed:", err);
  process.exitCode = 1;
});
