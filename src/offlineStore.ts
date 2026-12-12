import type { Entry } from "../floot-source/endpoints/wellbeing_entries_GET.schema";

export type StoredEntry = Entry & { syncStatus: "pending" | "synced" };
const DB_NAME = "entrelinhas-local";
const DB_VERSION = 1;
const ENTRIES = "entries";
const META = "meta";

function openDatabase(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(ENTRIES)) db.createObjectStore(ENTRIES, { keyPath: "entryDate" });
      if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "key" });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Não foi possível abrir o armazenamento local."));
  });
}

async function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("Falha no armazenamento local."));
  });
}

export async function getLocalEntries(): Promise<StoredEntry[]> {
  const db = await openDatabase();
  try {
    const rows = await requestResult(db.transaction(ENTRIES, "readonly").objectStore(ENTRIES).getAll()) as StoredEntry[];
    return rows.sort((a, b) => b.entryDate.localeCompare(a.entryDate));
  } finally { db.close(); }
}

export async function saveLocalEntry(entry: Entry): Promise<void> {
  const db = await openDatabase();
  try {
    await requestResult(db.transaction(ENTRIES, "readwrite").objectStore(ENTRIES).put({ ...entry, syncStatus: "pending" } satisfies StoredEntry));
  } finally { db.close(); }
}

export async function getPendingEntries(): Promise<StoredEntry[]> {
  return (await getLocalEntries()).filter((entry) => entry.syncStatus === "pending");
}

export async function markEntrySynced(entryDate: string, sent: Entry): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction(ENTRIES, "readwrite");
    const store = tx.objectStore(ENTRIES);
    const request = store.get(entryDate);
    request.onsuccess = () => {
      const current = request.result as StoredEntry | undefined;
      if (!current) return;
      const unchanged = current.reflectionNote === sent.reflectionNote &&
        JSON.stringify(current.dailyAnswers) === JSON.stringify(sent.dailyAnswers) &&
        JSON.stringify(current.resultadoWho5) === JSON.stringify(sent.resultadoWho5);
      if (unchanged) store.put({ ...current, syncStatus: "synced" });
    };
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Falha ao atualizar a sincronização local."));
      tx.onabort = () => reject(tx.error ?? new Error("Atualização da sincronização cancelada."));
    });
  } finally { db.close(); }
}

export async function mergeServerEntries(entries: Entry[]): Promise<void> {
  const pendingDates = new Set((await getLocalEntries()).filter((entry) => entry.syncStatus === "pending").map((entry) => entry.entryDate));
  const db = await openDatabase();
  try {
    const tx = db.transaction(ENTRIES, "readwrite");
    const store = tx.objectStore(ENTRIES);
    for (const entry of entries) {
      if (!pendingDates.has(entry.entryDate)) store.put({ ...entry, syncStatus: "synced" } satisfies StoredEntry);
    }
    await new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error("Falha ao atualizar o histórico local."));
      tx.onabort = () => reject(tx.error ?? new Error("Atualização local cancelada."));
    });
  } finally { db.close(); }
}

export async function markClearPending(): Promise<void> {
  const db = await openDatabase();
  try {
    const tx = db.transaction([ENTRIES, META], "readwrite");
    tx.objectStore(ENTRIES).clear();
    await requestResult(tx.objectStore(META).put({ key: "clearPending", value: true }));
  } finally { db.close(); }
}

export async function hasClearPending(): Promise<boolean> {
  const db = await openDatabase();
  try {
    const row = await requestResult(db.transaction(META, "readonly").objectStore(META).get("clearPending")) as { value?: boolean } | undefined;
    return row?.value === true;
  } finally { db.close(); }
}

export async function finishClear(): Promise<void> {
  const db = await openDatabase();
  try { await requestResult(db.transaction(META, "readwrite").objectStore(META).delete("clearPending")); }
  finally { db.close(); }
}
