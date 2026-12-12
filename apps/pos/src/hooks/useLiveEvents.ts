// Live updates from the server (other tills, the back office) + online state.
import { useEffect } from 'react';
import { session } from '../api/client';
import { usePos } from '../store/pos';

export function useLiveEvents() {
  useEffect(() => {
    const token = session.token();
    if (!token || typeof EventSource === 'undefined') return;
    const pos = usePos.getState();
    const es = new EventSource('/api/events?token=' + encodeURIComponent(token));
    es.onopen = () => pos.setOnline(true);
    es.onerror = () => { if (es.readyState !== EventSource.OPEN) pos.setOnline(false); };
    es.addEventListener('promotions', () => pos.loadPromos());
    es.addEventListener('quickkeys', () => pos.loadQuickKeys());
    es.addEventListener('settings', () => pos.loadSettings());
    return () => es.close();
  }, []);
}
