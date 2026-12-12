// Pick your name, then type your 4-digit PIN (on screen or keyboard).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, get, post, session } from '../api/client';
import type { LoginUser, User } from '../api/types';
import { usePos } from '../store/pos';

export function Login() {
  const [users, setUsers] = useState<LoginUser[] | null>(null);
  const [chosen, setChosen] = useState<LoginUser | null>(null);
  const [pin, setPinState] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pinRef = useRef('');
  const setUser = usePos(s => s.setUser);

  const setPin = (v: string) => { pinRef.current = v; setPinState(v); };

  useEffect(() => {
    get<LoginUser[]>('/api/auth/users').then(setUsers).catch(() => setError('Cannot reach the POS server'));
  }, []);

  const submit = useCallback(async (code: string) => {
    if (!chosen) return;
    setBusy(true);
    try {
      const r = await post<{ token: string; user: User }>('/api/auth/login', { cashier_id: chosen.id, pin: code });
      session.save(r.token, r.user);
      setUser(r.user);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 429 ? e.message : 'Incorrect PIN. Try again.');
      setPin('');
    } finally { setBusy(false); }
  }, [chosen, setUser]);

  const press = useCallback((d: string) => {
    if (busy || pinRef.current.length >= 4) return;
    setError('');
    const next = pinRef.current + d;
    setPin(next);
    if (next.length === 4) void submit(next);
  }, [busy, submit]);

  const back = () => { setChosen(null); setPin(''); };

  useEffect(() => {
    if (!chosen) return;
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === 'Backspace') setPin(pinRef.current.slice(0, -1));
      else if (e.key === 'Escape') back();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [chosen, press]);

  return (
    <div className="login">
      <div className="login-card">
        <div className="login-logo">🛒</div>
        <h1>JilMart POS</h1>
        {!chosen ? (
          <>
            <p className="muted">Select your name to begin</p>
            <div className="user-list">
              {users === null && !error && <p className="muted">Loading…</p>}
              {users?.map(u => (
                <button key={u.id} className="user-item" onClick={() => { setChosen(u); setPin(''); setError(''); }}>
                  <span className="avatar">{u.name[0]?.toUpperCase()}</span>
                  <span className="user-name">{u.name}<small>{u.role}</small></span>
                </button>
              ))}
            </div>
          </>
        ) : (
          <>
            <p className="login-hi">Hi, <strong>{chosen.name}</strong>! Enter your PIN</p>
            <div className="pin-dots" aria-label={`${pin.length} of 4 digits entered`}>
              {[0, 1, 2, 3].map(i => <span key={i} className={i < pin.length ? 'dot filled' : 'dot'} />)}
            </div>
            <div className="pin-pad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map(d => <button key={d} onClick={() => press(d)} disabled={busy}>{d}</button>)}
              <button className="pin-aux" onClick={() => setPin('')}>CLR</button>
              <button onClick={() => press('0')} disabled={busy}>0</button>
              <button className="pin-aux" onClick={() => setPin(pinRef.current.slice(0, -1))} aria-label="Delete">⌫</button>
            </div>
            <button className="btn btn-secondary w-full" onClick={back}>← Back</button>
          </>
        )}
        {error && <p className="error-text">{error}</p>}
      </div>
    </div>
  );
}
