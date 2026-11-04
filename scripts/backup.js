// Manual backup: npm run backup
require('dotenv').config();
const { runBackup } = require('../lib/backup');

runBackup('manual')
  .then(() => process.exit(0))
  .catch(e => { console.error(e); process.exit(1); });
