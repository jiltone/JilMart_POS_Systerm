// Optional AI daily briefing (Claude). Off unless an admin turns it on in
// Settings AND the server has Anthropic credentials (ANTHROPIC_API_KEY in .env).
// Only shop totals and product names are sent — never customer details.
const Anthropic = require('@anthropic-ai/sdk').default;
const db = require('../database/db');
const insights = require('./insights');

const MODEL = 'claude-opus-5-5';
let client = null;
let cache = { key: null, at: 0, text: null };

const enabled = () => db.prepare("SELECT value FROM settings WHERE key='ai_enabled'").get()?.value === '1';
const configured = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

function facts() {
  const day = (offset) => {
    const d = new Date(Date.now() + offset * 86400000);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const sales = d => db.prepare(`SELECT COUNT(*) as bills, ROUND(COALESCE(SUM(total_amount),0),2) as total,
      ROUND(COALESCE(SUM(promo_savings),0),2) as promo_savings FROM transactions
      WHERE status!='VOIDED' AND DATE(created_at,'localtime')=?`).get(d);
  const today = day(0);
  const ov = insights.overview();
  return {
    store: db.prepare("SELECT value FROM settings WHERE key='store_name'").get()?.value || 'JilMart',
    now: new Date().toLocaleString('en-GB', { timeZone: 'Asia/Colombo' }),
    currency: 'LKR',
    today: sales(today),
    yesterday: sales(day(-1)),
    same_day_last_week: sales(day(-7)),
    refunds_today: db.prepare(`SELECT COUNT(*) as n, ROUND(COALESCE(SUM(amount),0),2) as total FROM refunds
                                WHERE DATE(created_at,'localtime')=?`).get(today),
    voids_today: db.prepare(`SELECT COUNT(*) as n FROM transactions WHERE status='VOIDED' AND DATE(created_at,'localtime')=?`).get(today).n,
    cash_variances_today: db.prepare(`SELECT c.name as cashier, s.variance FROM shifts s JOIN cashiers c ON c.id=s.cashier_id
                                      WHERE s.status='CLOSED' AND DATE(s.closed_at,'localtime')=? AND ABS(s.variance)>=1`).all(today),
    top_products_today: db.prepare(`SELECT COALESCE(ti.description,p.name) as name, ROUND(SUM(ti.quantity*COALESCE(ti.units_per,1)),3) as qty
      FROM transaction_items ti JOIN transactions t ON t.id=ti.transaction_id JOIN products p ON p.id=ti.product_id
      WHERE t.status!='VOIDED' AND DATE(t.created_at,'localtime')=? GROUP BY p.id ORDER BY qty DESC LIMIT 5`).all(today),
    stock: { value_at_cost: ov.stock_value, dead_stock_value: ov.dead_stock_value, dead_stock_items: ov.dead_stock_count,
             urgent_reorders: ov.urgent, reorders_due: ov.reorder, expiring_within_7_days: ov.expiring_7d,
             likely_stockouts_7_days: ov.stockouts_7d.slice(0, 8) },
  };
}

const SYSTEM = `You write a short daily business briefing for the owner of a Sri Lankan supermarket.
Use only the numbers in the data given; never invent figures. Amounts are in LKR.
Write plain, simple English (the owner may not be a native speaker), at most 150 words:
first one sentence on how today is going compared with yesterday and the same day last week,
then 3–5 short bullet points with the most useful things to act on (stock to reorder, expiring stock,
cash shortages, refunds/voids, dead stock). If something looks unusual, say so plainly.`;

async function briefing() {
  if (!enabled()) throw { status: 400, error: 'AI briefing is turned off (Settings → Messages & Payments)' };
  if (!configured()) throw { status: 400, error: 'Add ANTHROPIC_API_KEY to the server .env file to use the AI briefing' };
  const data = facts();
  const key = JSON.stringify(data.today) + data.now.slice(0, 15);
  if (cache.text && Date.now() - cache.at < 10 * 60 * 1000 && cache.key === key) return { text: cache.text, cached: true };

  client = client || new Anthropic({ timeout: 60 * 1000, maxRetries: 2 });
  let res;
  try {
    res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      output_config: { effort: 'low' },            // a short summary needs little deliberation
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',                          // if this model declines, another one answers
      system: SYSTEM,
      messages: [{ role: 'user', content: 'Shop data (JSON):\n' + JSON.stringify(data) }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw { status: 502, error: 'The Anthropic API key was rejected' };
    if (e instanceof Anthropic.RateLimitError)      throw { status: 503, error: 'AI service busy — try again in a minute' };
    if (e instanceof Anthropic.APIConnectionError)  throw { status: 503, error: 'Cannot reach the AI service — check the internet connection' };
    if (e instanceof Anthropic.APIError)            throw { status: 502, error: `AI service error (${e.status})` };
    throw e;
  }
  if (res.stop_reason === 'refusal') throw { status: 502, error: 'The AI service declined this request' };
  const text = res.content.filter(b => b.type === 'text').map(b => b.text).join('\n').trim();
  if (!text) throw { status: 502, error: 'The AI service returned no text' };
  cache = { key, at: Date.now(), text };
  return { text, cached: false };
}

module.exports = { briefing, enabled, configured, facts };
