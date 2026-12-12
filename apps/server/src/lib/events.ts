// Live updates to every open till/page via Server-Sent Events.
import type { Request, Response } from 'express';
import db from '../db';
import type { SessionUser } from '../types';

interface Client { res: Response; user: SessionUser }
const clients = new Set<Client>();

export function addClient(req: Request, res: Response, user: SessionUser) {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders();
  res.write('retry: 3000\n\n');
  const client = { res, user };
  clients.add(client);
  req.on('close', () => clients.delete(client));
}

export function emit(type: string, data: unknown = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    try { c.res.write(msg); } catch { clients.delete(c); }
  }
}

// Sends the current stock of the given products to everyone
export function emitStock(productIds: Array<number | false | null | undefined>) {
  const ids = [...new Set(productIds.filter((x): x is number => !!x))];
  if (!ids.length) return;
  const rows = db.prepare(`SELECT id, stock_quantity, low_stock_threshold FROM products
                           WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  emit('stock', rows);
}

export const count = () => clients.size;

// Keeps connections alive through proxies and lets dead ones be noticed
setInterval(() => {
  for (const c of clients) {
    try { c.res.write(': ping\n\n'); } catch { clients.delete(c); }
  }
}, 25000).unref();
