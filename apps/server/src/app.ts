import express, { type ErrorRequestHandler } from 'express';
import fs from 'fs';
import path from 'path';
import { POS_APP_DIR, PUBLIC_DIR } from './paths';
import { requireAuth } from './lib/auth';

// Builds the web app without starting it, so the shop server (index.ts), the
// desktop app and the tests can all run the same thing.
export function createApp() {
  const app = express();

  app.disable('x-powered-by');
  app.set('query parser', 'simple');   // plain key=value queries; avoids the qs parser
  app.set('trust proxy', 'loopback');
  app.use(express.json({ limit: '1mb' }));
  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('X-Frame-Options', 'SAMEORIGIN');
    next();
  });

  // Icons, app manifest and the offline helper (sw.js). Everything else on
  // screen is the React app under /app.
  app.use(express.static(PUBLIC_DIR, { index: false }));

  // Public: login screen, health check, live events (own token check), till launcher
  app.use('/api/auth', require('./routes/auth'));
  app.use(require('./routes/system'));

  // Everything else needs a logged-in user
  app.use('/api', requireAuth);
  app.use('/api/products',     require('./routes/products'));
  app.use('/api/transactions', require('./routes/transactions'));
  app.use('/api/shifts',       require('./routes/shifts'));
  app.use('/api/reports',      require('./routes/reports'));
  app.use('/api/inventory',    require('./routes/inventory'));
  app.use('/api/admin',        require('./routes/admin'));
  app.use('/api/print',        require('./routes/print'));
  app.use('/api/customers',    require('./routes/customers'));
  app.use('/api/promotions',   require('./routes/promotions'));
  app.use('/api/purchasing',   require('./routes/purchasing'));
  app.use('/api/insights',     require('./routes/insights'));
  app.use('/api/notify',       require('./routes/notify'));
  app.use('/api/owner',        require('./routes/owner'));
  app.use('/api/vouchers',     require('./routes/vouchers'));
  app.use('/api/attendance',   require('./routes/attendance'));
  app.use('/api/tax-invoices', require('./routes/taxInvoices'));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // The React app (checkout, back office, owner view, customer display). Its files have hashed names, so they can be cached for
  // a long time; index.html is never cached so updates show up at once.
  app.use('/app', express.static(POS_APP_DIR, { index: false, maxAge: '30d', immutable: true }));
  app.get(['/app', '/app/*'], (req, res) => {
    const index = path.join(POS_APP_DIR, 'index.html');
    if (!fs.existsSync(index)) {
      res.status(503).type('text').send('The new POS app has not been built yet. Run: npm run build');
      return;
    }
    res.set('Cache-Control', 'no-cache');
    res.sendFile(index);
  });

  // Old addresses (bookmarks, the till launcher) open the same screen in the app
  for (const name of ['inventory', 'reports', 'settings', 'display', 'customers', 'promotions', 'purchasing', 'insights', 'owner']) {
    app.get('/' + name, (req, res) => {
      const q = req.originalUrl.indexOf('?');
      res.redirect(302, `/app/${name}${q >= 0 ? req.originalUrl.slice(q) : ''}`);
    });
  }
  // Everything else — including "/" and the till launcher — opens the checkout
  app.get('*', (req, res) => res.redirect(302, '/app/'));

  // Routes throw { status, error } for expected problems (bad input, no stock…)
  const onError: ErrorRequestHandler = (err, req, res, _next) => {
    if (err && err.status && err.error) {
      const { status, ...body } = err;
      res.status(status).json(body);
      return;
    }
    if (err?.type === 'entity.parse.failed') { res.status(400).json({ error: 'Invalid JSON' }); return; }
    console.error(err);
    res.status(500).json({ error: 'Server error: ' + (err?.message || 'unknown') });
  };
  app.use(onError);

  return app;
}
