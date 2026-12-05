import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { envText } from "../runtime/env.js";

const dataDir = path.resolve(envText("PEEKY_DATA_DIR") ?? "data");
fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
fs.chmodSync(dataDir, 0o700);
const databasePath = path.resolve(envText("PEEKY_DB_PATH") ?? path.join(dataDir, "peeky.sqlite"));

export const database = new DatabaseSync(databasePath);
for (const filePath of [databasePath, `${databasePath}-wal`, `${databasePath}-shm`]) {
  if (fs.existsSync(filePath)) fs.chmodSync(filePath, 0o600);
}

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

  CREATE TABLE IF NOT EXISTS conversation_messages (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('user', 'assistant')),
    text TEXT NOT NULL,
    created_at TEXT NOT NULL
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
  CREATE INDEX IF NOT EXISTS conversation_messages_chat_idx
    ON conversation_messages(chat_id, id);
`);

function ensureConversationColumn(name: string): void {
  const columns = database.prepare("PRAGMA table_info(conversations)").all() as Array<{
    name: string;
  }>;
  if (columns.some((column) => column.name === name)) return;
  database.exec(`ALTER TABLE conversations ADD COLUMN ${name} TEXT`);
}

ensureConversationColumn("pending_action");
ensureConversationColumn("pending_project");
ensureConversationColumn("pending_question");
ensureConversationColumn("pending_slot");

function ensureSessionColumn(name: string): void {
  const columns = database.prepare("PRAGMA table_info(sessions)").all() as Array<{
    name: string;
  }>;
  if (columns.some((column) => column.name === name)) return;
  database.exec(`ALTER TABLE sessions ADD COLUMN ${name} TEXT`);
}

ensureSessionColumn("model");
ensureSessionColumn("template");

function ensureJobColumn(name: string): void {
  const columns = database.prepare("PRAGMA table_info(jobs)").all() as Array<{
    name: string;
  }>;
  if (columns.some((column) => column.name === name)) return;
  database.exec(`ALTER TABLE jobs ADD COLUMN ${name} TEXT`);
}

ensureJobColumn("mode");
ensureJobColumn("template");

database.exec(`
  UPDATE conversations
  SET pending_action = NULL,
      pending_project = NULL,
      pending_prompt = NULL,
      pending_question = NULL,
      pending_slot = NULL
  WHERE pending_slot IS NULL
    AND LOWER(COALESCE(pending_question, '')) LIKE '%project name%';

  UPDATE conversations
  SET pending_slot = 'prompt'
  WHERE pending_slot IS NULL
    AND pending_action IS NOT NULL
    AND (pending_prompt IS NULL OR pending_prompt = '');
`);

export function closeDatabase(): void {
  database.close();
}
