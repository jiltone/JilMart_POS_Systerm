import path from 'path';

// apps/server/src (or apps/server/dist after a build) -> repository root
export const ROOT = path.resolve(__dirname, '..', '..', '..');

// Live data stays outside the code so moving or updating the code never
// touches it. The desktop app will point these at the user's app-data folder.
export const DATA_DIR   = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'database'));
export const PUBLIC_DIR = path.resolve(process.env.JILMART_PUBLIC_DIR || path.join(__dirname, '..', 'public'));
// The React POS app, built by `npm run build` (apps/pos/dist), served at /app
export const POS_APP_DIR = path.resolve(process.env.POS_APP_DIR || path.join(ROOT, 'apps', 'pos', 'dist'));
export const ENV_FILE   = path.resolve(process.env.JILMART_ENV_FILE || path.join(ROOT, '.env'));

// Browser copies of shared code (pricing, LankaQR, QR generator). The desktop
// app ships them in one folder because it has no node_modules to look in.
const VENDOR_DIR = process.env.JILMART_VENDOR_DIR;
export const vendorFile = (name: 'pricing' | 'lankaqr' | 'qrcode'): string => VENDOR_DIR
  ? path.join(VENDOR_DIR, name + '.js')
  : require.resolve(name === 'qrcode' ? 'qrcode-generator' : '@jilmart/shared/' + name);
