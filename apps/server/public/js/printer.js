/* ── JilMart POS — Receipt printer & cash drawer ───────────────────────────────
   Each till chooses how it prints (saved in this browser, per till):
     browser — normal print dialog (silent when opened with the Till launcher;
               the cash drawer then opens through the Windows printer driver)
     network — Ethernet/Wi-Fi ESC/POS printer; the server sends the bytes
     serial  — USB printer with a COM port, written directly by the browser
   ─────────────────────────────────────────────────────────────────────────── */
'use strict';

// ── ESC/POS command builder ──────────────────────────────────────────────────
class EscPos {
  constructor() { this.b = []; this.raw(0x1b, 0x40); }            // ESC @  reset
  raw(...bytes) { this.b.push(...bytes); return this; }
  text(s) {
    // Thermal printers' built-in fonts are ASCII; swap the box/×/— characters
    const map = { '─': '-', '═': '=', '×': 'x', '—': '-', '·': '.', '…': '...', '’': "'", '‘': "'", '“': '"', '”': '"' };
    for (const ch of String(s)) {
      const c = map[ch] || ch;
      for (const x of c) { const code = x.charCodeAt(0); this.b.push(code < 128 ? code : 63); }
    }
    return this;
  }
  line(s = '') { return this.text(s).raw(0x0a); }
  feed(n = 1)  { return this.raw(0x1b, 0x64, n); }                  // ESC d n
  align(n)     { return this.raw(0x1b, 0x61, n); }                  // 0 left, 1 centre
  bold(on)     { return this.raw(0x1b, 0x45, on ? 1 : 0); }         // ESC E
  barcode128(data) {
    const d = String(data).replace(/[^\x20-\x7e]/g, '');
    const payload = [0x7b, 0x42, ...[...d].map(c => c.charCodeAt(0))]; // {B = code set B
    return this.raw(0x1d, 0x68, 60)                                 // height
               .raw(0x1d, 0x77, 2)                                  // module width
               .raw(0x1d, 0x48, 2)                                  // text below
               .raw(0x1d, 0x6b, 73, payload.length, ...payload);    // GS k CODE128
  }
  qr(data, size = 6) {                                              // GS ( k  QR code (model 2)
    const d = [...String(data)].map(c => c.charCodeAt(0) & 0x7f);
    const len = d.length + 3;
    return this.raw(0x1d, 0x28, 0x6b, 4, 0, 0x31, 0x41, 0x32, 0)       // model 2
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x43, size)          // module size
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x45, 0x31)          // error correction M
               .raw(0x1d, 0x28, 0x6b, len & 0xff, len >> 8, 0x31, 0x50, 0x30, ...d)  // store
               .raw(0x1d, 0x28, 0x6b, 3, 0, 0x31, 0x51, 0x30);         // print
  }
  cut()    { return this.raw(0x1d, 0x56, 66, 0); }                  // GS V B  partial cut + feed
  drawer() { return this.raw(0x1b, 0x70, 0, 25, 250); }             // ESC p  pin 2 pulse
  bytes()  { return new Uint8Array(this.b); }
}

