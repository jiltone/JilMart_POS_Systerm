// A very small router: every screen lives under /app/… and moving between
// them doesn't reload the page (so the login and live updates stay).
import { useSyncExternalStore } from 'react';

export const BASE = '/app';

const listeners = new Set<() => void>();
const notify = () => listeners.forEach(l => l());
if (typeof window !== 'undefined') window.addEventListener('popstate', notify);

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}

// "/app/inventory?x=1" → "inventory"; "/app/" → ""
export function routeName(pathname = window.location.pathname): string {
  const rest = pathname.startsWith(BASE) ? pathname.slice(BASE.length) : pathname;
  return rest.replace(/^\/+|\/+$/g, '').split('/')[0] || '';
}

export function useRoute(): string {
  return useSyncExternalStore(subscribe, () => routeName(), () => '');
}

export function navigate(to: string) {
  const url = to.startsWith('/') ? to : `${BASE}/${to}`;
  if (url === window.location.pathname + window.location.search) return;
  window.history.pushState(null, '', url);
  notify();
  window.scrollTo(0, 0);
}

export const queryParam = (name: string) => new URLSearchParams(window.location.search).get(name);

// <a> that switches screens without reloading (Ctrl/middle-click still opens a tab)
export function linkProps(to: string) {
  const href = to.startsWith('/') ? to : `${BASE}/${to}`;
  return {
    href,
    onClick(e: { button: number; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean; preventDefault(): void }) {
      if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) return;
      e.preventDefault();
      navigate(href);
    },
  };
}
