import type { Server } from "node:http";

import { closeDatabase } from "../persistence/database.js";

export interface ShutdownHooks {
  server: Server;
  abortController: AbortController;
  stopJobs: () => Promise<void>;
}

export function installShutdownHandlers(hooks: ShutdownHooks): void {
  let shuttingDown = false;

  const shutdown = async (reason: string, exitCode: number): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`Shutting down (${reason})`);

    hooks.abortController.abort();
    const serverClosed = new Promise<void>((resolve) => {
      if (!hooks.server.listening) {
        resolve();
        return;
      }
      hooks.server.close(() => resolve());
    });
    await hooks.stopJobs();
    await serverClosed;
    closeDatabase();
    process.exit(exitCode);
  };

  process.once("SIGINT", () => void shutdown("SIGINT", 0));
  process.once("SIGTERM", () => void shutdown("SIGTERM", 0));
  process.once("uncaughtException", (err) => {
    console.error("Uncaught Exception:", err);
    void shutdown("uncaughtException", 1);
  });
  process.once("unhandledRejection", (reason) => {
    console.error("Unhandled Rejection:", reason);
    void shutdown("unhandledRejection", 1);
  });
}
