// This till's session: who is logged in, store settings, promotions, quick
// keys, the open shift, and whether the server can be reached.
import { create } from 'zustand';
import { ApiError, get, post, session } from '../api/client';
import type { ClosedShift, QuickKey, Settings, Shift, User } from '../api/types';
import type { Promotion } from '../lib/shared';
import { refreshCatalog, syncOutbox } from '../lib/offline';
import { toast } from './ui';

interface PosState {
  user: User | null;
  settings: Settings;
  promos: Promotion[];
  quickKeys: QuickKey[];
  shift: Shift | null;
  shiftChecked: boolean;
  online: boolean;

  setUser(u: User | null): void;
  setOnline(v: boolean): void;
  loadAll(): Promise<void>;
  loadSettings(): Promise<void>;
  loadPromos(): Promise<void>;
  loadQuickKeys(): Promise<void>;
  loadShift(): Promise<void>;
  openShift(float: number): Promise<void>;
  closeShift(counted: number, notes: string): Promise<ClosedShift>;
  logout(): Promise<void>;
}

// While offline, check every 5 s whether the server is back
let probe: ReturnType<typeof setInterval> | undefined;
function startHealthProbe() {
  if (probe) return;
  probe = setInterval(async () => {
    try {
      const r = await fetch('/api/health', { cache: 'no-store' });
      if (r.ok) usePos.getState().setOnline(true);
    } catch { /* still offline */ }
  }, 5000);
}
function stopHealthProbe() { clearInterval(probe); probe = undefined; }

const cached = <T,>(key: string, fallback: T): T => { try { return JSON.parse(localStorage.getItem(key) || 'null') ?? fallback; } catch { return fallback; } };
const remember = (key: string, v: unknown) => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* ignore */ } };

export const usePos = create<PosState>((set, getState) => ({
  user: session.user(),
  settings: cached<Settings>('jm_settings', {}),
  promos: cached<Promotion[]>('jm_promos', []),
  quickKeys: [],
  shift: null,
  shiftChecked: false,
  online: true,

  setUser: user => set({ user }),
  setOnline(online) {
    if (online === getState().online) return;
    set({ online });
    if (!online) startHealthProbe();
    else {
      stopHealthProbe();
      void syncOutbox().then(n => { if (n) toast(`${n} offline sale(s) uploaded`, 'success'); });
    }
  },

  async loadAll() {
    const s = getState();
    await Promise.all([s.loadSettings(), s.loadPromos(), s.loadQuickKeys(), s.loadShift(),
      refreshCatalog().catch(() => { /* keep the copy we have */ })]);
  },

  // Settings and promotions are cached so prices stay right if the server blips
  async loadSettings() {
    try { const st = await get<Settings>('/api/inventory/settings'); remember('jm_settings', st); set({ settings: st }); }
    catch { /* keep cached; the connection light is set by the API client */ }
  },
  async loadPromos() {
    try { const p = await get<Promotion[]>('/api/promotions/active'); remember('jm_promos', p); set({ promos: p }); }
    catch { /* keep cached */ }
  },
  async loadQuickKeys() {
    try { set({ quickKeys: await get<QuickKey[]>('/api/inventory/quick-keys') }); } catch { /* keep */ }
  },
  // The open shift is remembered on the till so selling can go on offline
  async loadShift() {
    try {
      const shift = await get<Shift | null>('/api/shifts/current');
      remember('jm_shift', shift);
      set({ shift, shiftChecked: true });
    } catch (e) {
      const offline = (e as ApiError).offline;
      set({ shift: offline ? cached<Shift | null>('jm_shift', null) : null, shiftChecked: true });
    }
  },
  async openShift(float) {
    const shift = await post<Shift>('/api/shifts/open', { opening_float: float });
    remember('jm_shift', shift);
    set({ shift });
  },
  async closeShift(counted, notes) {
    const id = getState().shift?.id;
    if (!id) throw new Error('No open shift');
    const closed = await post<ClosedShift>(`/api/shifts/${id}/close`, { counted_cash: counted, notes });
    remember('jm_shift', null);
    set({ shift: null });
    return closed;
  },
  async logout() {
    try { await post('/api/auth/logout'); } catch { /* already gone */ }
    session.clear();
    remember('jm_shift', null);
    set({ user: null, shift: null, shiftChecked: false });
  },
}));
