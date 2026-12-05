export interface BoundedTextResponse {
  ok: boolean;
  status: number;
  text: string;
}

async function readLimitedBody(response: Response, maxBytes: number): Promise<string> {
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > maxBytes) {
    await response.body?.cancel();
    throw new Error(`Response exceeded ${maxBytes} bytes`);
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw new Error(`Response exceeded ${maxBytes} bytes`);
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function fetchTextWithLimit(
  input: string | URL,
  init: RequestInit,
  timeoutMs: number,
  maxBytes: number
): Promise<BoundedTextResponse> {
  const signals = [AbortSignal.timeout(timeoutMs)];
  if (init.signal) signals.push(init.signal);
  const response = await fetch(input, {
    ...init,
    signal: AbortSignal.any(signals),
  });
  return {
    ok: response.ok,
    status: response.status,
    text: await readLimitedBody(response, maxBytes),
  };
}
