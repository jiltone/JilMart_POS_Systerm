import { useEffect } from 'react';
import { setConnectionHandler, setLoggedOutHandler } from './api/client';
import { ApprovalDialog } from './components/ApprovalDialog';
import { Toasts } from './components/Toasts';
import { Checkout } from './checkout/Checkout';
import { Login } from './screens/Login';
import { usePos } from './store/pos';

export function App() {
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

  return (
    <>
      {user ? <Checkout /> : <Login />}
      <ApprovalDialog />
      <Toasts />
    </>
  );
}
