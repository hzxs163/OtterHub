import { create } from "zustand";
import { TransferRecord } from "@shared/types";
import { clearTransferHistory, getTransferHistory } from "@/lib/api";

interface TransferHistoryState {
  records: TransferRecord[];
  loading: boolean;
  loaded: boolean;

  load: () => Promise<void>;
  clear: () => Promise<void>;
}

export const useTransferHistoryStore = create<TransferHistoryState>()(
  (set, get) => ({
    records: [],
    loading: false,
    loaded: false,

    load: async () => {
      if (get().loading) return;
      set({ loading: true });
      try {
        const records = await getTransferHistory(200);
        set({ records, loaded: true });
      } catch (e) {
        console.error("Failed to load transfer history:", e);
      } finally {
        set({ loading: false });
      }
    },

    clear: async () => {
      await clearTransferHistory();
      set({ records: [] });
    },
  })
);
