// Talks to the JilMart server. Shares the login with the older screens: the
// session lives in sessionStorage under the same keys, so one login works in
// both while they run side by side.
import type { User } from './types';

const TOKEN_KEY = 'jm_token';
const USER_KEY = 'jm_cashier';

export class ApiError extends Error {
  constructor(message: string, readonly status: number, readonly data: Record<string, any> = {}, readonly offline = false) {
    super(message);
  }
  get needsApproval() { return this.data.needs_approval === true; }
  get needsShift() { return this.data.needs_shift === true; }
}

export const session = {
  token: (): string | null => sessionStorage.getItem(TOKEN_KEY),
  user: (): User | null => {
    try { return JSON.parse(sessionStorage.getItem(USER_KEY) || 'null'); } catch { return null; }
  },
  save(token: string, user: User) {
    sessionStorage.setItem(TOKEN_KEY, token);
    sessionStorage.setItem(USER_KEY, JSON.stringify(user));
  },
  clear() {
    sessionStorage.removeItem(TOKEN_KEY);
    sessionStorage.removeItem(USER_KEY);
  },
};

// Called when the server says the session is gone, so the app can show login
let onLoggedOut: () => void = () => {};
export function setLoggedOutHandler(fn: () => void) { onLoggedOut = fn; }

// Told whether each call reached the server (drives the Online/Offline light)
let onConnection: (online: boolean) => void = () => {};
export function setConnectionHandler(fn: (online: boolean) => void) { onConnection = fn; }

export async function api<T = any>(method: string, url: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  const token = session.token();
  if (token) headers.Authorization = 'Bearer ' + token;

  let res: Response;
  try {
    res = await fetch(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch {
    onConnection(false);
    throw new ApiError('Server not reachable', 0, {}, true);
  }
  onConnection(true);
  let data: any = null;
  try { data = await res.json(); } catch { /* empty body */ }

  if (res.status === 401 && !url.startsWith('/api/auth/login')) {
    session.clear();
    onLoggedOut();
  }
  if (!res.ok) throw new ApiError((data && data.error) || res.statusText, res.status, data || {});
  return data as T;
}

export const get = <T = any>(url: string) => api<T>('GET', url);
export const post = <T = any>(url: string, body: unknown = {}) => api<T>('POST', url, body);
export const put = <T = any>(url: string, body: unknown = {}) => api<T>('PUT', url, body);
export const del = <T = any>(url: string) => api<T>('DELETE', url);
