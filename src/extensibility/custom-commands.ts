import fs from "node:fs/promises";
import path from "node:path";

export type CustomCommand = { name: string; prompt: string; projectName?: string };

export async function loadCustomCommands(): Promise<CustomCommand[]> {
  const file = process.env.PEEKY_CUSTOM_COMMANDS_PATH ?? path.resolve("data/custom-commands.json");
  try {
    const raw = await fs.readFile(file, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (x): x is CustomCommand =>
          Boolean(
            x &&
              typeof x === "object" &&
              typeof (x as any).name === "string" &&
              typeof (x as any).prompt === "string"
          )
      )
      .map((x) => ({
        name: x.name.toLowerCase(),
        prompt: x.prompt,
        ...(typeof x.projectName === "string" ? { projectName: x.projectName } : {}),
      }));
  } catch {
    return [];
  }
}
