// The shop server: loads settings, opens the database, starts listening.
import dotenv from 'dotenv';
import { ENV_FILE } from './paths';
dotenv.config({ path: ENV_FILE });

import os from 'os';
import db from './db';
import { createApp } from './app';
import { scheduleBackups } from './lib/backup';
import { start as startScheduler } from './lib/scheduler';

const PORT = Number(process.env.PORT) || 3000;

createApp().listen(PORT, () => {
  const lan = Object.values(os.networkInterfaces()).flat()
    .filter(i => i && i.family === 'IPv4' && !i.internal).map(i => i!.address);
  console.log('\n  JilMart POS is running');
  console.log(`  This computer : http://localhost:${PORT}`);
  lan.forEach(ip => console.log(`  Other tills   : http://${ip}:${PORT}`));
  console.log(`  Database      : ${db.name}\n`);
  scheduleBackups();
  startScheduler();
});
