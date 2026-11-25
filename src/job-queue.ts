import { type RunJobInput, type RunJobResult, runOpenCodeJob } from "./runner.js";

const projectQueues = new Map<string, Promise<unknown>>();

export function enqueueOpenCodeJob(
  input: RunJobInput
): { position: number; promise: Promise<RunJobResult> } {
  const key = input.projectName.replace(/[^a-zA-Z0-9-_]/g, "-");
  const previous = projectQueues.get(key) ?? Promise.resolve();
  const position = projectQueues.has(key) ? 1 : 0;

  // Chain the new job after `previous` finishes (whether previous succeeded or failed)
  const current = previous
    .catch(() => {
      // Swallow previous job failure so the next queued job still runs
    })
    .then(() => runOpenCodeJob(input));

  // Track this job as the new tail, and clean up the Map entry once it finishes
  const cleanup = current.finally(() => {
    if (projectQueues.get(key) === cleanup) {
      projectQueues.delete(key);
    }
  });

  projectQueues.set(key, cleanup);

  return { position, promise: current };
}