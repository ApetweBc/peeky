export function envText(name: string): string | undefined {
  const value = process.env[name]?.trim();
return value ? value : undefined;
}
