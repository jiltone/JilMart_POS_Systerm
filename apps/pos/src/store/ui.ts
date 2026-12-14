// Screen-level things: short messages (toasts) and the supervisor PIN prompt.
import { create } from 'zustand';
import { ApiError } from '../api/client';
import type { Approval } from '../api/types';

export type ToastKind = 'success' | 'error' | 'warning' | 'info';
interface Toast { id: number; kind: ToastKind; text: string }

interface ApprovalRequest {
  message: string;
  error: string;
  resolve: (a: Approval | null) => void;
}

interface UiState {
  toasts: Toast[];
  approval: ApprovalRequest | null;
  toast(text: string, kind?: ToastKind, ms?: number): void;
  askApproval(message: string, error?: string): Promise<Approval | null>;
  answerApproval(a: Approval | null): void;
}

let nextId = 1;

export const useUi = create<UiState>((set, get) => ({
  toasts: [],
  approval: null,

  toast(text, kind = 'success', ms = 3000) {
    const id = nextId++;
    // Keep only the newest few so fast scanning never covers the screen
    set({ toasts: [...get().toasts, { id, kind, text }].slice(-3) });
    setTimeout(() => set({ toasts: get().toasts.filter(t => t.id !== id) }), ms);
  },

  askApproval(message, error = '') {
    return new Promise(resolve => set({ approval: { message, error, resolve } }));
  },
  answerApproval(a) {
    const req = get().approval;
    set({ approval: null });
    req?.resolve(a);
  },
}));

export const toast = (text: string, kind?: ToastKind, ms?: number) => useUi.getState().toast(text, kind, ms);

// Runs fn(approval); when the server says a supervisor must approve, asks for a
// supervisor PIN and tries again. Returns null if the cashier cancels.
export async function withApproval<T>(message: string, fn: (a: Partial<Approval>) => Promise<T>): Promise<T | null> {
  let approval: Partial<Approval> = {};
  let error = '';
  for (;;) {
    try { return await fn(approval); }
    catch (e) {
      if (!(e instanceof ApiError) || !e.needsApproval) throw e;
      if (approval.approver_id) error = e.message;
      const a = await useUi.getState().askApproval(e.data.approval_reason || message, error);
      if (!a) return null;
      approval = a;
    }
  }
}
