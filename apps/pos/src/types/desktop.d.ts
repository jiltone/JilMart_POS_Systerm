// What the JilMart desktop app (apps/desktop, preload.ts) adds to the page.
// Absent in a normal browser.
export interface DesktopPrinter { name: string; displayName: string; isDefault: boolean }
export interface DesktopInfo { version: string; mode?: 'server' | 'till'; dataDir: string; addresses: string[]; port?: number }
export interface UpdateStatus { status: string; version?: string }

export interface JmDesktop {
  isDesktop: true;
  info(): Promise<DesktopInfo>;
  printers(): Promise<DesktopPrinter[]>;
  print(html: string, opts?: { deviceName?: string }): Promise<boolean>;
  openSettings(): Promise<void>;
  checkForUpdates(): Promise<UpdateStatus | null>;
}

declare global {
  interface Window { jmDesktop?: JmDesktop }
}
