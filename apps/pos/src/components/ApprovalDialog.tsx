// Supervisor PIN prompt (manager override) for big discounts, refunds, voids.
import { useEffect, useState } from 'react';
import { get } from '../api/client';
import type { LoginUser } from '../api/types';
import { useUi } from '../store/ui';
import { Modal } from './Modal';

export function ApprovalDialog() {
  const req = useUi(s => s.approval);
  const answer = useUi(s => s.answerApproval);
  const [users, setUsers] = useState<LoginUser[]>([]);
  const [who, setWho] = useState<number>(0);
  const [pin, setPin] = useState('');

  useEffect(() => {
    if (!req) return;
    setPin('');
    get<LoginUser[]>('/api/auth/users').then(list => {
      const sup = list.filter(u => u.role !== 'cashier');
      setUsers(sup);
      setWho(w => w || sup[0]?.id || 0);
    }).catch(() => setUsers([]));
  }, [req]);

  if (!req) return null;
  const ok = () => { if (who && pin) answer({ approver_id: who, approver_pin: pin }); };

  return (
    <Modal title="🔐 Supervisor approval" size="sm" onClose={() => answer(null)}
      footer={<>
        <button className="btn btn-secondary" onClick={() => answer(null)}>Cancel</button>
        <button className="btn btn-primary" onClick={ok} disabled={!who || pin.length < 4}>Approve</button>
      </>}>
      <p className="muted mb-12">{req.message}</p>
      <label className="field">
        <span>Supervisor</span>
        <select value={who} onChange={e => setWho(Number(e.target.value))}>
          {users.map(u => <option key={u.id} value={u.id}>{u.name} ({u.role})</option>)}
        </select>
      </label>
      <label className="field">
        <span>PIN</span>
        <input type="password" inputMode="numeric" maxLength={4} autoFocus value={pin}
          onChange={e => setPin(e.target.value.replace(/\D/g, ''))}
          onKeyDown={e => { if (e.key === 'Enter') ok(); }} />
      </label>
      {req.error && <p className="error-text">{req.error}</p>}
    </Modal>
  );
}
