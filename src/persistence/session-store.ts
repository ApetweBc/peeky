import fs from "node:fs/promises";
import path from "node:path";

import { database } from "./database.js";
import { requireProjectName } from "../projects/project-name.js";
import { envText } from "../runtime/env.js";

export interface ProjectSessionRecord {
  projectName: string;
  sessionId: string;
  workspaceDir: string;
  model: string | null;
  template: string | null;
  updatedAt: string;
}

type SessionRow = {
  project_name: string;
  session_id: string;
  workspace_dir: string;
  model: string | null;
  template: string | null;
  updated_at: string;
};

const STORE_PATH = path.resolve("sessions.json");

function mapSession(row: SessionRow): ProjectSessionRecord {
  return {
    projectName: row.project_name,
    sessionId: row.session_id,
    workspaceDir: row.workspace_dir,
    model: row.model ?? null,
    template: row.template ?? null,
    updatedAt: row.updated_at,
  };
}

export async function migrateLegacySessions(): Promise<number> {
  const existing = database
    .prepare("SELECT COUNT(*) AS count FROM sessions")
    .get() as { count: number };
  if (Number(existing.count) > 0) return 0;

  let raw: string;
  try {
    raw = await fs.readFile(STORE_PATH, "utf8");
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return 0;
    throw err;
  }

  const records = Object.values(JSON.parse(raw) as Record<string, ProjectSessionRecord>);
  if (records.length === 0) return 0;

  database.exec("BEGIN");
  try {
    const insert = database.prepare(`
      INSERT INTO sessions (project_name, session_id, workspace_dir, updated_at)
      VALUES (?, ?, ?, ?)
    `);
    for (const record of records) {
      const projectName = requireProjectName(record.projectName);
      insert.run(
        projectName,
        record.sessionId,
        getProjectWorkspacePath(projectName),
        record.updatedAt
      );
    }
    database.exec("COMMIT");
  } catch (err) {
    database.exec("ROLLBACK");
    throw err;
  }

  console.log(`Migrated ${records.length} project session(s) into SQLite`);
  return records.length;
}

export async function saveProjectSession(
  record: Omit<ProjectSessionRecord, "updatedAt">
): Promise<void> {
  const projectName = requireProjectName(record.projectName);
  database
    .prepare(`
      INSERT INTO sessions (project_name, session_id, workspace_dir, model, template, updated_at)
      VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(project_name) DO UPDATE SET
        session_id = excluded.session_id,
        workspace_dir = excluded.workspace_dir,
        model = COALESCE(excluded.model, sessions.model),
        template = COALESCE(excluded.template, sessions.template),
        updated_at = excluded.updated_at
    `)
    .run(
      projectName,
      record.sessionId,
      getProjectWorkspacePath(projectName),
      record.model ?? null,
      record.template ?? null,
      new Date().toISOString()
    );
}

export async function setProjectModel(
  projectName: string,
  model: string | null
): Promise<void> {
  const canonicalName = requireProjectName(projectName);
  database
    .prepare(`
      INSERT INTO sessions (project_name, session_id, workspace_dir, model, template, updated_at)
      VALUES (?, '', ?, ?, NULL, ?)
      ON CONFLICT(project_name) DO UPDATE SET
        model = excluded.model,
        updated_at = excluded.updated_at
    `)
    .run(canonicalName, getProjectWorkspacePath(canonicalName), model, new Date().toISOString());
}

export async function setProjectTemplate(
  projectName: string,
  template: string | null
): Promise<void> {
  const canonicalName = requireProjectName(projectName);
  database
    .prepare(`
      INSERT INTO sessions (project_name, session_id, workspace_dir, model, template, updated_at)
      VALUES (?, '', ?, NULL, ?, ?)
      ON CONFLICT(project_name) DO UPDATE SET
        template = excluded.template,
        updated_at = excluded.updated_at
    `)
    .run(canonicalName, getProjectWorkspacePath(canonicalName), template, new Date().toISOString());
}

export async function getProjectModel(projectName: string): Promise<string | null> {
  const session = await getProjectSession(projectName);
  return session?.model ?? null;
}

export async function getProjectTemplate(projectName: string): Promise<string | null> {
  const session = await getProjectSession(projectName);
  return session?.template ?? null;
}

export async function getProjectSession(
  projectName: string
): Promise<ProjectSessionRecord | null> {
  const canonicalName = requireProjectName(projectName);
  const row = database
    .prepare("SELECT * FROM sessions WHERE project_name = ?")
    .get(canonicalName) as SessionRow | undefined;
  return row ? mapSession(row) : null;
}

export async function listProjectSessions(): Promise<ProjectSessionRecord[]> {
  const rows = database
    .prepare("SELECT * FROM sessions ORDER BY updated_at DESC")
    .all() as unknown as SessionRow[];
  return rows.map(mapSession);
}

export async function deleteProjectSession(
  projectName: string
): Promise<ProjectSessionRecord | null> {
  const existing = await getProjectSession(projectName);
  if (!existing) return null;
  database.prepare("DELETE FROM sessions WHERE project_name = ?").run(existing.projectName);
  return existing;
}

export function getProjectWorkspacePath(projectName: string): string {
  const safeProject = requireProjectName(projectName);
  const baseDir = path.resolve(
    envText("PEEKY_PROJECTS_DIR") ?? path.join(process.env.HOME ?? "", "projects")
  );
  return path.join(baseDir, safeProject);
}

function getTrashDir(): string {
  return path.resolve(
    envText("PEEKY_TRASH_DIR") ??
      path.join(path.resolve(envText("PEEKY_DATA_DIR") ?? "data"), "trash")
  );
}

export async function deleteProjectWorkspace(
  projectName: string,
  recordedWorkspaceDir?: string
): Promise<{ removed: boolean; trashedTo: string | null }> {
  const canonicalName = requireProjectName(projectName);
  const workspaceDir = getProjectWorkspacePath(canonicalName);
  if (
    recordedWorkspaceDir &&
    path.resolve(recordedWorkspaceDir) !== path.resolve(workspaceDir)
  ) {
    throw new Error("Refusing to delete: recorded workspace path is outside the project directory");
  }
  try {
    const stat = await fs.lstat(workspaceDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error("Refusing to delete a symbolic-link workspace");
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return { removed: false, trashedTo: null };
    }
    throw err;
  }

  const trashDir = getTrashDir();
  await fs.mkdir(trashDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const safeProject = canonicalName;
  const trashedTo = path.join(trashDir, `${safeProject}-${stamp}`);
  await fs.rename(workspaceDir, trashedTo);
  return { removed: true, trashedTo };
}
