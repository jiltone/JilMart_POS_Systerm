// The back office frame: menu on the left, the chosen screen on the right.
import { useEffect, useState, type ReactNode } from 'react';
import type { Role } from '../api/types';
import { linkProps } from '../router';
import { usePos } from '../store/pos';
import { can } from './common';

export interface NavItem { id: string; label: string; icon: string; need: Role; option?: string }   // option: a setting that must be '1'

export const NAV: NavItem[] = [
  { id: 'inventory',  label: 'Inventory',  icon: '📦', need: 'cashier' },
  { id: 'promotions', label: 'Promotions', icon: '🏷️', need: 'supervisor' },
  { id: 'purchasing', label: 'Purchasing', icon: '🚚', need: 'supervisor' },
  { id: 'customers',  label: 'Customers',  icon: '👥', need: 'supervisor' },
  { id: 'attendance', label: 'Attendance', icon: '🕒', need: 'supervisor', option: 'attendance_enabled' },
  { id: 'insights',   label: 'Insights',   icon: '🧠', need: 'supervisor' },
  { id: 'reports',    label: 'Reports',    icon: '📊', need: 'supervisor' },
  { id: 'owner',      label: 'Owner view', icon: '📱', need: 'supervisor' },
  { id: 'settings',   label: 'Settings',   icon: '⚙️', need: 'admin' },
];

export function Layout({ route, title, children }: { route: string; title: string; children: ReactNode }) {
  const user = usePos(s => s.user);
  const online = usePos(s => s.online);
  const settings = usePos(s => s.settings);
  const store = settings.store_name;
  const [open, setOpen] = useState(false);

  useEffect(() => { setOpen(false); }, [route]);
  useEffect(() => { document.title = `${title} — ${store || 'JilMart'} POS`; }, [title, store]);

  return (
    <div className={open ? 'bo bo-menu-open' : 'bo'}>
      <aside className="bo-side" aria-label="Main menu">
        <div className="bo-brand"><span className="brand-icon">🛒</span><span>{store || 'JilMart'}<small>Back office</small></span></div>
        <nav>
          <a className="bo-nav bo-till" {...linkProps('/app/')}><span>⊞</span>Checkout</a>
          <div className="bo-nav-title">Management</div>
          {NAV.filter(n => can(user?.role, n.need) && (!n.option || settings[n.option] === '1')).map(n => (
            <a key={n.id} className={route === n.id ? 'bo-nav on' : 'bo-nav'} aria-current={route === n.id ? 'page' : undefined} {...linkProps(n.id)}>
              <span>{n.icon}</span>{n.label}
            </a>
          ))}
        </nav>
        <button className="bo-user" onClick={() => { if (confirm('Log out?')) void usePos.getState().logout(); }} title="Log out">
          <span className="avatar">{user?.name[0]?.toUpperCase()}</span>
          <span className="grow">{user?.name}<small>{user?.role}</small></span>
          <span aria-hidden>⎋</span>
        </button>
      </aside>
      <div className="bo-scrim" onClick={() => setOpen(false)} />
      <div className="bo-main">
        <header className="bo-top">
          <button className="bo-burger" onClick={() => setOpen(o => !o)} aria-label="Menu">☰</button>
          <div className="bo-title">{title}</div>
          <span className={online ? 'pill pill-ok' : 'pill pill-bad'}>{online ? '● Online' : '● Offline'}</span>
        </header>
        <main className="bo-body">{children}</main>
      </div>
    </div>
  );
}

export function NoAccess() {
  return (
    <div className="card card-body center">
      <h2>No access</h2>
      <p className="muted">Your role can't open this screen. Ask a supervisor or the admin.</p>
      <a className="btn btn-primary" {...linkProps('/app/')}>Back to checkout</a>
    </div>
  );
}

export function OptionOff() {
  return (
    <div className="card card-body center">
      <h2>This feature is turned off</h2>
      <p className="muted">The admin can turn it on in Settings → Store.</p>
      <a className="btn btn-primary" {...linkProps('settings')}>Open Settings</a>
    </div>
  );
}
