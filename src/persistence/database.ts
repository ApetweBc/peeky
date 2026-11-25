import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const dataDir = path.resolve(process.env.PEEKY_DATA_DIR ?? "data");
fs.mkdirSync(dataDir, { recursive: true });

export const database = new DatabaseSync(
  process.env.PEEKY_DB_PATH ?? path.join(dataDir, "peeky.sqlite")
);

database.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA foreign_keys = ON;
`);

database.exec("PRAGMA journal_mode = WAL");

database.exec(`

  CREATE TABLE IF NOT EXISTS conversations (
    chat_id TEXT PRIMARY KEY,
    active_project TEXT,
    active_session_id TEXT,
    pending_prompt TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    project_name TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    workspace_dir TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS jobs (
    job_id TEXT PRIMARY KEY,
    project_name TEXT NOT NULL,
    prompt TEXT NOT NULL,
    session_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'completed', 'failed')),
    workspace_dir TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS jobs_status_idx ON jobs(status);
`);

export function closeDatabase(): void {
  database.close();
}
