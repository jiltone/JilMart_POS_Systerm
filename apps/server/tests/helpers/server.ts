// Starts a real JilMart server for a test file: its own free port, its own
// brand-new database in a temp folder. Nothing touches the live shop data.
import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const SERVER_DIR = path.resolve(__dirname, '..', '..');

export interface ApiResult<T = any> { status: number; body: T }

export interface TestServer {
  base: string;
  dbPath: string;
  dir: string;
  api<T = any>(method: string, url: string, body?: unknown, token?: string): Promise<ApiResult<T>>;
  login(name: string, pin: string): Promise<string>;
  userId(name: string): Promise<number>;
  stop(): Promise<void>;
}

export async function freePort(): Promise<number> {
  const s = net.createServer();
  await new Promise<void>(r => s.listen(0, '127.0.0.1', r));
  const port = (s.address() as net.AddressInfo).port;
  await new Promise(r => s.close(r));
  return port;
}

export async function startServer(extraEnv: Record<string, string> = {}): Promise<TestServer> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'jilmart-test-'));
  const dbPath = path.join(dir, 'test.db');
  const port = await freePort();
  const base = `http://127.0.0.1:${port}`;

  // JILMART_TEST_BUNDLE=<server.cjs> runs the same tests against the server
  // packed in the desktop app, inside Electron's own Node (see apps/desktop)
  const bundle = process.env.JILMART_TEST_BUNDLE;
  const [cmd, args] = bundle
    ? [process.env.JILMART_TEST_ELECTRON || process.execPath, [bundle]]
    : [process.execPath, ['--import', 'tsx', 'src/index.ts']];
  const child: ChildProcess = spawn(cmd, args, {
    cwd: SERVER_DIR,
    env: {
      ...process.env,
      ...(bundle ? { ELECTRON_RUN_AS_NODE: '1' } : {}),
      PORT: String(port),
      DB_PATH: dbPath,
      DATA_DIR: dir,
      BACKUP_DIR: path.join(dir, 'backups'),
      ANTHROPIC_API_KEY: '',          // never call a real AI service from tests
      ANTHROPIC_AUTH_TOKEN: '',
      ...extraEnv,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  child.stdout!.on('data', d => { log += d; });
  child.stderr!.on('data', d => { log += d; });

  const started = Date.now();
  for (;;) {
    try { if ((await fetch(base + '/api/health')).ok) break; } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() - started > 30000)
      throw new Error('Test server did not start:\n' + log);
    await new Promise(r => setTimeout(r, 200));
  }

  async function api<T = any>(method: string, url: string, body?: unknown, token?: string): Promise<ApiResult<T>> {
    const r = await fetch(base + url, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let parsed: any = text;
    try { parsed = JSON.parse(text); } catch { /* HTML or empty */ }
    return { status: r.status, body: parsed };
  }

  async function userId(name: string): Promise<number> {
    const users = (await api<{ id: number; name: string }[]>('GET', '/api/auth/users')).body;
    const u = users.find(x => x.name.startsWith(name));
    if (!u) throw new Error('No user ' + name);
    return u.id;
  }

  async function login(name: string, pin: string): Promise<string> {
    const r = await api('POST', '/api/auth/login', { cashier_id: await userId(name), pin });
    if (r.status !== 200) throw new Error(`Login ${name} failed: ${JSON.stringify(r.body)}`);
    return r.body.token;
  }

  async function stop() {
    if (child.exitCode === null) {
      child.kill();
      await new Promise(r => child.once('exit', r));
    }
    try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* Windows may hold the file briefly */ }
  }

  return { base, dbPath, dir, api, login, userId, stop };
}

export const c2 = (n: number) => Math.round(n * 100) / 100;
