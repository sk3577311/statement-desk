'use strict';
const crypto = require('node:crypto');
const { z } = require('zod');
const cfg = require('../config');
const { safeEqual } = require('../crypto');
const { httpError, limit } = require('../security');
const { PLANS, effectivePlan, paidPlan, onTrial, usage, need, audit } = require('../support');

const RZ = cfg.RAZORPAY;
const hmac = (secret, msg) => crypto.createHmac('sha256', secret).update(msg).digest('hex');
// Billing runs in one of three modes. "razorpay" needs keys and plan ids; "dev" simulates checkout outside production.
const mode = () => (RZ.keyId && RZ.keySecret && RZ.plans.pro && RZ.plans.firm ? 'razorpay' : cfg.isProd ? 'off' : 'dev');

async function razorpay(method, path, body) {
  const res = await fetch('https://api.razorpay.com/v1' + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Basic ' + Buffer.from(`${RZ.keyId}:${RZ.keySecret}`).toString('base64') },
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw httpError(502, `Payment provider error: ${data?.error?.description || res.status}`, 'provider_error');
  return data;
}

// Applies a subscription state change from Razorpay (webhook or verified checkout).
// Webhooks can arrive out of order, so an event older than the last one applied is ignored.
async function applySubscription(db, sub, source, eventAt = Math.floor(Date.now() / 1000)) {
  const ws = await db.prepare('SELECT * FROM workspaces WHERE razorpay_sub_id = ?').get(sub.id);
  if (!ws) return null;
  if (ws.sub_event_at && eventAt < ws.sub_event_at) return ws.id;
  const plan = ws.pending_plan && ['authenticated', 'active'].includes(sub.status) ? ws.pending_plan : ws.plan;
  await db.prepare('UPDATE workspaces SET sub_status = ?, plan = ?, current_period_end = COALESCE(?, current_period_end), sub_event_at = ? WHERE id = ?')
    .run(sub.status, plan, sub.current_end || null, eventAt, ws.id);
  await audit(db, null, 'billing.subscription_' + sub.status, { workspaceId: ws.id, meta: { source, plan } });
  return ws.id;
}

module.exports = function billingRoutes(db, auth) {
  const { parse } = auth;
  const ws = require('../router')();

  ws.get('/billing', need('billing.read'), async (req, res) => {
    let w = req.ws;
    // Webhooks can be missed (not configured, or the subscription was cancelled in the Razorpay dashboard), so refresh here too.
    if (mode() === 'razorpay' && w.razorpay_sub_id && !['cancelled', 'completed', 'expired'].includes(w.sub_status)) {
      try {
        const s = await razorpay('GET', `/subscriptions/${w.razorpay_sub_id}`);
        if (s.status !== w.sub_status || (s.current_end && Number(s.current_end) !== Number(w.current_period_end))) {
          await applySubscription(db, s, 'sync');
          w = await db.prepare('SELECT * FROM workspaces WHERE id = ?').get(w.id);
        }
      } catch (e) { console.error(new Date().toISOString(), 'subscription sync failed:', e.message); }
    }
    res.json({ mode: mode(), keyId: mode() === 'razorpay' ? RZ.keyId : null, plan: effectivePlan(w), trialEndsAt: paidPlan(w).id === 'free' && onTrial(w) ? Number(w.trial_ends_at) : null, selectedPlan: w.plan, status: w.sub_status, currentPeriodEnd: w.current_period_end,
      usage: await usage(db, w.id), plans: Object.values(PLANS), canManage: req.role === 'owner' });
  });

  ws.post('/billing/checkout', need('billing.manage'), async (req, res) => {
    if (!req.user.email_verified_at) throw httpError(403, 'Confirm your email before subscribing.', 'unverified');
    limit('checkout:' + req.ws.id, 10, 3600e3);
    const { plan } = parse(z.object({ plan: z.enum(['pro', 'firm']) }), req.body);
    const m = mode();
    if (m === 'off') throw httpError(503, 'Payments are not set up yet.', 'billing_off');
    if (['active', 'authenticated', 'pending'].includes(req.ws.sub_status) && req.ws.plan === plan) throw httpError(409, `You are already on ${PLANS[plan].name}.`, 'same_plan');
    if (['active', 'authenticated', 'pending'].includes(req.ws.sub_status)) throw httpError(409, 'Cancel the current subscription before switching plans.', 'has_subscription');
    // Resuming the plan you cancelled: the new subscription starts when the already-paid period ends, so nothing is charged twice.
    // Keeping Pro after the free trial works the same way: the first charge is on the day the trial ends.
    const now = Math.floor(Date.now() / 1000), resumeAt = req.ws.sub_status === 'cancelled' && req.ws.plan === plan && req.ws.current_period_end > now + 60 ? Number(req.ws.current_period_end)
      : plan === 'pro' && req.ws.trial_ends_at > now + 60 ? Number(req.ws.trial_ends_at) : null;
    if (m === 'dev') {
      const id = 'sub_dev_' + crypto.randomBytes(6).toString('hex');
      await db.prepare('UPDATE workspaces SET razorpay_sub_id = ?, pending_plan = ?, sub_status = ? WHERE id = ?').run(id, plan, 'created', req.ws.id);
      await audit(db, req, 'billing.checkout_started', { meta: { plan, mode: m } });
      return res.json({ mode: m, subscriptionId: id });
    }
    const sub = await razorpay('POST', '/subscriptions', { plan_id: RZ.plans[plan], total_count: RZ.totalCount, customer_notify: true, notes: { workspace_id: req.ws.id, plan }, ...(resumeAt && { start_at: resumeAt }) });
    await db.prepare('UPDATE workspaces SET razorpay_sub_id = ?, pending_plan = ?, sub_status = ? WHERE id = ?').run(sub.id, plan, sub.status, req.ws.id);
    await audit(db, req, 'billing.checkout_started', { meta: { plan, mode: m } });
    res.json({ mode: m, subscriptionId: sub.id, keyId: RZ.keyId, name: cfg.APP_NAME, description: `${PLANS[plan].name} plan`, prefill: { name: req.user.name, email: req.user.email } });
  });

  // Called by the browser after Razorpay Checkout succeeds. The signature proves the payment came from Razorpay.
  ws.post('/billing/verify', need('billing.manage'), async (req, res) => {
    const b = parse(z.object({ razorpay_payment_id: z.string().max(100), razorpay_subscription_id: z.string().max(100), razorpay_signature: z.string().max(200) }), req.body);
    if (b.razorpay_subscription_id !== req.ws.razorpay_sub_id) throw httpError(400, 'This payment is for a different subscription.', 'mismatch');
    const m = mode();
    if (m === 'razorpay') {
      const expected = hmac(RZ.keySecret, `${b.razorpay_payment_id}|${b.razorpay_subscription_id}`);
      if (!safeEqual(expected, b.razorpay_signature)) { await audit(db, req, 'billing.bad_signature'); throw httpError(400, 'Payment could not be verified.', 'bad_signature'); }
    } else if (m === 'dev') {
      if (b.razorpay_signature !== 'dev') throw httpError(400, 'Payment could not be verified.', 'bad_signature');
    } else throw httpError(503, 'Payments are not set up yet.', 'billing_off');
    await applySubscription(db, { id: b.razorpay_subscription_id, status: 'authenticated', current_end: null }, 'checkout');
    if (m === 'dev') await db.prepare('UPDATE workspaces SET sub_status = ?, current_period_end = ? WHERE id = ?').run('active', Math.max(Math.floor(Date.now() / 1000), Number(req.ws.current_period_end) || 0) + 30 * 86400, req.ws.id);
    await db.prepare('UPDATE workspaces SET pending_plan = NULL WHERE id = ?').run(req.ws.id);
    res.json({ ok: true });
  });

  ws.post('/billing/cancel', need('billing.manage'), async (req, res) => {
    const w = req.ws;
    if (!w.razorpay_sub_id || !['active', 'authenticated', 'pending', 'created'].includes(w.sub_status)) throw httpError(409, 'There is no active subscription.', 'no_subscription');
    // Cancel now at Razorpay (no further charges) and record it immediately, without waiting for a webhook.
    // effectivePlan keeps the paid plan until current_period_end, then the workspace is on Free.
    if (mode() === 'razorpay') {
      const sub = await razorpay('POST', `/subscriptions/${w.razorpay_sub_id}/cancel`, { cancel_at_cycle_end: 0 });
      await applySubscription(db, { ...sub, id: w.razorpay_sub_id, status: sub.status || 'cancelled' }, 'cancel');
    } else await db.prepare('UPDATE workspaces SET sub_status = ? WHERE id = ?').run('cancelled', w.id);
    await audit(db, req, 'billing.cancel_requested');
    res.json({ ok: true, status: 'cancelled' });
  });

  // Razorpay webhook: needs the raw body for the signature, so it is mounted before the JSON parser.
  async function webhook(req, res) {
    if (!RZ.webhookSecret) return res.status(503).json({ error: 'Webhook secret not configured.' });
    const sig = req.get('x-razorpay-signature') || '';
    const raw = req.body instanceof Buffer ? req.body : Buffer.from('');
    if (!sig || !safeEqual(hmac(RZ.webhookSecret, raw), sig)) return res.status(400).json({ error: 'bad signature' });
    const eventId = req.get('x-razorpay-event-id') || crypto.createHash('sha256').update(raw).digest('hex');
    const fresh = (await db.prepare('INSERT INTO webhook_events (event_id, received_at) VALUES (?, ?) ON CONFLICT DO NOTHING').run(eventId, Date.now())).changes;
    if (!fresh) return res.json({ ok: true, duplicate: true });
    let evt;
    try { evt = JSON.parse(raw.toString('utf8')); } catch { return res.status(400).json({ error: 'bad json' }); }
    const sub = evt?.payload?.subscription?.entity;
    if (typeof evt.event === 'string' && evt.event.startsWith('subscription.') && sub?.id) await applySubscription(db, sub, 'webhook:' + evt.event, Number(evt.created_at) || Math.floor(Date.now() / 1000));
    res.json({ ok: true });
  }

  return { workspaceRouter: ws, webhook, applySubscription };
};
