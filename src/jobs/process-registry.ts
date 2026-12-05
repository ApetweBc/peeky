import type { ChildProcess } from "node:child_process";
import { normalizeProjectName } from "../projects/project-name.js";

const activeChildren = new Set<ChildProcess>();
const activeProjects = new Map<string, ChildProcess>();
const cancelledChildren = new WeakSet<ChildProcess>();
const forceKillTimers = new Map<ChildProcess, ReturnType<typeof setTimeout>>();

export function trackActiveChild(projectName: string, child: ChildProcess): () => void {
  const key = normalizeProjectName(projectName);
  activeChildren.add(child);
  activeProjects.set(key, child);
  return () => {
    if (cancelledChildren.has(child)) terminateChild(child, "SIGKILL");
    const timer = forceKillTimers.get(child);
    if (timer) clearTimeout(timer);
    forceKillTimers.delete(child);
    activeChildren.delete(child);
    if (activeProjects.get(key) === child) activeProjects.delete(key);
  };
}

export function wasChildCancelled(child: ChildProcess): boolean {
  return cancelledChildren.has(child);
}

export function terminateChild(child: ChildProcess, signal: NodeJS.Signals): void {
  try {
    if (process.platform !== "win32" && child.pid) {
      process.kill(-child.pid, signal);
    } else {
      child.kill(signal);
    }
  } catch {
    try {
      child.kill(signal);
    } catch {}
  }
}

export function stopTrackedProjectJob(projectName: string): boolean {
  const child = activeProjects.get(normalizeProjectName(projectName));
  if (!child || child.exitCode !== null || child.signalCode !== null) return false;
  cancelledChildren.add(child);
  terminateChild(child, "SIGTERM");
  if (!forceKillTimers.has(child)) {
    forceKillTimers.set(
      child,
      setTimeout(() => {
        terminateChild(child, "SIGKILL");
        forceKillTimers.delete(child);
      }, 2000)
    );
  }
  return true;
}

export async function stopTrackedJobs(): Promise<void> {
  const children = [...activeChildren];
  for (const child of children) {
    if (child.exitCode === null && child.signalCode === null) {
      cancelledChildren.add(child);
      terminateChild(child, "SIGTERM");
    }
  }
  if (children.length === 0) return;
  await new Promise((resolve) => setTimeout(resolve, 2000));
  for (const child of children) {
    cancelledChildren.add(child);
    terminateChild(child, "SIGKILL");
  }
}
