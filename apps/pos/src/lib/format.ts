// Money, dates and quantities for display.

export const money = (n: number | null | undefined) =>
  'LKR ' + (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

// Plain number with 2 decimals (receipts)
export const amount = (n: number | null | undefined) =>
  (Number(n) || 0).toLocaleString('en-LK', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export const qtyText = (q: number, weighed: boolean) => (weighed ? Number(q).toFixed(3) : String(q));

// The server stores UTC as "YYYY-MM-DD HH:MM:SS" with no zone
export function toDate(d?: string | Date | null): Date {
  if (!d) return new Date();
  if (typeof d === 'string' && /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/.test(d)) return new Date(d.replace(' ', 'T') + 'Z');
  return new Date(d);
}
export const dateText = (d?: string | Date | null) =>
  toDate(d).toLocaleDateString('en-GB', { day: '2-digit', month: '2-digit', year: 'numeric' });
export const timeText = (d?: string | Date | null) =>
  toDate(d).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });

export function todayCode() {
  const d = new Date();
  return `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
}

export const newClientRef = () => Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
