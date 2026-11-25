import { listProjectSessions } from "../persistence/session-store.js";

export type RoutedIntent =
  | { type: "list" }
  | {
      type: "run";
      mode: "build" | "continue";
      projectName: string;
      prompt: string;
      sessionId?: string;
    }
  | {
      type: "clarify";
      message: string;
      pendingPrompt: string;
    };

export interface RoutingContext {
  activeProject?: string | null;
  pendingPrompt?: string | null;
}

    interface LlmRouterJson {
  action?: "build" | "continue" | "list" | "clarify";
  projectName?: string;
  prompt?: string;
  clarification?: string;
}

export async function routeNaturalLanguageMessage(
  userText: string,
  context: RoutingContext = {}
): Promise<RoutedIntent> {
  const apiKey = process.env.LLM_ROUTER_API_KEY;
  const baseUrl = (process.env.LLM_ROUTER_BASE_URL ?? "https://api.openai.com/v1").replace(
    /\/+$/,
    ""
  );
  const model = process.env.LLM_ROUTER_MODEL ?? "gpt-4o-mini";
  const fallbackModel = process.env.LLM_ROUTER_FALLBACK_MODEL;

  if (!apiKey) {
    return {
      type: "clarify",
      pendingPrompt: userText,
      message:
        "No LLM router API key configured. Use slash commands:\n/build <project> | <prompt>\n/continue <project> | <prompt>\n/projects",
    };
  }

  const knownProjects = await listProjectSessions();
  const projectSummary =
    knownProjects.length > 0
      ? knownProjects
          .map((p) => `- ${p.projectName} (last updated ${p.updatedAt})`)
          .join("\n")
      : "None yet.";

  const systemPrompt = [
    "You are an intent router for a local coding automation bridge.",
    "Classify the user's message into one of four actions:",
    '- "list": user wants to list or check existing projects.',
    '- "build": user wants to start or build a new feature/project (needs projectName and prompt).',
    '- "continue": user wants to follow up on an existing project (needs matching projectName and prompt).',
    '- "clarify": missing project name or too ambiguous (provide clarification).',
    "",
    "Known projects:",
    projectSummary,
    "",
    `Active project: ${context.activeProject ?? "none"}`,
    `Pending request: ${context.pendingPrompt ?? "none"}`,
    "If a project is active and the user describes a task without naming a project, continue that project.",
    "If there is a pending request and the user supplies a project name or confirmation, apply that request to the project.",
    "Do not ask whether to build or continue when the active or supplied project already exists.",
    "",
    "Respond ONLY with valid JSON matching this shape:",
    '{"action":"build|continue|list|clarify","projectName":"kebab-case-name","prompt":"clear engineering prompt","clarification":"question if needed"}',
  ].join("\n");

  let response: Response | undefined;
  let lastError = "unknown error";
  for (const candidate of [model, fallbackModel].filter((value): value is string => Boolean(value))) {
    response = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify({
        model: candidate,
        temperature: 0.1,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          { role: "user", content: userText },
        ],
      }),
    });
    if (response.ok) break;
    lastError = `${response.status}: ${await response.text().catch(() => "")}`;
  }

  if (!response?.ok) {
    throw new Error(`LLM router request failed (${lastError})`);
  }

  const data = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
  };
  const rawContent = data.choices?.[0]?.message?.content ?? "{}";
  let parsed: LlmRouterJson;
  try {
    parsed = JSON.parse(rawContent) as LlmRouterJson;
  } catch {
    return {
      type: "clarify",
      pendingPrompt: userText,
      message: "I could not classify that request. Please use /build or /continue with a project name.",
    };
  }

  if (parsed.action === "list") {
    return { type: "list" };
  }

  if (parsed.action === "clarify") {
    return {
      type: "clarify",
      pendingPrompt: userText,
      message:
        parsed.clarification?.trim() ||
        "Which project should I work on, and what would you like me to build?",
    };
  }

  const projectName = parsed.projectName?.trim().replace(/[^a-zA-Z0-9-_]/g, "-");
  const prompt = parsed.prompt?.trim();

  if (
    (parsed.action === "build" || parsed.action === "continue") &&
    projectName &&
    prompt
  ) {
    return {
      type: "run",
      mode: parsed.action,
      projectName,
      prompt,
    };
  }

  return {
    type: "clarify",
    pendingPrompt: userText,
    message:
      "I couldn't clearly identify the project name and task. Try:\n/build <project> | <prompt>\nor mention the project name in your message.",
  };
}
