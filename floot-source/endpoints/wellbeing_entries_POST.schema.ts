import { z } from "zod";
import superjson from "superjson";
import { calcularIndiceExploratorio, VERSAO_MAPA_AUTORRELATO } from "../helpers/who5-explorer";
import { saveLocalEntry, getLocalEntries } from "../../../src/offlineStore";
import { syncPendingEntries } from "../../../src/offlineSync";

export const schema = z.object({
  entryDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  dailyAnswers: z.array(z.number().int().min(0).max(5)).length(10),
  reflectionNote: z.string().max(4000).default(""),
  who5Answers: z.array(z.number().int().min(0).max(5)).length(5).nullable().optional(),
  questionSnapshot: z.array(z.object({ title: z.string().min(1).max(180), scale: z.array(z.string().min(1).max(100)).length(5) })).length(10).optional(),
});
export type InputType = z.infer<typeof schema>;
export type OutputType = { success: true; who5RawScore: number | null; who5PercentScore: number | null; synced: boolean };
export const postWellbeingEntry = async (body: InputType, _init?: RequestInit): Promise<OutputType> => {
  const input = schema.parse(body);
  const answers = input.dailyAnswers;
  const resultadoWho5 = {
    ...calcularIndiceExploratorio({ escalasPorPergunta: answers }),
    dataCalculo: new Date().toISOString(),
    versaoMapa: VERSAO_MAPA_AUTORRELATO,
    versaoQuestionario: "v3",
    questionSnapshot: input.questionSnapshot ?? null,
    tipoCalculo: "registro-novo",
  };
  await saveLocalEntry({
    id: `local-${input.entryDate}`,
    entryDate: input.entryDate,
    dailyAnswers: answers,
    reflectionNote: input.reflectionNote,
    who5Answers: input.who5Answers ?? null,
    who5RawScore: null,
    who5PercentScore: null,
    resultadoWho5,
  });
  const synced = await syncPendingEntries();
  const saved = (await getLocalEntries()).find((entry) => entry.entryDate === input.entryDate);
  return { success: true, who5RawScore: saved?.who5RawScore ?? null, who5PercentScore: saved?.who5PercentScore ?? null, synced };
};
