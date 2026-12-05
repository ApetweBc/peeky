import { type RunJobInput, type RunJobResult, runOpenCodeJob } from "./runner.js";
import {
  createJob,
  listQueuedJobs,
  markJobCompleted,
  markJobFailed,
  markJobRunning,
} from "../persistence/job-store.js";
import { emitPeekyEvent } from "../extensibility/events.js";
import { requireProjectName } from "../projects/project-name.js";
import { redactSecrets } from "../runtime/redact.js";

const projectQueues = new Map<string, Promise<void>>();
const projectJobCounts = new Map<string, number>();
const runningProjects = new Set<string>();
const deletingProjects = new Set<string>();
const cancelledQueuedJobs = new Set<string>();
const globalWaiters: Array<() => void> = [];
let acceptingJobs = true;
let pendingJobs = 0;
let runningJobs = 0;

export class QueueLimitError extends Error {}

function configuredPositiveInteger(name: string, fallback: number): number {
  const value = Number(process.env[name] ?? fallback);
  return Number.isInteger(value) && value > 0 ? value : fallback;
}

function maxConcurrentJobs(): number {
  return configuredPositiveInteger("PEEKY_MAX_CONCURRENT_JOBS", 1);
}

function maxQueuedJobs(): number {
  return configuredPositiveInteger("PEEKY_MAX_QUEUED_JOBS", 20);
}

function maxJobsPerProject(): number {
  return configuredPositiveInteger("PEEKY_MAX_JOBS_PER_PROJECT", 4);
}

async function acquireGlobalSlot(): Promise<void> {
  if (runningJobs < maxConcurrentJobs()) {
    runningJobs++;
    return;
  }
  await new Promise<void>((resolve) => globalWaiters.push(resolve));
}

function releaseGlobalSlot(): void {
  const next = globalWaiters.shift();
  if (next) next();
  else runningJobs = Math.max(0, runningJobs - 1);
}

function consumeCancellation(jobId: string): boolean {
  if (!cancelledQueuedJobs.has(jobId)) return false;
  cancelledQueuedJobs.delete(jobId);
  return true;
}

export function enqueueOpenCodeJob(
  input: RunJobInput,
  existingJobId?: string
): { jobId: string; position: number; promise: Promise<RunJobResult> } {
  if (!acceptingJobs) throw new QueueLimitError("Job queue is shutting down");
  const projectName = requireProjectName(input.projectName);
  if (deletingProjects.has(projectName)) {
    throw new QueueLimitError(`Project ${projectName} is being deleted`);
  }
  const normalizedInput = { ...input, projectName };
  const key = projectName;
  const projectCount = projectJobCounts.get(key) ?? 0;
  if (projectCount >= maxJobsPerProject()) {
    throw new QueueLimitError(`Project ${projectName} already has too many pending jobs`);
  }
  if (pendingJobs >= maxConcurrentJobs() + maxQueuedJobs()) {
    throw new QueueLimitError("Job queue is full. Retry after an active job completes.");
  }

  const previous = projectQueues.get(key) ?? Promise.resolve();
  const position = projectCount;
  const jobId = existingJobId ?? createJob(normalizedInput);
  pendingJobs++;
  projectJobCounts.set(key, projectCount + 1);

  const current = previous.then(async () => {
    if (!acceptingJobs) throw new Error("Job queue stopped during server shutdown");
    if (consumeCancellation(jobId)) throw new Error("Job cancelled before start");
    await acquireGlobalSlot();
    try {
      if (consumeCancellation(jobId)) throw new Error("Job cancelled before start");
      markJobRunning(jobId);
      runningProjects.add(key);
      void emitPeekyEvent({ type: "job.started", jobId, projectName });
      console.log(JSON.stringify({ event: "job.started", jobId, projectName }));
      try {
        const result = await runOpenCodeJob(normalizedInput);
        if (result.exitCode === 0 && result.summary.errors.length === 0) {
          markJobCompleted(jobId, result.workspaceDir);
          void emitPeekyEvent({ type: "job.completed", jobId, projectName, exitCode: result.exitCode });
          console.log(JSON.stringify({ event: "job.completed", jobId, projectName }));
        } else {
          markJobFailed(
            jobId,
            result.summary.errors.join("\n") || `OpenCode exited with code ${result.exitCode}`
          );
          void emitPeekyEvent({ type: "job.failed", jobId, projectName, exitCode: result.exitCode });
          console.log(JSON.stringify({ event: "job.failed", jobId, projectName }));
        }
        return result;
      } catch (err) {
        const message = redactSecrets(err instanceof Error ? err.message : String(err));
        markJobFailed(jobId, message);
        void emitPeekyEvent({ type: "job.error", jobId, projectName, error: message });
        console.error(JSON.stringify({ event: "job.error", jobId, projectName, error: message }));
        throw err;
      } finally {
        runningProjects.delete(key);
      }
    } finally {
      releaseGlobalSlot();
    }
  });

  const cleanup = current.then(
    () => settle(),
    () => settle()
  );
  const settle = () => {
    if (projectQueues.get(key) === cleanup) projectQueues.delete(key);
    pendingJobs = Math.max(0, pendingJobs - 1);
    const count = (projectJobCounts.get(key) ?? 1) - 1;
    if (count <= 0) projectJobCounts.delete(key);
    else projectJobCounts.set(key, count);
  };
  projectQueues.set(key, cleanup);
  return { jobId, position, promise: current };
}

export function beginProjectDeletion(projectName: string): boolean {
  const key = requireProjectName(projectName);
  if (deletingProjects.has(key) || projectQueues.has(key)) return false;
  deletingProjects.add(key);
  return true;
}

export function endProjectDeletion(projectName: string): void {
  deletingProjects.delete(requireProjectName(projectName));
}

export function getQueuedJobStatus(): { projectName: string; running: boolean }[] {
  return Array.from(projectQueues.keys()).map((projectName) => ({
    projectName,
    running: runningProjects.has(projectName),
  }));
}

export function cancelQueuedJob(jobId: string): boolean {
  cancelledQueuedJobs.add(jobId);
  return true;
}

export function stopJobQueue(): void {
  acceptingJobs = false;
}

export function recoverQueuedJobs(): number {
  const jobs = listQueuedJobs();
  let recovered = 0;
  for (const job of jobs) {
    try {
      const { promise } = enqueueOpenCodeJob(
        {
          projectName: job.projectName,
          prompt: job.prompt,
          mode: job.mode,
          ...(job.sessionId !== null ? { sessionId: job.sessionId } : {}),
          ...(job.template !== null ? { template: job.template } : {}),
        },
        job.jobId
      );
      void promise.catch(() => undefined);
      recovered++;
    } catch (err) {
      markJobFailed(job.jobId, err instanceof Error ? err.message : String(err));
    }
  }
  return recovered;
}
