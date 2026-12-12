import superjson from "superjson";
import { ensureDeviceSession } from "./apiBridge";
import { finishClear, getPendingEntries, hasClearPending, markEntrySynced } from "./offlineStore";

async function send(path: string, body?: unknown): Promise<boolean> {
  try {
    const response = await fetch(`/_api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json" },
      ...(body === undefined ? {} : { body: superjson.stringify(body) }),
      signal: AbortSignal.timeout(8000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

export async function syncPendingEntries(): Promise<boolean> {
  if (!navigator.onLine) return false;
  const user = await ensureDeviceSession();
  if (!user) return false;

  if (await hasClearPending()) {
    if (!await send("wellbeing_clear", {})) return false;
    await finishClear();
  }

  for (const entry of await getPendingEntries()) {
    const { syncStatus: _syncStatus, ...payload } = entry;
    if (!await send("wellbeing_entries", payload)) return false;
    await markEntrySynced(entry.entryDate, entry);
  }
  return true;
}
