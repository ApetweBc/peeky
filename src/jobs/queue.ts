import { type RunJobInput, type RunJobResult, runOpenCodeJob } from "./runner.js";
import {
  createJob,
  listQueuedJobs,
  markJobCompleted,
  markJobFailed,
  markJobRunning,
} from "../persistence/job-store.js";
import { emitPeekyEvent } from "../extensibility/events.js";

const projectQueues = new Map<string, Promise<unknown>>();
const runningProjects = new Set<string>();
const cancelledQueuedJobs = new Set<string>();
let acceptingJobs = true;

export function enqueueOpenCodeJob(
  input: RunJobInput,
  existingJobId?: string
): { position: number; promise: Promise<RunJobResult> } {
  const key = input.projectName.replace(/[^a-zA-Z0-9-_]/g, "-");
  const previous = projectQueues.get(key) ?? Promise.resolve();
  const position = projectQueues.has(key) ? 1 : 0;
  const jobId = existingJobId ?? createJob(input);

  // Chain the new job after `previous` finishes (whether previous succeeded or failed)
  const current = previous
    .catch(() => {
      // Swallow previous job failure so the next queued job still runs
    })
    .then(async () => {
      if (!acceptingJobs) {
        throw new Error("Job queue stopped during server shutdown");
      }
      if (cancelledQueuedJobs.has(jobId)) {
        cancelledQueuedJobs.delete(jobId);
        throw new Error("Job cancelled before start");
      }
      markJobRunning(jobId);
      runningProjects.add(key);
      void emitPeekyEvent({ type: "job.started", jobId, projectName: input.projectName });
      console.log(JSON.stringify({ event: "job.started", jobId, projectName: input.projectName }));
      try {
        const result = await runOpenCodeJob(input);
        if (result.exitCode === 0 && result.summary.errors.length === 0) {
          markJobCompleted(jobId, result.workspaceDir);
          void emitPeekyEvent({ type: "job.completed", jobId, projectName: input.projectName, exitCode: result.exitCode });
          console.log(JSON.stringify({ event: "job.completed", jobId, projectName: input.projectName }));
        } else {
          markJobFailed(
            jobId,
            result.summary.errors.join("\n") || `OpenCode exited with code ${result.exitCode}`
          );
          void emitPeekyEvent({ type: "job.failed", jobId, projectName: input.projectName, exitCode: result.exitCode });
          console.log(JSON.stringify({ event: "job.failed", jobId, projectName: input.projectName }));
        }
        return result;
      } catch (err) {
        markJobFailed(jobId, err instanceof Error ? err.message : String(err));
        void emitPeekyEvent({ type: "job.error", jobId, projectName: input.projectName, error: String(err) });
        console.error(JSON.stringify({ event: "job.error", jobId, projectName: input.projectName, error: String(err) }));
        throw err;
      } finally {
        runningProjects.delete(key);
      }
    });

  // Track this job as the new tail, and clean up the Map entry once it finishes
  const cleanup = current.finally(() => {
    if (projectQueues.get(key) === cleanup) {
      projectQueues.delete(key);
    }
  });

  projectQueues.set(key, cleanup);

  return { position, promise: current };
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
  for (const job of jobs) {
    enqueueOpenCodeJob(
      {
        projectName: job.projectName,
        prompt: job.prompt,
        mode: job.mode,
        ...(job.sessionId !== null ? { sessionId: job.sessionId } : {}),
        ...(job.template !== null ? { template: job.template } : {}),
      },
      job.jobId
    );
  }
  return jobs.length;
}
