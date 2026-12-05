import { randomUUID } from "node:crypto";

import { database } from "./database.js";
import { requireProjectName } from "../projects/project-name.js";

export type JobStatus = "queued" | "running" | "completed" | "failed";
export type PersistedJobMode = "build" | "continue" | "reply";

export interface PersistedJob {
  jobId: string;
  projectName: string;
  prompt: string;
  sessionId: string | null;
  mode: PersistedJobMode;
  template: string | null;
  status: JobStatus;
  workspaceDir: string | null;
  error: string | null;
  createdAt: string;
  updatedAt: string;
}

type JobRow = {
  job_id: string;
  project_name: string;
  prompt: string;
  session_id: string | null;
  mode: PersistedJobMode | null;
  template: string | null;
  status: JobStatus;
  workspace_dir: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
};

function mapJob(row: JobRow): PersistedJob {
  return {
    jobId: row.job_id,
    projectName: row.project_name,
    prompt: row.prompt,
    sessionId: row.session_id,
    mode: row.mode ?? "continue",
    template: row.template ?? null,
    status: row.status,
    workspaceDir: row.workspace_dir,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function createJob(input: {
  projectName: string;
  prompt: string;
  sessionId?: string;
  mode?: PersistedJobMode;
  template?: string;
  jobId?: string;
}): string {
  const jobId = input.jobId ?? randomUUID();
  const now = new Date().toISOString();
  database
    .prepare(`
      INSERT INTO jobs (
        job_id, project_name, prompt, session_id, mode, template, status, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'queued', ?, ?)
    `)
    .run(
      jobId,
      requireProjectName(input.projectName),
      input.prompt,
      input.sessionId ?? null,
      input.mode ?? "continue",
      input.template ?? null,
      now,
      now
    );
  return jobId;
}

export function markJobRunning(jobId: string): void {
  database
    .prepare("UPDATE jobs SET status = 'running', updated_at = ? WHERE job_id = ?")
    .run(new Date().toISOString(), jobId);
}

export function markJobCompleted(
  jobId: string,
  workspaceDir: string
): void {
  database
    .prepare(`
      UPDATE jobs
      SET status = 'completed', workspace_dir = ?, error = NULL, updated_at = ?
      WHERE job_id = ?
    `)
    .run(workspaceDir, new Date().toISOString(), jobId);
}

export function markJobFailed(jobId: string, error: string): void {
  database
    .prepare(`
      UPDATE jobs
      SET status = 'failed', error = ?, updated_at = ?
      WHERE job_id = ?
    `)
    .run(error, new Date().toISOString(), jobId);
}

export function markInterruptedJobsFailed(): number {
  const result = database
    .prepare(`
      UPDATE jobs
      SET status = 'failed', error = 'Interrupted by server restart', updated_at = ?
      WHERE status = 'running'
    `)
    .run(new Date().toISOString());
  return Number(result.changes);
}

export function listQueuedJobs(): PersistedJob[] {
  const rows = database
    .prepare("SELECT * FROM jobs WHERE status = 'queued' ORDER BY created_at")
    .all() as unknown as JobRow[];
  return rows.map(mapJob);
}

export function getJobById(jobId: string): PersistedJob | null {
  const row = database.prepare("SELECT * FROM jobs WHERE job_id = ?").get(jobId) as JobRow | undefined;
  return row ? mapJob(row) : null;
}

export function getLatestJobForProject(projectName: string): PersistedJob | null {
  const row = database
    .prepare("SELECT * FROM jobs WHERE project_name = ? ORDER BY created_at DESC LIMIT 1")
    .get(requireProjectName(projectName)) as JobRow | undefined;
  return row ? mapJob(row) : null;
}

export function listJobsForProject(projectName: string, limit = 10): PersistedJob[] {
  const rows = database
    .prepare("SELECT * FROM jobs WHERE project_name = ? ORDER BY created_at DESC LIMIT ?")
    .all(requireProjectName(projectName), limit) as unknown as JobRow[];
  return rows.map(mapJob);
}

export function markQueuedJobCancelled(jobId: string): number {
  const result = database
    .prepare(`
      UPDATE jobs SET status = 'failed', error = 'Cancelled by user', updated_at = ?
      WHERE job_id = ? AND status = 'queued'
    `)
    .run(new Date().toISOString(), jobId);
  return Number(result.changes);
}

export function deleteJobsForProject(projectName: string): number {
  const result = database.prepare("DELETE FROM jobs WHERE project_name = ?").run(requireProjectName(projectName));
  return Number(result.changes);
}
