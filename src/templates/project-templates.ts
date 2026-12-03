export interface ProjectTemplate {
  id: string;
  label: string;
  promptPrefix: string;
}

export const PROJECT_TEMPLATES: ProjectTemplate[] = [
  { id: "react", label: "React + TypeScript", promptPrefix: "Create a React + TypeScript app using Vite. " },
  { id: "node", label: "Node.js + TypeScript", promptPrefix: "Create a Node.js + TypeScript project. " },
  { id: "python", label: "Python", promptPrefix: "Create a Python project with pytest. " },
  { id: "rust", label: "Rust", promptPrefix: "Create a Rust project with cargo. " },
  { id: "go", label: "Go", promptPrefix: "Create a Go module/project. " },
];

export function listTemplateIds(): string[] {
  return PROJECT_TEMPLATES.map((t) => t.id);
}

export function applyTemplate(templateId: string | null | undefined, prompt: string): string {
  if (!templateId) return prompt;
  const tpl = PROJECT_TEMPLATES.find((t) => t.id.toLowerCase() === templateId.toLowerCase());
  if (!tpl) return prompt;
  const trimmed = prompt.trim();
  if (trimmed.toLowerCase().startsWith(tpl.promptPrefix.trim().toLowerCase())) return prompt;
  return `${tpl.promptPrefix}${prompt}`.trim();
}
