import type {
  ConversationTurn,
  PendingAction,
  PendingSlot,
} from "../persistence/conversation-store.js";
import { listProjectSessions } from "../persistence/session-store.js";
import { cleanPrompt } from "./conversation-flow.js";
import { fetchTextWithLimit, type BoundedTextResponse } from "../runtime/fetch.js";
import { requireSecureRemoteUrl } from "../runtime/url.js";
import { envText } from "../runtime/env.js";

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
      pendingAction: PendingAction | null;
      pendingProject: string | null;
      pendingSlot: PendingSlot | null;
    };

export interface RoutingContext {
  activeProject?: string | null;
  pendingPrompt?: string | null;
  pendingAction?: PendingAction | null;
  pendingProject?: string | null;
  pendingSlot?: PendingSlot | null;
  history?: ConversationTurn[];
}

interface LlmRouterJson {
  action?: "build" | "continue" | "list" | "clarify";
  projectName?: string;
  prompt?: string;
  clarification?: string;
  nextAction?: "build" | "continue";
}

export async function routeNaturalLanguageMessage(
  userText: string,
  context: RoutingContext = {}
): Promise<RoutedIntent> {
  const apiKey = process.env.LLM_ROUTER_API_KEY;
  let baseUrl: string;
  try {
    baseUrl = requireSecureRemoteUrl(
      envText("LLM_ROUTER_BASE_URL") ?? "https://api.openai.com/v1",
      "LLM_ROUTER_BASE_URL"
    )
      .toString()
      .replace(/\/+$/, "");
  } catch (err) {
    return {
      type: "clarify",
      pendingPrompt: context.pendingPrompt ?? userText,
      pendingAction: context.pendingAction ?? null,
      pendingProject: context.pendingProject ?? null,
      pendingSlot: context.pendingSlot ?? null,
      message: err instanceof Error ? err.message : "Invalid LLM router URL",
    };
  }
  const model = envText("LLM_ROUTER_MODEL") ?? "gpt-4o-mini";
  const fallbackModel = process.env.LLM_ROUTER_FALLBACK_MODEL;

  if (!apiKey) {
    return {
      type: "clarify",
      pendingPrompt: userText,
      pendingAction: null,
      pendingProject: null,
      pendingSlot: null,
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

  const historyLines = (context.history ?? []).map((turn) => {
    const text = turn.text.replace(/\s+/g, " ").trim().slice(0, 300);
    return `- ${turn.role}: ${text}`;
  });

  const systemPrompt = [
    "You are an intent router for a local coding automation bridge.",
    "Classify the user's message into one of four actions:",
    '- "list": user wants to list or check existing projects.',
    '- "build": user wants to start or build a new feature/project (needs projectName and prompt).',
    '- "continue": user wants to follow up on an existing project (needs matching projectName and prompt).',
    '- "clarify": a required slot is still missing (provide one short question).',
    "",
    "Known projects:",
    projectSummary,
    "",
    `Active project: ${context.activeProject ?? "none"}`,
    `Pending action: ${context.pendingAction ?? "none"}`,
    `Pending project: ${context.pendingProject ?? "none"}`,
    `Pending request: ${context.pendingPrompt ?? "none"}`,
    `Waiting for: ${context.pendingSlot ?? "nothing"}`,
    "",
    "Recent conversation, oldest to newest:",
    ...(historyLines.length > 0 ? historyLines : ["None yet."]),
    "",
    "Rules:",
    "1. Use the recent conversation to resolve references such as 'that one' or a bare project name.",
    "2. Never re-ask for a slot the user already supplied in the conversation or pending state.",
    "3. 'new project', 'create', and 'make' mean build; 'continue' and 'existing' mean continue.",
    "4. If the user only supplies a project name while a request is pending, return that action with the pending request as prompt.",
    "5. If a project is active and the user describes a task without naming a project, continue that project.",
    "6. Ask exactly one short, specific question when clarifying.",
    "",
    "Respond ONLY with valid JSON matching this shape:",
    '{"action":"build|continue|list|clarify","projectName":"kebab-case-name","prompt":"clear engineering prompt","nextAction":"build|continue","clarification":"one short question if needed"}',
  ].join("\n");

  let response: BoundedTextResponse | undefined;
  let lastError = "unknown error";
  for (const candidate of [model, fallbackModel].filter((value): value is string => Boolean(value))) {
    try {
      response = await fetchTextWithLimit(
        `${baseUrl}/chat/completions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey}`,
          },
          body: JSON.stringify({
            model: candidate,
            temperature: 0.1,
            max_tokens: 800,
            response_format: { type: "json_object" },
            messages: [
              { role: "system", content: systemPrompt },
              ...(context.history ?? []).map((turn) => ({
                role: turn.role,
                content: turn.text,
              })),
              { role: "user", content: userText },
            ],
          }),
        },
        15_000,
        256 * 1024
      );
      if (response.ok) break;
      lastError = `${response.status}: ${response.text.slice(0, 500)}`;
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err);
    }
  }

  if (!response?.ok) {
    throw new Error(`LLM router request failed (${lastError})`);
  }

  const data = JSON.parse(response.text) as {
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
      pendingAction: null,
      pendingProject: null,
      pendingSlot: null,
      message: "I could not classify that request. Please use /build or /continue with a project name.",
    };
  }

  if (parsed.action === "list") {
    return { type: "list" };
  }

  const pendingAction =
    parsed.nextAction === "build" || parsed.nextAction === "continue"
      ? parsed.nextAction
      : (context.pendingAction ?? null);
  const pendingProject = parsed.projectName?.trim() || context.pendingProject || null;
  const pendingPrompt = cleanPrompt(
    parsed.prompt?.trim() || context.pendingPrompt || userText
  );
  const pendingSlot: PendingSlot | null =
    context.pendingSlot ??
    (pendingProject
      ? pendingPrompt
        ? null
        : "prompt"
      : pendingPrompt
        ? "project"
        : "prompt");

  if (parsed.action === "clarify") {
    return {
      type: "clarify",
      pendingPrompt,
      pendingAction,
      pendingProject,
      pendingSlot,
      message:
        parsed.clarification?.trim() ||
        (pendingAction === "build" && !pendingProject
          ? "What project name should I use?"
          : "Which project should I work on, and what would you like me to do?"),
    };
  }

  const projectName = parsed.projectName?.trim().replace(/[^a-zA-Z0-9-_]/g, "-");
  const prompt = cleanPrompt(parsed.prompt?.trim() || context.pendingPrompt || "");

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
    pendingPrompt: pendingPrompt || userText,
    pendingAction: pendingAction ?? (parsed.action === "build" || parsed.action === "continue" ? parsed.action : null),
    pendingProject,
    pendingSlot,
    message:
      "I couldn't clearly identify the project name and task. Try:\n/build <project> | <prompt>\nor mention the project name in your message.",
  };
}
