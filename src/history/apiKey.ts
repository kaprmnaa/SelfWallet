const STORAGE_KEY = "kunci:v1:history-api-keys";

function readKeys(): Record<string, string> {
  const raw = localStorage.getItem(STORAGE_KEY);
  if (!raw) return {};
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new Error("Data API key riwayat di browser rusak.");
  }
  for (const value of Object.values(parsed)) {
    if (typeof value !== "string") throw new Error("Data API key riwayat di browser rusak.");
  }
  return parsed as Record<string, string>;
}

export function getHistoryApiKey(chainId: number): string {
  try {
    return readKeys()[String(chainId)] ?? "";
  } catch {
    throw new Error("API key riwayat tidak bisa dibaca dari penyimpanan browser.");
  }
}

export function setHistoryApiKey(chainId: number, value: string): void {
  const key = value.trim();
  if (key.length > 256 || /\s/.test(key)) throw new Error("Format API key tidak valid.");
  try {
    const keys = readKeys();
    if (key) keys[String(chainId)] = key;
    else delete keys[String(chainId)];
    localStorage.setItem(STORAGE_KEY, JSON.stringify(keys));
  } catch (error) {
    if (error instanceof Error && error.message === "Data API key riwayat di browser rusak.") throw error;
    throw new Error("API key riwayat tidak bisa disimpan di browser.");
  }
}
