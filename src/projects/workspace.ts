import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { requireProjectName } from "./project-name.js";
import { envText } from "../runtime/env.js";

export async function ensureProjectWorkspace(
  projectName: string,
  configuredBaseDir?: string
): Promise<string> {
  const safeProject = requireProjectName(projectName);
  const baseDir = path.resolve(
    configuredBaseDir ??
      envText("PEEKY_PROJECTS_DIR") ??
      path.join(process.env.HOME ?? "", "projects")
  );
  await fs.mkdir(baseDir, { recursive: true, mode: 0o700 });
  const realBaseDir = await fs.realpath(baseDir);
  const workspaceDir = path.join(realBaseDir, safeProject);
  await fs.mkdir(workspaceDir, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(workspaceDir);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new Error("Project workspace must be a real directory, not a symbolic link");
  }
  const realWorkspaceDir = await fs.realpath(workspaceDir);
  if (path.dirname(realWorkspaceDir) !== realBaseDir) {
    throw new Error("Project workspace resolves outside the projects directory");
  }
  return realWorkspaceDir;
}

async function assertManagedFileTarget(filePath: string): Promise<void> {
  try {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink > 1) {
      throw new Error(`Refusing to overwrite unsafe managed file: ${path.basename(filePath)}`);
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== "ENOENT") throw err;
  }
}

export async function writeManagedFileAtomic(
  filePath: string,
  contents: string
): Promise<void> {
  await assertManagedFileTarget(filePath);
  const temporaryPath = path.join(
    path.dirname(filePath),
    `.${path.basename(filePath)}.${randomUUID()}.tmp`
  );
  try {
    await fs.writeFile(temporaryPath, contents, { encoding: "utf8", mode: 0o600, flag: "wx" });
    await fs.rename(temporaryPath, filePath);
  } finally {
    await fs.rm(temporaryPath, { force: true });
  }
}
