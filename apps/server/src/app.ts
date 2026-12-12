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

  // Shared code the browser pages load (same files the server uses)
  app.get('/js/pricing.js', (req, res) => res.sendFile(require.resolve('@jilmart/shared/pricing')));
  app.get('/js/lankaqr.js', (req, res) => res.sendFile(require.resolve('@jilmart/shared/lankaqr')));
  // QR code generator for receipts and LankaQR (served locally so it works offline)
  app.get('/vendor/qrcode.js', (req, res) => res.sendFile(require.resolve('qrcode-generator')));
  // index: false — "/" is the new checkout, not the old public/index.html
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
  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // New React checkout. Its files have hashed names, so they can be cached for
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

  // Back-office pages (still the HTML/JS versions)
  const page = (name: string) => path.join(PUBLIC_DIR, name + '.html');
  for (const name of ['inventory', 'reports', 'settings', 'display', 'customers', 'promotions', 'purchasing', 'insights', 'owner']) {
    app.get('/' + name, (req, res) => res.sendFile(page(name)));
  }
  // The previous checkout, kept for a while in case it is needed
  app.get('/classic', (req, res) => res.sendFile(page('index')));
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
