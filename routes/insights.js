const express = require('express');
const router  = express.Router();
const insights = require('../lib/insights');
const ai = require('../lib/ai');
const audit = require('../lib/audit');
const { requireRole } = require('../lib/auth');

router.use(requireRole('supervisor'));

router.get('/overview', (req, res) => res.json(insights.overview()));

router.get('/forecast', (req, res) => {
  res.json(insights.forecast({ days: req.query.days, supplierId: req.query.supplier_id ? Number(req.query.supplier_id) : null }));
});

router.get('/slow', (req, res) => res.json(insights.slowMovers(req.query.days)));

router.get('/abc', (req, res) => res.json(insights.abc(req.query.days)));

router.get('/ai-status', (req, res) => res.json({ enabled: ai.enabled(), configured: ai.configured() }));

router.post('/ai-briefing', async (req, res, next) => {
  try {
    const r = await ai.briefing();
    if (!r.cached) audit(req, 'AI_BRIEFING');
    res.json(r);
  } catch (e) { next(e); }
});

module.exports = router;
