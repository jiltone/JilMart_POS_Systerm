require('dotenv').config();
const express = require('express');
const path    = require('path');
const os      = require('os');

const { requireAuth }     = require('./lib/auth');
const { scheduleBackups } = require('./lib/backup');

const app  = express();
const PORT = process.env.PORT || 3000;

app.disable('x-powered-by');
app.set('query parser', 'simple');   // plain key=value queries; avoids the qs parser
app.set('trust proxy', 'loopback');
app.use(express.json({ limit: '1mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('X-Frame-Options', 'SAMEORIGIN');
  next();
});
app.use(express.static(path.join(__dirname, 'public')));
// QR code generator for receipts and LankaQR (served locally so it works offline)
app.get('/vendor/qrcode.js', (req, res) => res.sendFile(path.join(__dirname, 'node_modules', 'qrcode-generator', 'dist', 'qrcode.js')));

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

app.get('/inventory', (req, res) => res.sendFile(path.join(__dirname, 'public', 'inventory.html')));
app.get('/reports',   (req, res) => res.sendFile(path.join(__dirname, 'public', 'reports.html')));
app.get('/settings',  (req, res) => res.sendFile(path.join(__dirname, 'public', 'settings.html')));
app.get('/display',   (req, res) => res.sendFile(path.join(__dirname, 'public', 'display.html')));
for (const page of ['customers', 'promotions', 'purchasing', 'insights', 'owner']) {
  app.get('/' + page, (req, res) => res.sendFile(path.join(__dirname, 'public', page + '.html')));
}
app.get('*',          (req, res) => res.sendFile(path.join(__dirname, 'public', 'index.html')));

// Routes throw { status, error } for expected problems (bad input, no stock…)
app.use((err, req, res, next) => {
  if (err && err.status && err.error) {
    const { status, ...body } = err;
    return res.status(status).json(body);
  }
  if (err?.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON' });
  console.error(err);
  res.status(500).json({ error: 'Server error: ' + (err?.message || 'unknown') });
});

app.listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i.address);
  console.log('\n  JilMart POS is running');
  console.log(`  This computer : http://localhost:${PORT}`);
  lan.forEach(ip => console.log(`  Other tills   : http://${ip}:${PORT}`));
  console.log(`  Database      : ${require('./database/db').name}\n`);
  scheduleBackups();
  require('./lib/scheduler').start();
});
