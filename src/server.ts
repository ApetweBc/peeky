import "dotenv/config";

import { enqueueOpenCodeJob } from "./job-queue.js";
import express from "express";
import { runOpenCodeJob } from "./runner.js";
import { sendJobNotification } from "./notify.js";
import { startTelegramPoller } from "./telegram.js";

process.on("uncaughtException", (err) => {
  console.error("Uncaught Exception:", err);
});
process.on("unhandledRejection", (reason) => {
  console.error("Unhandled Rejection:", reason);
});

const app = express();
app.use(express.json());

const port = Number(process.env.PORT ?? 3030);
const bridgeToken = process.env.BRIDGE_TOKEN ?? "";

app.post("/api/build", async (req, res) => {
  if (!bridgeToken || req.header("x-bridge-token") !== bridgeToken) {
    return res.status(401).json({ error: "Unauthorized" });
  }

  const { projectName, prompt, sessionId } = req.body ?? {};
  if (!projectName || !prompt) {
    return res.status(400).json({ error: "projectName and prompt are required" });
  }

  try {
    // After:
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

    const status = result.exitCode === 0 && result.summary.errors.length === 0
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

app.listen(port, "127.0.0.1", () => {
  console.log(`Bridge listening on http://127.0.0.1:${port}`);
  startTelegramPoller();
});
