// Manual backup: npm run backup
import dotenv from 'dotenv';
import { ENV_FILE } from '../src/paths';
dotenv.config({ path: ENV_FILE });

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { runBackup } = require('../src/lib/backup');

runBackup('manual')
  .then(() => process.exit(0))
  .catch((e: unknown) => { console.error(e); process.exit(1); });
