export const MAX_PROJECT_NAME_LENGTH = 80;

export function normalizeProjectName(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/^['"]|['"]$/g, "")
    .replace(/[\s_]+/g, "-")
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
}

export function requireProjectName(text: string): string {
  const projectName = normalizeProjectName(text);
  if (!projectName) throw new Error("Project name must contain letters or numbers");
  if (projectName.length > MAX_PROJECT_NAME_LENGTH) {
    throw new Error(`Project name must be ${MAX_PROJECT_NAME_LENGTH} characters or fewer`);
  }
  return projectName;
}
