import "dotenv/config";

import express from "express";
import {
  enqueueOpenCodeJob,
  recoverQueuedJobs,
  stopJobQueue,
} from "./jobs/queue.js";
import { stopActiveJobs } from "./jobs/runner.js";
import { sendJobNotification } from "./notifications/notify.js";
import { migrateLegacySessions } from "./persistence/session-store.js";
import { markInterruptedJobsFailed } from "./persistence/job-store.js";
import { installShutdownHandlers } from "./runtime/shutdown.js";
import { startTelegramPoller } from "./telegram/poller.js";
import { getQueuedJobStatus } from "./jobs/queue.js";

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
  app.use(express.json());

  const port = Number(process.env.PORT ?? 3030);
  const bridgeToken = process.env.BRIDGE_TOKEN ?? "";
  const abortController = new AbortController();

  app.get("/health", (_req, res) => {
    res.json({ status: "ok", service: "peeky", jobs: getQueuedJobStatus() });
  });

  app.post("/api/build", async (req, res) => {
    if (!bridgeToken || req.header("x-bridge-token") !== bridgeToken) {
      return res.status(401).json({ error: "Unauthorized" });
    }

    const { projectName, prompt, sessionId } = req.body ?? {};
    if (!projectName || !prompt) {
      return res.status(400).json({ error: "projectName and prompt are required" });
    }

    try {
      const { promise } = enqueueOpenCodeJob({ projectName, prompt, sessionId });
      const result = await promise;
      console.log("Completed:", {
        workspaceDir: result.workspaceDir,
        exitCode: result.exitCode,
        sessionId: result.summary.sessionId,
        toolsUsed: result.summary.toolsUsed,
        assistantReply: result.summary.finalText,
        errors: result.summary.errors,
      });

      const status =
        result.exitCode === 0 && result.summary.errors.length === 0
          ? "completed"
          : "failed";

      await sendJobNotification({
        projectName,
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
        projectName,
        workspaceDir: result.workspaceDir,
        exitCode: result.exitCode,
        logPath: result.logPath,
      });
    } catch (err) {
      console.error("Job failed:", err);
      return res.status(500).json({
        status: "failed",
        projectName,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  const server = app.listen(port, "127.0.0.1");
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
    console.log(`Bridge listening on http://127.0.0.1:${port}`);
    startTelegramPoller(abortController.signal);
  });
}

void main().catch((err) => {
  console.error("Bridge startup failed:", err);
  process.exitCode = 1;
});
