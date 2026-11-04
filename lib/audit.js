const db = require('../database/db');

const ins = db.prepare(`INSERT INTO audit_log (cashier_id,action,entity,entity_id,details,ip)
                        VALUES (?,?,?,?,?,?)`);

// Records who did what. Never throws — auditing must not break a sale.
function audit(req, action, entity = null, entityId = null, details = null) {
  try {
    ins.run(req?.user?.id ?? null, action, entity, entityId,
            details == null ? null : JSON.stringify(details), req?.ip ?? null);
  } catch (e) { console.error('audit failed:', e.message); }
}

module.exports = audit;
