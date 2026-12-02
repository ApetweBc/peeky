export type ParsedChatCommand =
  | { type: "list" | "status" | "cancel" | "retry" }
  | { type: "delete"; projectName: string | null }
  | { type: "delete-confirm"; projectName: string }
  | { type: "help"; message: string }
  | {
      type: "collect";
      mode: "build" | "continue";
      projectName: string | null;
      prompt: string | null;
      slot: "project" | "prompt";
    }
  | {
      type: "run";
      mode: "build" | "continue" | "reply";
      projectName: string;
      prompt: string;
      sessionId?: string;
    };

function unknownCommandHelp(command: string): string {
  return `Unknown command \`${command}\`. Use /build, /continue, /reply, /projects, /status, /health, /delete, /cancel, or /retry.`;
}

function syntaxHelp(command: "build" | "continue" | "reply" | "delete"): string {
  if (command === "reply") {
    return "Use /reply <session-id> | <prompt>.";
  }
  if (command === "delete") {
    return "Use /delete <project-name>. Add `confirm` to delete now: /delete <project-name> confirm.";
  }
  return `Use /${command} <project> | <prompt>, or /${command} <text>.`;
}

export function parseChatCommand(rawText: string): ParsedChatCommand | null {
  const text = rawText.trim();
  const lower = text.toLowerCase();

  if (lower === "/projects") return { type: "list" };
  if (lower === "/status" || lower === "/health") return { type: "status" };
  if (lower === "/cancel") return { type: "cancel" };
  if (lower === "/retry") return { type: "retry" };

  if (lower === "/delete") return { type: "delete", projectName: null };
  if (lower.startsWith("/delete ")) {
    const rest = text.slice("/delete ".length).trim();
    const words = rest.split(/\s+/).filter(Boolean);
    const confirmIndex = words.findIndex((word) => word.toLowerCase() === "confirm");
    if (confirmIndex !== -1) {
      const projectName = words.slice(0, confirmIndex).join(" ");
      if (!projectName || confirmIndex !== words.length - 1) {
        return { type: "help", message: syntaxHelp("delete") };
      }
      return { type: "delete-confirm", projectName };
    }
    if (words.length === 0 || words.length > 1) {
      return { type: "help", message: syntaxHelp("delete") };
    }
    return { type: "delete", projectName: words[0] ?? null };
  }

  const parseBuildOrContinue = (
    rest: string,
    mode: "build" | "continue"
  ): ParsedChatCommand => {
    if (!rest) {
      return {
        type: "collect",
        mode,
        projectName: null,
        prompt: null,
        slot: mode === "build" ? "prompt" : "project",
      };
    }

    if (rest.includes("|")) {
      const parts = rest.split("|");
      const projectName = parts[0]?.trim() ?? "";
      const prompt = parts.slice(1).join("|").trim();
      if (!projectName || !prompt) return { type: "help", message: syntaxHelp(mode) };
      return { type: "run", mode, projectName, prompt };
    }

    if (mode === "build") {
      return {
        type: "collect",
        mode: "build",
        projectName: null,
        prompt: rest,
        slot: "project",
      };
    }

    const wordCount = rest.split(/\s+/).length;
    if (wordCount === 1) {
      return {
        type: "collect",
        mode: "continue",
        projectName: rest,
        prompt: null,
        slot: "prompt",
      };
    }

    return {
      type: "collect",
      mode: "continue",
      projectName: null,
      prompt: rest,
      slot: "project",
    };
  };

  if (lower === "/build") return parseBuildOrContinue("", "build");
  if (lower.startsWith("/build ")) {
    return parseBuildOrContinue(text.slice("/build ".length).trim(), "build");
  }

  if (lower === "/continue") return parseBuildOrContinue("", "continue");
  if (lower.startsWith("/continue ")) {
    return parseBuildOrContinue(text.slice("/continue ".length).trim(), "continue");
  }

  if (lower === "/reply") return { type: "help", message: syntaxHelp("reply") };
  if (lower.startsWith("/reply ")) {
    const rest = text.slice("/reply ".length).trim();
    if (rest.includes("|")) {
      const parts = rest.split("|");
      const sessionId = parts[0]?.trim() ?? "";
      const prompt = parts.slice(1).join("|").trim();
      if (!sessionId || !prompt) return { type: "help", message: syntaxHelp("reply") };
      return {
        type: "run",
        mode: "reply",
        projectName: "continued-session",
        sessionId,
        prompt,
      };
    }

    const [sessionId, ...promptParts] = rest.split(/\s+/);
    const prompt = promptParts.join(" ").trim();
    if (!sessionId || !prompt) return { type: "help", message: syntaxHelp("reply") };
    return {
      type: "run",
      mode: "reply",
      projectName: "continued-session",
      sessionId,
      prompt,
    };
  }

  if (text.startsWith("/")) {
    const command = text.split(/\s+/)[0] ?? text;
    return { type: "help", message: unknownCommandHelp(command) };
  }

  return null;
}
