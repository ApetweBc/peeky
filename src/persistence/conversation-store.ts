import { database } from "./database.js";

export type PendingAction = "build" | "continue";
export type PendingSlot = "project" | "prompt";

export interface ConversationState {
  chatId: string;
  activeProject: string | null;
  activeSessionId: string | null;
  pendingAction: PendingAction | null;
  pendingProject: string | null;
  pendingPrompt: string | null;
  pendingQuestion: string | null;
  pendingSlot: PendingSlot | null;
  updatedAt: string;
}

export interface ConversationTurn {
  role: "user" | "assistant";
  text: string;
}

type ConversationRow = {
  chat_id: string;
  active_project: string | null;
  active_session_id: string | null;
  pending_action: string | null;
  pending_project: string | null;
  pending_prompt: string | null;
  pending_question: string | null;
  pending_slot: string | null;
  updated_at: string;
};

type MessageRow = {
  role: "user" | "assistant";
  text: string;
};

function mapPendingAction(value: string | null): PendingAction | null {
  return value === "build" || value === "continue" ? value : null;
}

function mapPendingSlot(value: string | null): PendingSlot | null {
  return value === "project" || value === "prompt" ? value : null;
}

export function getConversation(chatId: string): ConversationState {
  const row = database
    .prepare("SELECT * FROM conversations WHERE chat_id = ?")
    .get(chatId) as ConversationRow | undefined;

  if (!row) {
    return {
      chatId,
      activeProject: null,
      activeSessionId: null,
      pendingAction: null,
      pendingProject: null,
      pendingPrompt: null,
      pendingQuestion: null,
      pendingSlot: null,
      updatedAt: new Date(0).toISOString(),
    };
  }

  const pendingAction = mapPendingAction(row.pending_action);
  let pendingSlot = mapPendingSlot(row.pending_slot);

  if (!pendingSlot && pendingAction) {
    pendingSlot = row.pending_prompt ? "project" : "prompt";
  }

  const ageMs = Date.now() - Date.parse(row.updated_at);
  const ttlMs = Number(process.env.PEEKY_PENDING_TTL_MS ?? 30 * 60 * 1000);
  const pendingExpired = Number.isFinite(ageMs) && ageMs > ttlMs;

  return {
    chatId: row.chat_id,
    activeProject: row.active_project,
    activeSessionId: row.active_session_id,
    pendingAction: pendingExpired ? null : pendingAction,
    pendingProject: pendingExpired ? null : row.pending_project,
    pendingPrompt: pendingExpired ? null : row.pending_prompt,
    pendingQuestion: pendingExpired ? null : row.pending_question,
    pendingSlot: pendingExpired ? null : pendingSlot,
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
        pending_action,
        pending_project,
        pending_prompt,
        pending_question,
        pending_slot,
        updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(chat_id) DO UPDATE SET
        active_project = excluded.active_project,
        active_session_id = excluded.active_session_id,
        pending_action = excluded.pending_action,
        pending_project = excluded.pending_project,
        pending_prompt = excluded.pending_prompt,
        pending_question = excluded.pending_question,
        pending_slot = excluded.pending_slot,
        updated_at = excluded.updated_at
    `)
    .run(
      state.chatId,
      state.activeProject,
      state.activeSessionId,
      state.pendingAction,
      state.pendingProject,
      state.pendingPrompt,
      state.pendingQuestion,
      state.pendingSlot,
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

export function clearConversationPending(chatId: string): ConversationState {
  return updateConversation(chatId, {
    pendingAction: null,
    pendingProject: null,
    pendingPrompt: null,
    pendingQuestion: null,
    pendingSlot: null,
  });
}

export function appendConversationMessage(
  chatId: string,
  role: ConversationTurn["role"],
  text: string
): void {
  database
    .prepare(`
      INSERT INTO conversation_messages (chat_id, role, text, created_at)
      VALUES (?, ?, ?, ?)
    `)
    .run(chatId, role, text, new Date().toISOString());

  database
    .prepare(`
      DELETE FROM conversation_messages
      WHERE chat_id = ? AND id NOT IN (
        SELECT id FROM conversation_messages
        WHERE chat_id = ? ORDER BY id DESC LIMIT 50
      )
    `)
    .run(chatId, chatId);
}

export function deleteProjectConversationData(projectName: string): number {
  const rows = database
    .prepare(
      "SELECT chat_id FROM conversations WHERE active_project = ? OR pending_project = ?"
    )
    .all(projectName, projectName) as Array<{ chat_id: string }>;

  const now = new Date().toISOString();
  database.exec("BEGIN");
  try {
    const deleteMessages = database.prepare(
      "DELETE FROM conversation_messages WHERE chat_id = ?"
    );
    const clearConversation = database.prepare(`
      UPDATE conversations
      SET active_project = NULL,
          active_session_id = NULL,
          pending_action = NULL,
          pending_project = NULL,
          pending_prompt = NULL,
          pending_question = NULL,
          pending_slot = NULL,
          updated_at = ?
      WHERE chat_id = ?
    `);
    for (const row of rows) {
      deleteMessages.run(row.chat_id);
      clearConversation.run(now, row.chat_id);
    }
    database.exec("COMMIT");
  } catch (err) {
    database.exec("ROLLBACK");
    throw err;
  }
  return rows.length;
}

export function getConversationHistory(
  chatId: string,
  limit = 12
): ConversationTurn[] {
  const rows = database
    .prepare(`
      SELECT role, text FROM (
        SELECT id, role, text
        FROM conversation_messages
        WHERE chat_id = ?
        ORDER BY id DESC
        LIMIT ?
      ) ORDER BY id ASC
    `)
    .all(chatId, limit) as MessageRow[];

  return rows.map((row) => ({ role: row.role, text: row.text }));
}
