import superjson from "superjson";
import { getLocalEntries, hasClearPending, mergeServerEntries } from "../../src/offlineStore";
import { syncPendingEntries } from "../../src/offlineSync";

export type Entry = {
  id: string;
  entryDate: string;
  dailyAnswers: number[];
  reflectionNote: string;
  who5Answers: number[] | null;
  who5RawScore: number | null;
  who5PercentScore: number | null;
  resultadoWho5: { indiceGeral: number | null; eixos: { disposicao: number | null; energia: number | null; sentido: number | null; resiliencia: number | null; vinculos: number | null }; aviso: string; dataCalculo?: string; versaoMapa?: string; versaoQuestionario?: string; questionSnapshot?: { title: string; scale: string[] }[] | null; tipoCalculo?: string } | null;
  syncStatus?: "pending" | "synced";
};
export type OutputType = {
  entries: Entry[];
  preferences: { reminderEnabled: boolean; reminderTime: string; timezone: string };
};
export const getWellbeingEntries = async (_init?: RequestInit): Promise<OutputType> => {
  const local = await getLocalEntries();
  if (navigator.onLine) {
    const synced = await syncPendingEntries();
    if (!synced) return { entries: local, preferences: { reminderEnabled: true, reminderTime: "19:30", timezone: "America/Sao_Paulo" } };
    if (await hasClearPending()) return { entries: await getLocalEntries(), preferences: { reminderEnabled: true, reminderTime: "19:30", timezone: "America/Sao_Paulo" } };
    try {
      const response = await fetch("/_api/wellbeing_entries", { method: "GET", signal: AbortSignal.timeout(8000) });
      const body = superjson.parse<OutputType | { error: string }>(await response.text());
      if (response.ok && !("error" in body)) {
        await mergeServerEntries(body.entries);
        return { ...body, entries: await getLocalEntries() };
      }
    } catch {}
  }
  return {
    entries: await getLocalEntries(),
    preferences: { reminderEnabled: true, reminderTime: "19:30", timezone: "America/Sao_Paulo" },
  };
};
