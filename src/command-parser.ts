export interface ParsedChatCommand {
  projectName: string;
  prompt: string;
  sessionId?: string;
}

export function parseChatCommand(rawText: string): ParsedChatCommand | null {
  const text = rawText.trim();

  // Format 1: /reply <sessionId> | <prompt>
  if (text.startsWith("/reply ")) {
    const rest = text.slice("/reply ".length);
    const [sessionPart, ...promptParts] = rest.split("|");
    const sessionId = sessionPart?.trim();
    const prompt = promptParts.join("|").trim();
    if (!sessionId || !prompt) return null;

    return {
      projectName: "continued-session",
      sessionId,
      prompt,
    };
  }

  // Format 2: /build <projectName> | <prompt>
  if (text.startsWith("/build ")) {
    const rest = text.slice("/build ".length);
    const [projectPart, ...promptParts] = rest.split("|");
    const projectName = projectPart?.trim();
    const prompt = promptParts.join("|").trim();
    if (!projectName || !prompt) return null;

    return {
      projectName,
      prompt,
    };
  }

  return null;
}