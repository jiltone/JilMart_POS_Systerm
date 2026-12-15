import { useEffect } from 'react';
import { setConnectionHandler, setLoggedOutHandler } from './api/client';
import { Attendance } from './backoffice/Attendance';
import { Customers } from './backoffice/Customers';
import { can } from './backoffice/common';
import { Insights } from './backoffice/Insights';
import { Inventory } from './backoffice/Inventory';
import { Layout, NAV, NoAccess, OptionOff } from './backoffice/Layout';
import { Owner } from './backoffice/Owner';
import { Promotions } from './backoffice/Promotions';
import { Purchasing } from './backoffice/Purchasing';
import { Reports } from './backoffice/Reports';
import { Settings } from './backoffice/Settings';
import { ApprovalDialog } from './components/ApprovalDialog';
import { Toasts } from './components/Toasts';
import { Checkout } from './checkout/Checkout';
import { useRoute } from './router';
import { CustomerDisplay } from './screens/CustomerDisplay';
import { Login } from './screens/Login';
import { usePos } from './store/pos';

const SCREENS: Record<string, () => React.JSX.Element> = {
  inventory: Inventory, promotions: Promotions, purchasing: Purchasing, customers: Customers,
  insights: Insights, reports: Reports, settings: Settings, attendance: Attendance,
};

export function App() {
  const route = useRoute();
  // The customer display needs no login and talks only to the till beside it
  if (route === 'display') return <CustomerDisplay />;
  return <PosApp route={route} />;
}

function PosApp({ route }: { route: string }) {
  const user = usePos(s => s.user);

  useEffect(() => {
    setLoggedOutHandler(() => usePos.getState().setUser(null));
    setConnectionHandler(online => usePos.getState().setOnline(online));
    // Cache the app so a till can reload it while the server is down.
    // Browsers allow this on localhost/HTTPS or via the till launcher.
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('/sw.js').catch(() => { /* not available */ });
    }
  }, []);
  useEffect(() => { if (user) void usePos.getState().loadAll(); }, [user]);

  let screen: React.ReactNode;
  if (!user) screen = <Login />;
  else if (route === 'owner') screen = can(user.role, 'supervisor') ? <Owner /> : <Layout route={route} title="Owner view"><NoAccess /></Layout>;
  else if (SCREENS[route]) {
    const nav = NAV.find(n => n.id === route)!;
    const Screen = SCREENS[route];
    const optionOff = !!nav.option && usePos.getState().settings[nav.option] !== '1';
    screen = <Layout route={route} title={nav.label}>{optionOff ? <OptionOff /> : can(user.role, nav.need) ? <Screen key={route} /> : <NoAccess />}</Layout>;
  } else screen = <Checkout />;

  return (
    <>
      {screen}
      <ApprovalDialog />
      <Toasts />
    </>
  );
}
