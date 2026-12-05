import fs from "node:fs/promises";

export async function readLogTail(
  filePath: string,
  maxBytes = 64 * 1024,
  maxLines = 20,
  maxCharacters = 3500
): Promise<string> {
  const stat = await fs.lstat(filePath);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error("Unsafe log file");
  const size = Math.min(stat.size, maxBytes);
  const handle = await fs.open(filePath, "r");
  try {
    const buffer = Buffer.alloc(size);
    await handle.read(buffer, 0, size, Math.max(0, stat.size - size));
    return buffer
      .toString("utf8")
      .trim()
      .split("\n")
      .slice(-maxLines)
      .join("\n")
      .slice(-maxCharacters);
  } finally {
    await handle.close();
  }
}
