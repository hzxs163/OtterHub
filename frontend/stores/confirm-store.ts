import { create } from "zustand";

export type ConfirmOptions = {
  title: string;
  description?: string;
  confirmText?: string;
  cancelText?: string;
  tone?: "default" | "danger";
};

type ConfirmState = {
  open: boolean;
  options: ConfirmOptions;
  resolve: ((ok: boolean) => void) | null;
  ask: (options: ConfirmOptions) => Promise<boolean>;
  settle: (ok: boolean) => void;
};

export const useConfirmStore = create<ConfirmState>()((set, get) => ({
  open: false,
  options: { title: "" },
  resolve: null,

  ask: (options) =>
    new Promise<boolean>((resolve) => {
      // 前一个弹窗还开着时按取消处理，避免 Promise 永远悬着
      const prev = get().resolve;
      if (prev) prev(false);
      set({ open: true, options, resolve });
    }),

  settle: (ok) => {
    const resolve = get().resolve;
    set({ open: false, resolve: null });
    resolve?.(ok);
  },
}));

/** 全局确认弹窗：替代原生 confirm()，用法 `if (!(await confirmDialog({...}))) return;` */
export const confirmDialog = (options: ConfirmOptions) =>
  useConfirmStore.getState().ask(options);
