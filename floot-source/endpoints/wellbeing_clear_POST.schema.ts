import superjson from "superjson";
import { markClearPending } from "../../../src/offlineStore";
import { syncPendingEntries } from "../../../src/offlineSync";
export type OutputType = { success: true };
export const postWellbeingClear = async (_init?: RequestInit): Promise<OutputType> => {
  await markClearPending();
  await syncPendingEntries();
  return { success: true };
};
