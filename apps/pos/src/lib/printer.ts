// Receipt printer, cash drawer and weighing scale.
//
// Each till chooses how it prints (saved on that computer, same "jm_till"
// settings as the older checkout, so a set-up till keeps working):
//   browser — normal print window (silent when opened with the Till launcher;
//             the drawer then opens through the Windows printer driver)
//   network — Ethernet/Wi-Fi ESC/POS printer; the server sends the bytes
//   serial  — USB printer with a COM port, written directly by the browser
import { post } from '../api/client';

// ── ESC/POS commands ─────────────────────────────────────────────────────────
// Thermal printers' built-in fonts are ASCII; box lines etc. are swapped.
const ASCII: Record<string, string> = { '─': '-', '═': '=', '×': 'x', '—': '-', '·': '.', '…': '...', '’': "'", '‘': "'", '“': '"', '”': '"', '−': '-' };

export class EscPos {
  private b: number[] = [0x1b, 0x40];                                     // ESC @  reset
  raw(...bytes: number[]) { this.b.push(...bytes); return this; }
  text(s: string) {
    for (const ch of s) for (const x of ASCII[ch] ?? ch) { const c = x.charCodeAt(0); this.b.push(c < 128 ? c : 63); }
    return this;
  }
  line(s = '') { return this.text(s).raw(0x0a); }
  feed(n = 1) { return this.raw(0x1b, 0x64, n); }                          // ESC d n
  align(n: 0 | 1 | 2) { return this.raw(0x1b, 0x61, n); }                  // left / centre / right
  bold(on: boolean) { return this.raw(0x1b, 0x45, on ? 1 : 0); }           // ESC E
  barcode128(data: string) {
    const d = [...data.replace(/[^\x20-\x7e]/g, '')].map(c => c.charCodeAt(0));
    const payload = [0x7b, 0x42, ...d];                                     // {B = code set B
    return this.raw(0x1d, 0x68, 60, 0x1d, 0x77, 2, 0x1d, 0x48, 2)          // height, width, text below
               .raw(0x1d, 0x6b, 73, payload.length, ...payload);           // GS k CODE128
  }
  qr(data: string, size = 6) {                                              // GS ( k  model 2
    const d = [...data].map(c => c.charCodeAt(0) & 0x7f);
    const len = d.length + 3;
    return this.raw(0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0)
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, size)
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31)
               .raw(0x1d, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...d)
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);
  }
  cut() { return this.raw(0x1d, 0x56, 66, 0); }                            // GS V B
  drawer() { return this.raw(0x1b, 0x70, 0, 25, 250); }                     // ESC p  pin 2 pulse
  bytes() { return new Uint8Array(this.b); }
}

// Lines that should stand out on paper
const BOLD = /^\s*(TOTAL|NET SALES|REFUNDED|OVER by|SHORT by|BALANCED|Z-REPORT|REFUND \/ RETURN|\*\*)/;

export interface PrintOptions { barcode?: string; qr?: string; drawer?: boolean }

export function receiptBytes(text: string, { barcode = '', qr = '', drawer = false }: PrintOptions = {}) {
  const e = new EscPos();
  text.split('\n').forEach((l, i) => {
    const b = i === 0 || BOLD.test(l);
    if (b) e.bold(true);
    e.line(l);
    if (b) e.bold(false);
  });
  if (barcode) e.feed(1).align(1).barcode128(barcode).align(0);
  if (qr) e.feed(1).align(1).line('Scan for your digital receipt').qr(qr).align(0);
  e.feed(4).cut();
  if (drawer) e.drawer();
  return e.bytes();
}

// ── This till's setup ────────────────────────────────────────────────────────
export type PrintMode = 'browser' | 'network' | 'serial';
interface PortId { v: number; p: number }
export interface TillConfig {
  name: string;
  mode: PrintMode;
  printerId: string;
  baud: number;
  autoPrint: boolean;
  drawerOnCash: boolean;
  scaleBaud: number;
  scaleCmd: '' | 'W' | 'P' | 'ENQ';
  printerPort?: PortId;
  scalePort?: PortId;
  windowsPrinter: string;     // desktop app: Windows printer for silent printing ('' = default)
}

const KEY = 'jm_till';
const DEFAULTS: TillConfig = { name: '', mode: 'browser', printerId: '', baud: 9600, autoPrint: false, drawerOnCash: true, scaleBaud: 9600, scaleCmd: '', windowsPrinter: '' };

export function tillConfig(): TillConfig {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
}
export function saveTill(change: Partial<TillConfig>) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...tillConfig(), ...change })); } catch { /* storage blocked */ }
}
export const directPrinting = () => tillConfig().mode !== 'browser';

// ── USB / COM ports (Web Serial) ─────────────────────────────────────────────
// A till may have both a printer and a scale on USB/COM; each port is
// remembered by its USB vendor/product id.
export const serialSupported = () => typeof navigator !== 'undefined' && !!navigator.serial;
const portId = (p: SerialPort): PortId => { const i = p.getInfo(); return { v: i.usbVendorId || 0, p: i.usbProductId || 0 }; };
const samePort = (p: SerialPort, id?: PortId) => !!id && portId(p).v === id.v && portId(p).p === id.p;

async function findPort(want?: PortId, avoid?: PortId): Promise<SerialPort | null> {
  const ports = await navigator.serial!.getPorts();
  return ports.find(p => samePort(p, want)) || ports.find(p => !samePort(p, avoid)) || null;
}

