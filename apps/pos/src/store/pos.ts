// This till's session: who is logged in, store settings, promotions, quick
// keys, the open shift, and whether the server can be reached.
import { create } from 'zustand';
import { ApiError, get, post, session } from '../api/client';
import type { QuickKey, Settings, Shift, User } from '../api/types';
import type { Promotion } from '../lib/shared';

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
  logout(): Promise<void>;
}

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
  setOnline: online => set({ online }),

  async loadAll() {
    const s = getState();
    await Promise.all([s.loadSettings(), s.loadPromos(), s.loadQuickKeys(), s.loadShift()]);
  },

  // Settings and promotions are cached so prices stay right if the server blips
  async loadSettings() {
    try { const st = await get<Settings>('/api/inventory/settings'); remember('jm_settings', st); set({ settings: st }); }
    catch (e) { if ((e as ApiError).offline) set({ online: false }); }
  },
  async loadPromos() {
    try { const p = await get<Promotion[]>('/api/promotions/active'); remember('jm_promos', p); set({ promos: p }); }
    catch { /* keep cached */ }
  },
  async loadQuickKeys() {
    try { set({ quickKeys: await get<QuickKey[]>('/api/inventory/quick-keys') }); } catch { /* keep */ }
  },
  async loadShift() {
    try { set({ shift: await get<Shift | null>('/api/shifts/current'), shiftChecked: true }); }
    catch { set({ shiftChecked: true }); }
  },
  async openShift(float) {
    const shift = await post<Shift>('/api/shifts/open', { opening_float: float });
    set({ shift });
  },
  async logout() {
    try { await post('/api/auth/logout'); } catch { /* already gone */ }
    session.clear();
    set({ user: null, shift: null, shiftChecked: false });
  },
}));
