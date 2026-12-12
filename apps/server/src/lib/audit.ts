import type { Request } from 'express';
import db from '../db';

const ins = db.prepare(`INSERT INTO audit_log (cashier_id,action,entity,entity_id,details,ip)
                        VALUES (?,?,?,?,?,?)`);

// Records who did what. Never throws — auditing must not break a sale.
function audit(req: Request | null | undefined, action: string, entity: string | null = null,
               entityId: number | bigint | null = null, details: unknown = null): void {
  try {
    ins.run(req?.user?.id ?? null, action, entity, entityId,
            details == null ? null : JSON.stringify(details), req?.ip ?? null);
  } catch (e) { console.error('audit failed:', (e as Error).message); }
}

export = audit;
