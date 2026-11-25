export type ParsedChatCommand =
  | { type: "list" | "status" | "cancel" | "retry" }
  | {
      type: "run";
      mode: "build" | "continue" | "reply";
      projectName: string;
      prompt: string;
      sessionId?: string;
    };

export function parseChatCommand(rawText: string): ParsedChatCommand | null {
  const text = rawText.trim();

  if (text === "/projects") {
    return { type: "list" };
  }
  if (text === "/status") return { type: "status" };
  if (text === "/cancel") return { type: "cancel" };
  if (text === "/retry") return { type: "retry" };

  // Format 1: /continue <projectName> | <prompt>
  if (text.startsWith("/continue ")) {
    const rest = text.slice("/continue ".length);
    const [projectPart, ...promptParts] = rest.split("|");
    const projectName = projectPart?.trim();
    const prompt = promptParts.join("|").trim();
    if (!projectName || !prompt) return null;

    return { type: "run", mode: "continue", projectName, prompt };
  }

  // Format 2: /reply <sessionId> | <prompt>
  if (text.startsWith("/reply ")) {
    const rest = text.slice("/reply ".length);
    const [sessionPart, ...promptParts] = rest.split("|");
    const sessionId = sessionPart?.trim();
    const prompt = promptParts.join("|").trim();
    if (!sessionId || !prompt) return null;

    return {
      type: "run",
      mode: "reply",
      projectName: "continued-session",
      sessionId,
      prompt,
    };
  }

  // Format 3: /build <projectName> | <prompt>
  if (text.startsWith("/build ")) {
    const rest = text.slice("/build ".length);
    const [projectPart, ...promptParts] = rest.split("|");
    const projectName = projectPart?.trim();
    const prompt = promptParts.join("|").trim();
    if (!projectName || !prompt) return null;

    return { type: "run", mode: "build", projectName, prompt };
  }

  return null;
}
