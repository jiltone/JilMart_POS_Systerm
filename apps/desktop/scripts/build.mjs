// Builds the desktop app into apps/desktop/build, and with --dist the Windows
// installer into apps/desktop/release.
//
//   build/app   what goes inside the app: main.cjs, preload.cjs, server.cjs,
//               setup/offline pages, and its own node_modules (better-sqlite3
//               for Electron's Node, electron-updater)
//   build/web   the screens the server sends to browsers (public/, the React
//               checkout, shared browser code) — shipped next to the app
//
// Run with `node --experimental-require-module` on Node 22.11 (electron-builder
// loads ES modules with require); package.json scripts do this.
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const DESKTOP = path.resolve(HERE, '..');
const ROOT = path.resolve(DESKTOP, '..', '..');
const BUILD = path.join(DESKTOP, 'build');
const APP = path.join(BUILD, 'app');
const WEB = path.join(BUILD, 'web');
const pkg = JSON.parse(fs.readFileSync(path.join(DESKTOP, 'package.json'), 'utf8'));

// Versions that run inside Electron (its Node is newer than the dev machine's)
const APP_DEPS = { 'better-sqlite3': '13.2.0', 'electron-updater': pkg.devDependencies['electron-updater'] };

const step = msg => console.log(`\n▸ ${msg}`);
const run = (cmd, cwd = ROOT) => execSync(cmd, { cwd, stdio: 'inherit' });

step('Building the React checkout');
run('npm run build -w @jilmart/pos');

step('Bundling the shop server, the desktop app and its preload');
fs.rmSync(WEB, { recursive: true, force: true });
fs.mkdirSync(APP, { recursive: true });
for (const f of fs.readdirSync(APP)) if (/\.(cjs|html|map)$/.test(f)) fs.rmSync(path.join(APP, f));
const common = { bundle: true, platform: 'node', target: 'node22', format: 'cjs', logLevel: 'warning', legalComments: 'none' };
await esbuild.build({ ...common, entryPoints: [path.join(ROOT, 'apps/server/src/index.ts')], outfile: path.join(APP, 'server.cjs'),
  external: ['better-sqlite3'] });
await esbuild.build({ ...common, entryPoints: [path.join(DESKTOP, 'src/main.ts')], outfile: path.join(APP, 'main.cjs'),
  external: ['electron', 'electron-updater', 'better-sqlite3'] });
await esbuild.build({ ...common, platform: 'browser', entryPoints: [path.join(DESKTOP, 'src/preload.ts')], outfile: path.join(APP, 'preload.cjs'),
  external: ['electron'] });
for (const f of ['setup.html', 'offline.html']) fs.copyFileSync(path.join(DESKTOP, 'src', f), path.join(APP, f));

step('Copying the screens');
fs.cpSync(path.join(ROOT, 'apps/server/public'), path.join(WEB, 'public'), { recursive: true });
fs.cpSync(path.join(ROOT, 'apps/pos/dist'), path.join(WEB, 'pos'), { recursive: true });
fs.mkdirSync(path.join(WEB, 'vendor'), { recursive: true });
fs.copyFileSync(require.resolve('@jilmart/shared/pricing'), path.join(WEB, 'vendor/pricing.js'));
fs.copyFileSync(require.resolve('@jilmart/shared/lankaqr'), path.join(WEB, 'vendor/lankaqr.js'));
fs.copyFileSync(require.resolve('qrcode-generator'), path.join(WEB, 'vendor/qrcode.js'));

step('Installing the app\'s own modules (for Electron\'s Node)');
const appPkg = {
  name: 'jilmart-pos', productName: 'JilMart POS', version: pkg.version, description: pkg.description,
  author: 'JilMart', license: 'UNLICENSED', main: 'main.cjs', dependencies: APP_DEPS,
};
const pkgFile = path.join(APP, 'package.json');
const before = fs.existsSync(pkgFile) ? fs.readFileSync(pkgFile, 'utf8') : '';
fs.writeFileSync(pkgFile, JSON.stringify(appPkg, null, 2));
const installed = (() => { try { return JSON.parse(before).dependencies; } catch { return null; } })();
if (JSON.stringify(installed) !== JSON.stringify(APP_DEPS) || !fs.existsSync(path.join(APP, 'node_modules/better-sqlite3'))) {
  run('npm install --omit=dev --no-audit --no-fund --no-package-lock', APP);
} else console.log('  up to date');

if (process.argv.includes('--dist') || process.argv.includes('--release')) {
  step('Making the Windows installer');
  fs.mkdirSync(path.join(BUILD, 'resources'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'apps/server/public/icons/icon-512.png'), path.join(BUILD, 'resources/icon.png'));
  const builder = require('electron-builder');
  await builder.build({
    projectDir: DESKTOP,
    publish: process.argv.includes('--release') ? 'always' : 'never',
    config: {
      appId: 'lk.jilmart.pos',
      productName: 'JilMart POS',
      copyright: `Copyright © ${new Date().getFullYear()} JilMart`,
      electronVersion: require('electron/package.json').version,
      directories: { app: APP, output: path.join(DESKTOP, 'release'), buildResources: path.join(BUILD, 'resources') },
      npmRebuild: false,                        // better-sqlite3 13 ships a ready-made binary for Electron's Node
      asar: true,
      asarUnpack: ['node_modules/better-sqlite3/**'],
      extraResources: [{ from: WEB, to: 'web' }],
      win: { target: [{ target: 'nsis', arch: ['x64'] }], icon: path.join(BUILD, 'resources/icon.png') },
      nsis: {
        oneClick: false,
        perMachine: false,                      // installs without an admin password; updates install silently
        allowToChangeInstallationDirectory: true,
        createDesktopShortcut: true,
        createStartMenuShortcut: true,
        shortcutName: 'JilMart POS',
        artifactName: 'JilMart-POS-Setup-${version}.${ext}',
        deleteAppDataOnUninstall: false,        // shop data in ProgramData is never removed by uninstalling
      },
      publish: [{ provider: 'github', owner: 'jiltone', repo: 'JilMart_POS_Systerm', releaseType: 'release' }],
    },
  });
  console.log(`\n✔ Installer: ${path.join(DESKTOP, 'release', `JilMart-POS-Setup-${pkg.version}.exe`)}`);
} else {
  console.log('\n✔ Built. Try it: npm run start -w @jilmart/desktop');
}