const Printer = (() => {
  const KEY = 'jm_till';
  const DEFAULTS = { name: '', mode: 'browser', printerId: '', baud: 9600, autoPrint: false, drawerOnCash: true };

  function config() {
    try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }; } catch { return { ...DEFAULTS }; }
  }
  function save(cfg) {
    try { localStorage.setItem(KEY, JSON.stringify({ ...config(), ...cfg })); } catch {}
  }
  const direct = () => config().mode !== 'browser';

  // ── USB / COM (Web Serial) ────────────────────────────────────────────────
  // A till may have both a printer and a scale on USB/COM, so each one's port
  // is remembered by its USB vendor/product id.
  let port = null;
  const serialSupported = () => 'serial' in navigator;
  const portInfo = p => { try { const i = p.getInfo(); return { v: i.usbVendorId || 0, p: i.usbProductId || 0 }; } catch { return { v: 0, p: 0 }; } };
  const samePort = (p, info) => !!info && portInfo(p).v === info.v && portInfo(p).p === info.p;
  async function findPort(info, avoid) {
    const ports = await navigator.serial.getPorts();
    return ports.find(p => samePort(p, info)) || ports.find(p => !samePort(p, avoid)) || null;
  }
  async function openPort(p) {
    if (!p.writable) await p.open({ baudRate: Number(config().baud) || 9600 });
    port = p;
    return p;
  }
  async function connectSerial() {
    if (!serialSupported()) throw new Error('USB/COM printing needs Chrome or Edge opened with the JilMart Till launcher');
    const p = await navigator.serial.requestPort();
    if (port && port !== p) { try { await port.close(); } catch {} }
    save({ printerPort: portInfo(p) });
    return openPort(p);
  }
  async function serialWrite(bytes) {
    if (!serialSupported()) throw new Error('USB/COM printing is not available in this browser window');
    if (!port || !port.writable) {
      const p = await findPort(config().printerPort, config().scalePort);
      if (!p) throw new Error('No USB printer connected — open Till Setup and press Connect');
      await openPort(p);
    }
    const w = port.writable.getWriter();
    try { await w.write(bytes); } finally { w.releaseLock(); }
  }

  // ── Network (via server) ──────────────────────────────────────────────────
  function toBase64(bytes) {
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }

  async function send(bytes) {
    const cfg = config();
    if (cfg.mode === 'network') {
      if (!cfg.printerId) throw new Error('Choose a network printer in Till Setup');
      await App.api.post('/api/print', { printer_id: cfg.printerId, data: toBase64(bytes) });
    } else if (cfg.mode === 'serial') {
      await serialWrite(bytes);
    } else {
      throw new Error('This till prints through the browser');
    }
  }

  // Lines that should stand out on paper
  const BOLD = /^\s*(TOTAL|NET SALES|REFUNDED|OVER by|SHORT by|BALANCED|Z-REPORT|REFUND \/ RETURN|\*\*)/;

  function receiptBytes(text, { barcode = '', qr = '', drawer = false } = {}) {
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

  // Prints text on a direct printer. Returns false when this till uses the
  // browser print dialog, so the caller can fall back to window.print().
  async function print(text, opts = {}) {
    if (!direct()) return false;
    await send(receiptBytes(text, opts));
    return true;
  }

  async function openDrawer() {
    if (!direct()) throw new Error('In browser-print mode the drawer opens through the Windows printer driver');
    await send(new EscPos().drawer().bytes());
  }

  return { config, save, direct, serialSupported, connectSerial, print, openDrawer, receiptBytes,
           portInfo, findPort };
})();

// ── Weighing scale on USB / COM ──────────────────────────────────────────────
// Most retail scales send lines like "ST,GS,  1.250kg" or "  1.250". Some only
// answer when asked ("W", "P" or ENQ) — set that in Till Setup.
const Scale = (() => {
  let port = null;
  const configured = () => !!Printer.config().scalePort && Printer.serialSupported();

  async function connect() {
    if (!Printer.serialSupported()) throw new Error('Scales need Chrome or Edge opened with the JilMart Till launcher');
    const p = await navigator.serial.requestPort();
    Printer.save({ scalePort: Printer.portInfo(p) });
    port = p;
    return p;
  }

  async function open() {
    const cfg = Printer.config();
    if (!port) port = await Printer.findPort(cfg.scalePort, cfg.printerPort);
    if (!port) throw new Error('Scale not connected — open Till Setup and press Connect scale');
    if (!port.readable) await port.open({ baudRate: Number(cfg.scaleBaud) || 9600 });
    return port;
  }

  // Reads for up to `ms` and returns the last weight seen, in kg
  async function read(ms = 1500) {
    const p = await open();
    const cmd = Printer.config().scaleCmd;
    if (cmd) {
      const w = p.writable.getWriter();
      try { await w.write(cmd === 'ENQ' ? new Uint8Array([0x05]) : new TextEncoder().encode(cmd + '\r\n')); }
      finally { w.releaseLock(); }
    }
    const reader = p.readable.getReader();
    const dec = new TextDecoder();
    let text = '';
    const stop = setTimeout(() => reader.cancel().catch(() => {}), ms);
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        text += dec.decode(value);
        if (text.length > 4000) text = text.slice(-1000);
        // Stop early once we have a stable ("ST") reading or two full lines
        if (/ST[^\n]*\d+\.\d+/.test(text) || (text.match(/\d+\.\d+[^\n]*\r?\n/g) || []).length >= 2) break;
      }
    } finally {
      clearTimeout(stop);
      try { reader.releaseLock(); } catch {}
    }
    const nums = text.match(/-?\d+\.\d+/g);
    if (!nums) throw new Error('No weight received — check the cable and the scale settings');
    let kg = parseFloat(nums[nums.length - 1]);
    if (/\d\s*g\b/i.test(text) && !/kg/i.test(text)) kg = kg / 1000;   // scale reports grams
    if (!(kg > 0)) throw new Error('Put the item on the scale');
    return Math.round(kg * 1000) / 1000;
  }

  return { configured, connect, read };
})();
