import type {
  ConversationState,
  PendingAction,
  PendingSlot,
} from "../persistence/conversation-store.js";

export interface KnownProject {
  projectName: string;
  sessionId?: string;
}

export interface RunIntent {
  type: "run";
  mode: "build" | "continue";
  projectName: string;
  prompt: string;
  sessionId?: string;
}

export interface ClarifyIntent {
  type: "clarify";
  message: string;
  action: PendingAction;
  projectName: string | null;
  prompt: string | null;
  slot: PendingSlot | null;
}

export type FollowUpIntent = RunIntent | ClarifyIntent | null;

export function cleanPrompt(text: string): string {
  return text.trim().replace(/^\/(build|continue|reply)\s+/i, "").trim();
}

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

function normalizeLookup(text: string): string {
  return text.trim().toLowerCase().replace(/^['"]|['"]$/g, "");
}

function truncate(text: string, maxLength: number): string {
  if (text.length <= maxLength) return text;
  return `${text.slice(0, maxLength - 3)}...`;
}

function isConfirmation(text: string): boolean {
  return /^(yes|y|continue|go ahead|proceed|do it|sure|okay|ok)[.!]?$/i.test(text);
}

function isNewProjectRequest(text: string): boolean {
  return /^(new project|new one|create (a )?(new )?project|make (a )?(new )?project|start (a )?new project|build (a )?new project)\b/i.test(
    text
  );
}

function isContinueRequest(text: string): boolean {
  return /^(continue|existing|use existing)\b/i.test(text);
}

function looksLikeTask(text: string): boolean {
  return (
    /^(build|create|make|add|fix|implement|write|update|change|design|generate|set up)\b/i.test(
      text
    ) && text.split(/\s+/).length > 2
  );
}

function askForProject(prompt: string | null): string {
  if (!prompt) return "What project name should I use?";
  return `What project name should I use for: "${truncate(prompt, 160)}"?`;
}

function askForPrompt(projectName: string, mode: PendingAction): string {
  return mode === "build"
    ? `What should I build in "${projectName}"?`
    : `What should I change in "${projectName}"?`;
}

export function clarificationForSlot(
  mode: PendingAction,
  projectName: string | null,
  prompt: string | null,
  slot: PendingSlot
): string {
  if (slot === "project") return askForProject(prompt);
  if (projectName) return askForPrompt(projectName, mode);
  return mode === "build" ? "What should I build?" : "Which project should I continue?";
}

export function resolveFollowUp(
  text: string,
  conversation: ConversationState,
  knownProjects: KnownProject[] = []
): FollowUpIntent {
  const trimmed = text.trim();
  if (!trimmed) return null;

  const storedPrompt = cleanPrompt(conversation.pendingPrompt ?? "");
  const pendingAction = conversation.pendingAction;
  const hasPendingAction = pendingAction !== null;
  const hasPendingTask = Boolean(hasPendingAction && storedPrompt);
  const waitingForProject = conversation.pendingSlot === "project";
  const waitingForPrompt = conversation.pendingSlot === "prompt";
  const mode = conversation.pendingAction ?? "build";
  const projectMatch = knownProjects.find(
    (project) => normalizeLookup(project.projectName) === normalizeLookup(trimmed)
  );
  const storedPromptProject =
    knownProjects.find(
      (project) => normalizeLookup(project.projectName) === normalizeLookup(storedPrompt)
    ) ??
    (conversation.activeProject &&
    normalizeLookup(conversation.activeProject) === normalizeLookup(storedPrompt)
      ? {
          projectName: conversation.activeProject,
          ...(conversation.activeSessionId
            ? { sessionId: conversation.activeSessionId }
            : {}),
        }
      : null);

  if (hasPendingTask && !conversation.pendingSlot && storedPromptProject) {
    return {
      type: "clarify",
      action: mode,
      projectName: storedPromptProject.projectName,
      prompt: null,
      slot: "prompt",
      message: askForPrompt(storedPromptProject.projectName, mode),
    };
  }

  if (isNewProjectRequest(trimmed)) {
    const hasTask = hasPendingAction && storedPrompt && !storedPromptProject;
    if (hasTask && conversation.pendingProject) {
      return {
        type: "run",
        mode: "build",
        projectName: conversation.pendingProject,
        prompt: storedPrompt,
      };
    }
    return {
      type: "clarify",
      action: "build",
      projectName: hasTask ? conversation.pendingProject : null,
      prompt: hasTask ? storedPrompt : null,
      slot: hasTask && !conversation.pendingProject ? "project" : "prompt",
      message: hasTask
        ? askForProject(storedPrompt)
        : "What would you like me to build?",
    };
  }

  if (isContinueRequest(trimmed)) {
    if (hasPendingTask && conversation.activeProject) {
      return {
        type: "run",
        mode: "continue",
        projectName: conversation.activeProject,
        prompt: storedPrompt,
        ...(conversation.activeSessionId
          ? { sessionId: conversation.activeSessionId }
          : {}),
      };
    }
    if (!hasPendingTask && conversation.activeProject) {
      return {
        type: "clarify",
        action: "continue",
        projectName: conversation.activeProject,
        prompt: null,
        slot: "prompt",
        message: askForPrompt(conversation.activeProject, "continue"),
      };
    }
    return {
      type: "clarify",
      action: "continue",
      projectName: null,
      prompt: hasPendingTask ? storedPrompt : null,
      slot: "project",
      message: "Which existing project should I continue?",
    };
  }

  if (hasPendingTask && (waitingForProject || !conversation.pendingSlot)) {
    if (projectMatch) {
      return {
        type: "run",
        mode: "continue",
        projectName: projectMatch.projectName,
        prompt: storedPrompt,
        ...(projectMatch.sessionId ? { sessionId: projectMatch.sessionId } : {}),
      };
    }

    if (isConfirmation(trimmed)) {
      if (conversation.pendingProject) {
        return {
          type: "run",
          mode,
          projectName: conversation.pendingProject,
          prompt: storedPrompt,
        };
      }
      return {
        type: "clarify",
        action: mode,
        projectName: null,
        prompt: storedPrompt,
        slot: "project",
        message: askForProject(storedPrompt),
      };
    }

    if (looksLikeTask(trimmed)) {
      if (conversation.pendingProject) {
        return { type: "run", mode, projectName: conversation.pendingProject, prompt: trimmed };
      }
      return {
        type: "clarify",
        action: mode,
        projectName: null,
        prompt: trimmed,
        slot: "project",
        message: askForProject(trimmed),
      };
    }

    const projectName = normalizeProjectName(trimmed);
    if (!projectName) {
      return {
        type: "clarify",
        action: mode,
        projectName: null,
        prompt: storedPrompt,
        slot: "project",
        message: askForProject(storedPrompt),
      };
    }

    return { type: "run", mode, projectName, prompt: storedPrompt };
  }

  if (hasPendingAction && (waitingForPrompt || !conversation.pendingSlot)) {
    const nextPrompt = cleanPrompt(trimmed);
    if (!nextPrompt || isConfirmation(trimmed)) return null;
    if (
      conversation.pendingProject &&
      normalizeProjectName(nextPrompt) === normalizeProjectName(conversation.pendingProject)
    ) {
      return {
        type: "clarify",
        action: pendingAction,
        projectName: conversation.pendingProject,
        prompt: null,
        slot: "prompt",
        message: askForPrompt(conversation.pendingProject, pendingAction),
      };
    }
    if (conversation.pendingProject) {
      return {
        type: "run",
        mode: pendingAction,
        projectName: conversation.pendingProject,
        prompt: nextPrompt,
      };
    }
    if (projectMatch) {
      return {
        type: "run",
        mode: "continue",
        projectName: projectMatch.projectName,
        prompt: nextPrompt,
        ...(projectMatch.sessionId ? { sessionId: projectMatch.sessionId } : {}),
      };
    }
    return {
      type: "clarify",
      action: pendingAction,
      projectName: null,
      prompt: nextPrompt,
      slot: "project",
      message: askForProject(nextPrompt),
    };
  }

  if (conversation.pendingProject) {
    const nextPrompt = cleanPrompt(trimmed);
    if (!nextPrompt || isConfirmation(trimmed)) return null;
    return {
      type: "run",
      mode: "build",
      projectName: conversation.pendingProject,
      prompt: nextPrompt,
    };
  }

  return null;
}
