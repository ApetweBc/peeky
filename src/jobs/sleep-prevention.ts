import { spawn, type ChildProcess } from "node:child_process";
import { createChildEnv } from "../runtime/child-env.js";

export function startSleepProtection(pid: number): ChildProcess | null {
  if (process.platform !== "darwin") return null;

  const caffeinate = spawn("/usr/bin/caffeinate", ["-dimsu", "-w", String(pid)], {
    stdio: "ignore",
    env: createChildEnv(),
  });
  caffeinate.on("error", (err) => {
    console.error("Unable to start caffeinate:", err);
  });
  return caffeinate;
}

export function stopSleepProtection(caffeinate: ChildProcess | null): void {
  if (caffeinate && !caffeinate.killed) {
    caffeinate.kill("SIGTERM");
  }
}
