import { DatabaseSync } from "node:sqlite";
import path from "node:path";

export interface ConversationState {
  chatId: string;
  activeProject: string | null;
  activeSessionId: string | null;
  pendingPrompt: string | null;
  updatedAt: string;
}

type ConversationRow = {
  chat_id: string;
  active_project: string | null;
  active_session_id: string | null;
  pending_prompt: string | null;
  updated_at: string;
};

const database = new DatabaseSync(path.resolve("peeky.sqlite"));

database.exec(`
  CREATE TABLE IF NOT EXISTS conversations (
    chat_id TEXT PRIMARY KEY,
    active_project TEXT,
    active_session_id TEXT,
    pending_prompt TEXT,
    updated_at TEXT NOT NULL
  )
`);

export function getConversation(chatId: string): ConversationState {
  const row = database
    .prepare("SELECT * FROM conversations WHERE chat_id = ?")
    .get(chatId) as ConversationRow | undefined;

  if (!row) {
    return {
      chatId,
      activeProject: null,
      activeSessionId: null,
      pendingPrompt: null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  return {
    chatId: row.chat_id,
    activeProject: row.active_project,
    activeSessionId: row.active_session_id,
    pendingPrompt: row.pending_prompt,
    updatedAt: row.updated_at,
  };
}

export function saveConversation(state: ConversationState): void {
  database
    .prepare(`
      INSERT INTO conversations (
        chat_id,
        active_project,
        active_session_id,
        pending_prompt,
        updated_at
      ) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET
        active_project = excluded.active_project,
        active_session_id = excluded.active_session_id,
        pending_prompt = excluded.pending_prompt,
        updated_at = excluded.updated_at
    `)
    .run(
      state.chatId,
      state.activeProject,
      state.activeSessionId,
      state.pendingPrompt,
      state.updatedAt
    );
}

export function updateConversation(
  chatId: string,
  update: Partial<Omit<ConversationState, "chatId" | "updatedAt">>
): ConversationState {
  const current = getConversation(chatId);
  const next: ConversationState = {
    ...current,
    ...update,
    chatId,
    updatedAt: new Date().toISOString(),
  };
  saveConversation(next);
  return next;
}
