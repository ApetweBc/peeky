export type ParsedChatCommand =
  | { type: "list" | "retry" | "commands" }
  | { type: "cancel"; projectName: string | null }
  | { type: "status"; projectName: string | null }
  | { type: "logs" | "history"; projectName: string | null }
  | { type: "diff"; projectName: string | null }
  | { type: "rollback"; projectName: string | null; confirm: boolean }
  | { type: "commit"; projectName: string | null; message: string | null }
  | { type: "pr"; projectName: string | null; title: string | null }
  | { type: "model"; projectName: string | null; model: string | null }
  | { type: "template"; projectName: string | null; template: string | null }
  | { type: "delete"; projectName: string | null }
  | { type: "delete-confirm"; projectName: string }
  | { type: "help"; message: string; topic?: string }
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
  return `Unknown command \`${command}\`. Use /help, /build, /continue, /reply, /projects, /status, /health, /logs, /history, /diff, /commit, /rollback, /pr, /model, /template, /delete, /cancel, /retry, or /commands.`;
}

export const COMMAND_HELP: Record<string, string> = {
  build: "/build <project> | <prompt> or /build <prompt>",
  continue: "/continue [project] | <prompt> or /continue <project>",
  reply: "/reply <session-id> | <prompt>",
  projects: "/projects",
  status: "/status [project] (alias: /health)",
  logs: "/logs [project]",
  history: "/history [project]",
  template: "/template [project] | <template-id|git-url|clear> (try nextjs, expo, django, rails, laravel, fastapi, or vite:react-ts)",
  model: "/model [project] | <provider/model> or /model [project] | clear",
  diff: "/diff [project]",
  commit: "/commit [project] | <message>",
  rollback: "/rollback <project> confirm",
  pr: "/pr [project] | [title]",
  delete: "/delete <project> and /delete <project> confirm",
  cancel: "/cancel [project]",
  retry: "/retry",
  commands: "/commands (show custom commands)",
};

