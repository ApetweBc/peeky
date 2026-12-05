export function requireSecureRemoteUrl(raw: string, label: string): URL {
  const url = new URL(raw);
  if (url.username || url.password) {
    throw new Error(`${label} must not contain embedded credentials`);
  }
  if (url.protocol === "https:") return url;
  const hostname = url.hostname.toLowerCase();
  const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(hostname);
  if (url.protocol === "http:" && loopback) return url;
  throw new Error(`${label} must use HTTPS outside the local machine`);
}
