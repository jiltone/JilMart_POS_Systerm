// USB barcode scanners "type" the code very fast and press Enter. When the
// cursor isn't in a text box, catch that burst and treat it as a scan.
import { useEffect, useRef } from 'react';

export function useScanner(onScan: (code: string) => void, enabled = true) {
  const handler = useRef(onScan);
  handler.current = onScan;

  useEffect(() => {
    if (!enabled) return;
    let buffer = '';
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const flush = () => {
      if (buffer.length >= 3) handler.current(buffer);
      buffer = '';
    };
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const now = Date.now();
      if (now - last > 100) buffer = '';
      last = now;
      if (e.key === 'Enter') { clearTimeout(timer); flush(); return; }
      if (e.key.length !== 1) return;
      buffer += e.key;
      clearTimeout(timer);
      timer = setTimeout(flush, 80);
    };
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('keydown', onKey); clearTimeout(timer); };
  }, [enabled]);
}