let printerPort: SerialPort | null = null;

export async function connectSerialPrinter() {
  if (!serialSupported()) throw new Error('USB/COM printing needs Chrome or Edge opened with the JilMart Till launcher');
  const p = await navigator.serial!.requestPort();
  if (printerPort && printerPort !== p) { try { await printerPort.close(); } catch { /* already closed */ } }
  saveTill({ printerPort: portId(p) });
  if (!p.writable) await p.open({ baudRate: tillConfig().baud || 9600 });
  printerPort = p;
}

async function serialWrite(bytes: Uint8Array) {
  if (!serialSupported()) throw new Error('USB/COM printing is not available in this browser window');
  if (!printerPort || !printerPort.writable) {
    const cfg = tillConfig();
    const p = await findPort(cfg.printerPort, cfg.scalePort);
    if (!p) throw new Error('No USB printer connected — open Till Setup and press Connect printer');
    if (!p.writable) await p.open({ baudRate: cfg.baud || 9600 });
    printerPort = p;
  }
  const w = printerPort.writable!.getWriter();
  try { await w.write(bytes); } finally { w.releaseLock(); }
}

function toBase64(bytes: Uint8Array) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export async function sendToPrinter(bytes: Uint8Array) {
  const cfg = tillConfig();
  if (cfg.mode === 'network') {
    if (!cfg.printerId) throw new Error('Choose a network printer in Till Setup');
    await post('/api/print', { printer_id: cfg.printerId, data: toBase64(bytes) });
  } else if (cfg.mode === 'serial') {
    await serialWrite(bytes);
  } else {
    throw new Error('This till prints through the browser');
  }
}

export const printDirect = (text: string, opts?: PrintOptions) => sendToPrinter(receiptBytes(text, opts));

export async function openDrawer() {
  if (!directPrinting()) throw new Error('With the Windows printer, the drawer opens through the printer driver');
  await sendToPrinter(new EscPos().drawer().bytes());
}

// ── Weighing scale on USB / COM ──────────────────────────────────────────────
// Most retail scales send lines like "ST,GS,  1.250kg" or "  1.250"; some only
// answer when asked ("W", "P" or ENQ).
let scalePort: SerialPort | null = null;
export const scaleConfigured = () => !!tillConfig().scalePort && serialSupported();

export async function connectScale() {
  if (!serialSupported()) throw new Error('Scales need Chrome or Edge opened with the JilMart Till launcher');
  const p = await navigator.serial!.requestPort();
  saveTill({ scalePort: portId(p) });
  scalePort = p;
}

// Pulls the weight in kg out of whatever the scale sent
export function parseScaleText(text: string): number {
  const nums = text.match(/-?\d+\.\d+/g);
  if (!nums) throw new Error('No weight received — check the cable and the scale settings');
  let kg = parseFloat(nums[nums.length - 1]);
  if (/\d\s*g\b/i.test(text) && !/kg/i.test(text)) kg /= 1000;   // scale reports grams
  if (!(kg > 0)) throw new Error('Put the item on the scale');
  return Math.round(kg * 1000) / 1000;
}

export async function readScale(ms = 1500): Promise<number> {
  const cfg = tillConfig();
  if (!scalePort) scalePort = await findPort(cfg.scalePort, cfg.printerPort);
  if (!scalePort) throw new Error('Scale not connected — open Till Setup and press Connect scale');
  if (!scalePort.readable) await scalePort.open({ baudRate: cfg.scaleBaud || 9600 });
  if (cfg.scaleCmd) {
    const w = scalePort.writable!.getWriter();
    try { await w.write(cfg.scaleCmd === 'ENQ' ? new Uint8Array([0x05]) : new TextEncoder().encode(cfg.scaleCmd + '\r\n')); }
    finally { w.releaseLock(); }
  }
  const reader = scalePort.readable!.getReader();
  const dec = new TextDecoder();
  let text = '';
  const stop = setTimeout(() => { reader.cancel().catch(() => {}); }, ms);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += dec.decode(value);
      if (text.length > 4000) text = text.slice(-1000);
      // Stop early on a stable ("ST") reading or two complete lines
      if (/ST[^\n]*\d+\.\d+/.test(text) || (text.match(/\d+\.\d+[^\n]*\r?\n/g) || []).length >= 2) break;
    }
  } finally {
    clearTimeout(stop);
    try { reader.releaseLock(); } catch { /* cancelled */ }
  }
  return parseScaleText(text);
}

// ── Browser printing (fallback / "browser" mode) ─────────────────────────────
// The JilMart desktop app, when the POS runs inside it
export const desktop = () => (typeof window !== 'undefined' ? window.jmDesktop : undefined);

// A whole page for the desktop app's silent printing (same look as #print-root)
export const printDocument = (html: string) => `<!DOCTYPE html><html><head><meta charset="utf-8"><style>
@page { margin: 0 } body { margin: 0; padding: 2mm 1mm }
pre { font-family: 'Courier New', monospace; font-size: 11px; margin: 0; white-space: pre }
.print-qr svg { width: 110px; height: 110px; display: block; margin: 6px auto }
</style></head><body>${html}</body></html>`;

// Windows printer: silently in the desktop app, otherwise the print window
export async function browserPrint(html: string) {
  const d = desktop();
  if (d) { await d.print(printDocument(html), { deviceName: tillConfig().windowsPrinter }); return; }
  const root = document.getElementById('print-root');
  if (root) root.innerHTML = html;
  window.print();
}
