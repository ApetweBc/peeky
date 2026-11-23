import fs from "node:fs/promises";
import path from "node:path";

export interface ProjectSessionRecord {
  projectName: string;
  sessionId: string;
  workspaceDir: string;
  updatedAt: string;
}

type SessionMap = Record<string, ProjectSessionRecord>;

const STORE_PATH = path.resolve("sessions.json");

async function readStore(): Promise<SessionMap> {
  try {
    const raw = await fs.readFile(STORE_PATH, "utf8");
    return JSON.parse(raw) as SessionMap;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return {};
    }
    throw err;
  }
}

async function writeStore(store: SessionMap): Promise<void> {
  await fs.writeFile(STORE_PATH, JSON.stringify(store, null, 2), "utf8");
}


export async function saveProjectSession(
  record: Omit<ProjectSessionRecord, "updatedAt">
): Promise<void> {
  const store = await readStore();
  store[record.projectName] = {
    ...record,
    updatedAt: new Date().toISOString(),
  };
  await writeStore(store);
}

export async function getProjectSession(
  projectName: string
): Promise<ProjectSessionRecord | null> {
  const store = await readStore();
  return store[projectName] ?? null;
}

export async function listProjectSessions(): Promise<ProjectSessionRecord[]> {
  const store = await readStore();
  return Object.values(store).sort((a, b) =>
    b.updatedAt.localeCompare(a.updatedAt)
  );
}

