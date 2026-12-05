import fs from "node:fs/promises";
import path from "node:path";
import { envText } from "../runtime/env.js";

export type CustomCommand = { name: string; prompt: string; projectName?: string };
const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;

export function isValidCustomCommandName(name: string): boolean {
  return NAME_RE.test(name);
}

export async function loadCustomCommands(): Promise<CustomCommand[]> {
  const file = envText("PEEKY_CUSTOM_COMMANDS_PATH") ?? path.resolve("data/custom-commands.json");
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const out: CustomCommand[] = [];
    const seen = new Set<string>();
    for (const x of parsed) {
      if (!x || typeof x !== "object") continue;
      const name = typeof (x as any).name === "string" ? (x as any).name.toLowerCase().trim() : "";
      const prompt = typeof (x as any).prompt === "string" ? (x as any).prompt.trim() : "";
      if (!name || !prompt || !isValidCustomCommandName(name) || seen.has(name)) continue;
      seen.add(name);
      out.push({
        name,
        prompt,
        ...(typeof (x as any).projectName === "string" && (x as any).projectName.trim()
          ? { projectName: (x as any).projectName.trim() }
          : {}),
      });
    }
    return out;
  } catch {
    return [];
  }
}
