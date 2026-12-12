import { useEffect } from 'react';
import { setLoggedOutHandler } from './api/client';
import { ApprovalDialog } from './components/ApprovalDialog';
import { Toasts } from './components/Toasts';
import { Checkout } from './checkout/Checkout';
import { Login } from './screens/Login';
import { usePos } from './store/pos';

export function App() {
  const user = usePos(s => s.user);

  useEffect(() => { setLoggedOutHandler(() => usePos.getState().setUser(null)); }, []);
  useEffect(() => { if (user) void usePos.getState().loadAll(); }, [user]);

  return (
    <>
      {user ? <Checkout /> : <Login />}
      <ApprovalDialog />
      <Toasts />
    </>
  );
}
