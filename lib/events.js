// Live updates to every open till/page via Server-Sent Events.
const db = require('../database/db');

const clients = new Set();

function addClient(req, res, user) {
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

function emit(type, data = {}) {
  const msg = `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) {
    try { c.res.write(msg); } catch { clients.delete(c); }
  }
}

// Sends the current stock of the given products to everyone
function emitStock(productIds) {
  const ids = [...new Set(productIds.filter(Boolean))];
  if (!ids.length) return;
  const rows = db.prepare(`SELECT id, stock_quantity, low_stock_threshold FROM products
                           WHERE id IN (${ids.map(() => '?').join(',')})`).all(...ids);
  emit('stock', rows);
}

// Keeps connections alive through proxies and lets dead ones be noticed
setInterval(() => {
  for (const c of clients) {
    try { c.res.write(': ping\n\n'); } catch { clients.delete(c); }
  }
}, 25000).unref();

module.exports = { addClient, emit, emitStock, count: () => clients.size };
