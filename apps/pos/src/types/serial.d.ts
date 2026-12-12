// Minimal Web Serial API types (USB/COM receipt printers and scales).
// Chrome/Edge only, and only on localhost/HTTPS or via the till launcher.
export {};

declare global {
  interface SerialPortInfo { usbVendorId?: number; usbProductId?: number }
  interface SerialPort {
    open(options: { baudRate: number }): Promise<void>;
    close(): Promise<void>;
    readonly readable: ReadableStream<Uint8Array> | null;
    readonly writable: WritableStream<Uint8Array> | null;
    getInfo(): SerialPortInfo;
  }
  interface Serial {
    requestPort(options?: unknown): Promise<SerialPort>;
    getPorts(): Promise<SerialPort[]>;
  }
  interface Navigator { readonly serial?: Serial }
}