export function formatHelp(topic?: string): string {
  if (topic) {
    const key = topic.toLowerCase().replace(/^\//, "");
    const entry = COMMAND_HELP[key];
    if (entry) return `${entry}`;
    return unknownCommandHelp(`/${key}`);
  }
  const lines = Object.entries(COMMAND_HELP).map(([, help]) => `• ${help}`);
  return ["Available commands:", ...lines, "", "Use /help <command> for details."].join("\n");
}

function syntaxHelp(
  command:
    | "build"
    | "continue"
    | "reply"
    | "delete"
    | "diff"
    | "commit"
    | "rollback"
    | "pr"
    | "model"
    | "logs"
    | "history"
    | "template"
): string {
  if (command === "reply") return "Use /reply <session-id> | <prompt>.";
  if (command === "delete")
    return "Use /delete <project-name>. Add `confirm` to delete now: /delete <project-name> confirm.";
  if (command === "diff") return "Use /diff [project-name].";
  if (command === "commit") return "Use /commit [project-name] | <message>.";
  if (command === "rollback") return "Use /rollback <project-name> confirm.";
  if (command === "pr") return "Use /pr [project-name] | [title].";
  if (command === "model")
    return "Use /model [project-name] | <provider/model> or /model [project-name] | clear.";
  if (command === "logs") return "Use /logs [project-name].";
  if (command === "history") return "Use /history [project-name].";
  if (command === "template")
    return "Use /template [project-name] | <template-id|git-url|clear>. Examples: nextjs, expo, django, rails, laravel, fastapi, vite:react-ts.";
  return `Use /${command} <project> | <prompt>, or /${command} <text>.`;
}

export function parseChatCommand(rawText: string): ParsedChatCommand | null {
  const text = rawText.trim();
  const lower = text.toLowerCase();

  if (lower === "/help" || lower === "/start") return { type: "help", message: formatHelp() };
  if (lower.startsWith("/help ")) {
    const topic = text.slice("/help ".length).trim();
    return topic ? { type: "help", message: formatHelp(topic), topic } : { type: "help", message: formatHelp() };
  }

  if (lower === "/projects") return { type: "list" };
  if (lower === "/status" || lower === "/health") return { type: "status", projectName: null };
  if (lower.startsWith("/status ") || lower.startsWith("/health ")) {
    const projectName = text.split(/\s+/).slice(1).join(" ").trim();
    return projectName ? { type: "status", projectName } : { type: "status", projectName: null };
  }
  if (lower === "/cancel") return { type: "cancel", projectName: null };
  if (lower.startsWith("/cancel ")) {
    const projectName = text.slice("/cancel ".length).trim();
    return { type: "cancel", projectName: projectName || null };
  }
  if (lower === "/retry") return { type: "retry" };
  if (lower === "/commands") return { type: "commands" };

  if (lower === "/diff") return { type: "diff", projectName: null };
  if (lower.startsWith("/diff ")) {
    const projectName = text.slice("/diff ".length).trim();
    return projectName ? { type: "diff", projectName } : { type: "help", message: syntaxHelp("diff") };
  }

  if (lower === "/rollback") return { type: "rollback", projectName: null, confirm: false };
  if (lower.startsWith("/rollback ")) {
    const rest = text.slice("/rollback ".length).trim();
    const match = rest.match(/^(.+?)(?:\s+(confirm))?$/i);
    const projectName = match?.[1]?.trim() ?? "";
    const confirm = (match?.[2] ?? "").toLowerCase() === "confirm";
    return projectName
      ? { type: "rollback", projectName, confirm }
      : { type: "help", message: syntaxHelp("rollback") };
  }

  if (lower === "/commit") return { type: "commit", projectName: null, message: null };
  if (lower.startsWith("/commit ")) {
    const rest = text.slice("/commit ".length).trim();
    if (rest.includes("|")) {
      const [projectNameRaw, ...msgParts] = rest.split("|");
      const projectName = projectNameRaw?.trim() || null;
      const message = msgParts.join("|").trim();
      if (!message) return { type: "help", message: syntaxHelp("commit") };
      return { type: "commit", projectName, message };
    }
    return { type: "commit", projectName: null, message: rest };
  }

  if (lower === "/pr") return { type: "pr", projectName: null, title: null };
  if (lower.startsWith("/pr ")) {
    const rest = text.slice("/pr ".length).trim();
    if (rest.includes("|")) {
      const [projectNameRaw, ...titleParts] = rest.split("|");
      const projectName = projectNameRaw?.trim() || null;
      const title = titleParts.join("|").trim() || null;
      return projectName
        ? { type: "pr", projectName, title }
        : { type: "help", message: syntaxHelp("pr") };
    }
    return { type: "pr", projectName: rest, title: null };
  }

  if (lower === "/logs") return { type: "logs", projectName: null };
  if (lower.startsWith("/logs ")) {
    const projectName = text.slice("/logs ".length).trim();
    return projectName ? { type: "logs", projectName } : { type: "help", message: syntaxHelp("logs") };
  }

  if (lower === "/history") return { type: "history", projectName: null };
  if (lower.startsWith("/history ")) {
    const projectName = text.slice("/history ".length).trim();
    return projectName ? { type: "history", projectName } : { type: "help", message: syntaxHelp("history") };
  }

  if (lower === "/template") return { type: "template", projectName: null, template: null };
  if (lower.startsWith("/template ")) {
    const rest = text.slice("/template ".length).trim();
    if (rest.includes("|")) {
      const [projectRaw, ...tplParts] = rest.split("|");
      const projectName = projectRaw?.trim() || null;
      const tplRaw = tplParts.join("|").trim();
      if (!tplRaw) return { type: "help", message: syntaxHelp("template") };
      return { type: "template", projectName, template: tplRaw.toLowerCase() === "clear" ? "" : tplRaw };
    }
    return { type: "template", projectName: null, template: rest.toLowerCase() === "clear" ? "" : rest };
  }

  if (lower === "/model") return { type: "model", projectName: null, model: null };
  if (lower.startsWith("/model ")) {
    const rest = text.slice("/model ".length).trim();
    if (rest.includes("|")) {
      const [projectRaw, ...modelParts] = rest.split("|");
      const projectName = projectRaw?.trim() || null;
      const modelRaw = modelParts.join("|").trim();
      if (!modelRaw) return { type: "help", message: syntaxHelp("model") };
      const model = modelRaw.toLowerCase() === "clear" ? "" : modelRaw;
      return { type: "model", projectName, model };
    }
    return { type: "model", projectName: null, model: rest.toLowerCase() === "clear" ? "" : rest };
  }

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
