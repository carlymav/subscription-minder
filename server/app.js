import express from 'express';
import { fileURLToPath } from 'node:url';
import { tx } from './db.js';
import { CATEGORIES, SERVICES, categoryOrDefault } from './catalog.js';
import {
  addCycle, diffDays, isDateStr, isValidTimeZone, monthlyCost, nextReminderDate, rollForward, todayIn,
} from './schedule.js';
import {
  clearCookie, createSession, hashPassword, rateLimiter, sessionCookie, userFromRequest, verifyPassword,
} from './auth.js';
import { getLogo, normalizeDomain } from './logos.js';
import { sendPush } from './channels.js';

const PUBLIC_DIR = fileURLToPath(new URL('../public/', import.meta.url));

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const bad = (msg) => new HttpError(400, msg);

// ---------- validation ----------

function str(v, max, field) {
  if (v == null || v === '') return null;
  if (typeof v !== 'string') throw bad(`${field} must be text`);
  const s = v.trim();
  if (s.length > max) throw bad(`${field} is too long`);
  return s || null;
}

function int(v, min, max, field) {
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw bad(`${field} must be a whole number between ${min} and ${max}`);
  return n;
}

function parseRules(input) {
  if (!Array.isArray(input)) throw bad('reminders must be a list');
  if (input.length > 10) throw bad('At most 10 reminder rules per item');
  return input.map(r => ({
    lead_days: int(r.lead_days, 0, 3650, 'Warn-ahead days'),
    repeat_days: int(r.repeat_days ?? 0, 0, 365, 'Repeat days'),
    push: r.push === false || r.push === 0 ? 0 : 1,
    email: r.email === false || r.email === 0 ? 0 : 1,
  }));
}

function parseItem(body, existing) {
  const b = { ...existing, ...body };
  const name = str(b.name, 120, 'Name');
  if (!name) throw bad('Name is required');
  const category = categoryOrDefault(b.category);
  const kind = b.kind === 'expiry' || b.kind === 'renewal' ? b.kind : CATEGORIES[category].kind;
  if (!isDateStr(b.due_date)) throw bad('A valid date is required');

  let cycle_unit = b.cycle_unit || null;
  if (cycle_unit && !['day', 'week', 'month', 'year'].includes(cycle_unit)) throw bad('Bad billing cycle');
  const cycle_count = cycle_unit ? int(b.cycle_count ?? 1, 1, 120, 'Cycle length') : 1;

  let cost = null;
  if (b.cost !== null && b.cost !== undefined && b.cost !== '') {
    cost = Number(b.cost);
    if (!Number.isFinite(cost) || cost < 0 || cost > 1e9) throw bad('Cost must be a positive number');
    cost = Math.round(cost * 100) / 100;
  }
  const currency = (str(b.currency, 3, 'Currency') || 'USD').toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw bad('Currency must be a 3-letter code like USD');

  const rawDomain = str(b.domain, 255, 'Website');
  const domain = rawDomain ? normalizeDomain(rawDomain) : null;
  if (rawDomain && !domain) throw bad('Website should look like example.com');

  const logo_url = str(b.logo_url, 2000, 'Logo URL');
  if (logo_url && !/^https:\/\//i.test(logo_url)) throw bad('Logo URL must start with https://');

  return {
    name, category, kind, domain, logo_url, cost, currency, cycle_unit, cycle_count,
    due_date: b.due_date,
    auto_renew: kind === 'renewal' && b.auto_renew !== false && b.auto_renew !== 0 ? 1 : 0,
    reference: str(b.reference, 120, 'Reference'),
    notes: str(b.notes, 4000, 'Notes'),
    archived: b.archived ? 1 : 0,
  };
}

// ---------- serialisation ----------

function serializeItem(db, item, today) {
  const rules = db.prepare('SELECT id, lead_days, repeat_days, push, email FROM reminder_rules WHERE item_id = ? ORDER BY lead_days DESC').all(item.id);
  const logStmt = db.prepare('SELECT sent_on FROM reminder_log WHERE rule_id = ? AND due_date = ?');
  const lastSent = (id, due) => logStmt.get(id, due)?.sent_on ?? null;
  return {
    ...item,
    auto_renew: !!item.auto_renew,
    archived: !!item.archived,
    anchor_day: undefined,
    user_id: undefined,
    days_left: diffDays(today, item.due_date),
    monthly_cost: monthlyCost(item),
    next_reminder: nextReminderDate(item, rules, today, lastSent),
    reminders: rules.map(r => ({ ...r, push: !!r.push, email: !!r.email })),
  };
}

function publicUser(u) {
  return {
    id: u.id, email: u.email, name: u.name, timezone: u.timezone, notify_hour: u.notify_hour,
    email_enabled: !!u.email_enabled, push_enabled: !!u.push_enabled, notify_email: u.notify_email,
  };
}

// Keep rules whose timing is unchanged (so their "already reminded" history survives).
function saveRules(db, itemId, rules) {
  const existing = db.prepare('SELECT * FROM reminder_rules WHERE item_id = ?').all(itemId);
  const keep = new Set();
  for (const r of rules) {
    const match = existing.find(e => !keep.has(e.id) && e.lead_days === r.lead_days && e.repeat_days === r.repeat_days);
    if (match) {
      keep.add(match.id);
      db.prepare('UPDATE reminder_rules SET push = ?, email = ? WHERE id = ?').run(r.push, r.email, match.id);
    } else {
      const { lastInsertRowid } = db.prepare('INSERT INTO reminder_rules (item_id, lead_days, repeat_days, push, email) VALUES (?, ?, ?, ?, ?)')
        .run(itemId, r.lead_days, r.repeat_days, r.push, r.email);
      keep.add(Number(lastInsertRowid));
    }
  }
  for (const e of existing) if (!keep.has(e.id)) db.prepare('DELETE FROM reminder_rules WHERE id = ?').run(e.id);
}

// ---------- app ----------

export function createApp(db, config, { mailer, vapidPublicKey, sendPushFn = sendPush }) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', config.trustProxy);
  app.use(express.json({ limit: '100kb' }));

  app.use((req, res, next) => {
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Referrer-Policy', 'same-origin');
    res.set('X-Frame-Options', 'DENY');
    next();
  });

  // CSRF defence: state-changing API calls must carry a custom header, which a
  // cross-site form or <img> can't add.
  app.use('/api', (req, res, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.get('x-requested-with') !== 'subscription-minder') {
      return res.status(403).json({ error: 'Missing request header' });
    }
    next();
  });

  const authLimiter = rateLimiter({ windowMs: 15 * 60 * 1000, max: 20 });
  const wrap = fn => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
  const requireUser = (req, res, next) => {
    const user = userFromRequest(db, req);
    if (!user) return res.status(401).json({ error: 'Not signed in' });
    req.user = user;
    next();
  };
  const today = req => todayIn(req.user.timezone);

  // --- public ---

  app.get('/api/config', (req, res) => {
    res.json({
      signupAllowed: config.allowSignup || db.prepare('SELECT COUNT(*) n FROM users').get().n === 0,
      vapidPublicKey,
      emailConfigured: mailer.configured,
      categories: CATEGORIES,
      services: SERVICES,
    });
  });

  app.post('/api/auth/signup', wrap(async (req, res) => {
    if (!authLimiter(req.ip)) throw new HttpError(429, 'Too many attempts, try again later');
    const isFirst = db.prepare('SELECT COUNT(*) n FROM users').get().n === 0;
    if (!config.allowSignup && !isFirst) throw new HttpError(403, 'Sign-ups are closed');
    const email = str(req.body.email, 254, 'Email');
    const password = req.body.password;
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw bad('Enter a valid email');
    if (typeof password !== 'string' || password.length < 8 || password.length > 200) throw bad('Password must be at least 8 characters');
    if (db.prepare('SELECT 1 FROM users WHERE email = ?').get(email)) throw bad('An account with that email already exists');
    const tz = isValidTimeZone(req.body.timezone) ? req.body.timezone : 'UTC';
    const { lastInsertRowid } = db.prepare('INSERT INTO users (email, password_hash, name, timezone) VALUES (?, ?, ?, ?)')
      .run(email, await hashPassword(password), str(req.body.name, 80, 'Name') || '', tz);
    res.set('Set-Cookie', sessionCookie(createSession(db, Number(lastInsertRowid)), req.secure));
    res.status(201).json({ user: publicUser(db.prepare('SELECT * FROM users WHERE id = ?').get(lastInsertRowid)) });
  }));

  app.post('/api/auth/login', wrap(async (req, res) => {
    if (!authLimiter(req.ip)) throw new HttpError(429, 'Too many attempts, try again later');
    const user = db.prepare('SELECT * FROM users WHERE email = ?').get(String(req.body.email || '').trim());
    if (!user || !(await verifyPassword(String(req.body.password || ''), user.password_hash))) {
      throw new HttpError(401, 'Wrong email or password');
    }
    res.set('Set-Cookie', sessionCookie(createSession(db, user.id), req.secure));
    res.json({ user: publicUser(user) });
  }));

  app.post('/api/auth/logout', (req, res) => {
    const user = userFromRequest(db, req);
    if (user) db.prepare('DELETE FROM sessions WHERE token = ?').run(user._token);
    res.set('Set-Cookie', clearCookie(req.secure));
    res.json({ ok: true });
  });

  // --- account ---

  app.get('/api/me', requireUser, (req, res) => res.json({ user: publicUser(req.user) }));

  app.put('/api/me', requireUser, wrap(async (req, res) => {
    const b = req.body;
    const u = { ...req.user };
    if (b.name !== undefined) u.name = str(b.name, 80, 'Name') || '';
    if (b.timezone !== undefined) {
      if (!isValidTimeZone(b.timezone)) throw bad('Unknown time zone');
      u.timezone = b.timezone;
    }
    if (b.notify_hour !== undefined) u.notify_hour = int(b.notify_hour, 0, 23, 'Notification hour');
    if (b.email_enabled !== undefined) u.email_enabled = b.email_enabled ? 1 : 0;
    if (b.push_enabled !== undefined) u.push_enabled = b.push_enabled ? 1 : 0;
    if (b.notify_email !== undefined) {
      const e = str(b.notify_email, 254, 'Notification email');
      if (e && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw bad('Enter a valid notification email');
      u.notify_email = e;
    }
    if (b.new_password) {
      if (!(await verifyPassword(String(b.current_password || ''), req.user.password_hash))) throw bad('Current password is wrong');
      if (typeof b.new_password !== 'string' || b.new_password.length < 8) throw bad('New password must be at least 8 characters');
      u.password_hash = await hashPassword(b.new_password);
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND token != ?').run(u.id, req.user._token);
    }
    db.prepare(`UPDATE users SET name = ?, timezone = ?, notify_hour = ?, email_enabled = ?, push_enabled = ?,
                notify_email = ?, password_hash = ? WHERE id = ?`)
      .run(u.name, u.timezone, u.notify_hour, u.email_enabled, u.push_enabled, u.notify_email, u.password_hash, u.id);
    res.json({ user: publicUser(u) });
  }));

  // --- items ---

  const getOwned = (req) => {
    const item = db.prepare('SELECT * FROM items WHERE id = ? AND user_id = ?').get(Number(req.params.id), req.user.id);
    if (!item) throw new HttpError(404, 'Not found');
    return item;
  };

  app.get('/api/items', requireUser, (req, res) => {
    const t = today(req);
    // Make sure renewing items show their upcoming date even before the scheduler runs.
    const items = db.prepare('SELECT * FROM items WHERE user_id = ? ORDER BY due_date').all(req.user.id);
    const upd = db.prepare('UPDATE items SET due_date = ? WHERE id = ?');
    for (const it of items) {
      const next = rollForward(it, t);
      if (next !== it.due_date) { upd.run(next, it.id); it.due_date = next; }
    }
    items.sort((a, b) => a.due_date.localeCompare(b.due_date));
    res.json({ today: t, items: items.map(it => serializeItem(db, it, t)) });
  });

  app.get('/api/items/:id', requireUser, wrap(async (req, res) => {
    res.json({ item: serializeItem(db, getOwned(req), today(req)) });
  }));

  app.post('/api/items', requireUser, wrap(async (req, res) => {
    const data = parseItem(req.body, {});
    const rules = req.body.reminders ? parseRules(req.body.reminders) : parseRules(CATEGORIES[data.category].rules);
    const count = db.prepare('SELECT COUNT(*) n FROM items WHERE user_id = ?').get(req.user.id).n;
    if (count >= 1000) throw bad('Item limit reached');
    const id = tx(db, () => {
      const { lastInsertRowid } = db.prepare(`INSERT INTO items (user_id, name, category, kind, domain, logo_url, cost, currency,
          cycle_unit, cycle_count, due_date, anchor_day, auto_renew, reference, notes, archived)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(req.user.id, data.name, data.category, data.kind, data.domain, data.logo_url, data.cost, data.currency,
          data.cycle_unit, data.cycle_count, data.due_date, Number(data.due_date.slice(8)), data.auto_renew,
          data.reference, data.notes, data.archived);
      saveRules(db, Number(lastInsertRowid), rules);
      return Number(lastInsertRowid);
    });
    res.status(201).json({ item: serializeItem(db, db.prepare('SELECT * FROM items WHERE id = ?').get(id), today(req)) });
  }));

  app.put('/api/items/:id', requireUser, wrap(async (req, res) => {
    const existing = getOwned(req);
    const data = parseItem(req.body, existing);
    const rules = req.body.reminders ? parseRules(req.body.reminders) : null;
    const anchor = data.due_date !== existing.due_date ? Number(data.due_date.slice(8)) : existing.anchor_day;
    tx(db, () => {
      db.prepare(`UPDATE items SET name = ?, category = ?, kind = ?, domain = ?, logo_url = ?, cost = ?, currency = ?,
          cycle_unit = ?, cycle_count = ?, due_date = ?, anchor_day = ?, auto_renew = ?, reference = ?, notes = ?,
          archived = ?, updated_at = datetime('now') WHERE id = ?`)
        .run(data.name, data.category, data.kind, data.domain, data.logo_url, data.cost, data.currency, data.cycle_unit,
          data.cycle_count, data.due_date, anchor, data.auto_renew, data.reference, data.notes, data.archived, existing.id);
      if (rules) saveRules(db, existing.id, rules);
    });
    res.json({ item: serializeItem(db, db.prepare('SELECT * FROM items WHERE id = ?').get(existing.id), today(req)) });
  }));

  // "I've renewed it": jump to a new date (given, or one cycle on).
  app.post('/api/items/:id/renewed', requireUser, wrap(async (req, res) => {
    const item = getOwned(req);
    let next = req.body.due_date;
    if (next !== undefined && !isDateStr(next)) throw bad('A valid date is required');
    if (!next) {
      if (!item.cycle_unit) throw bad('Enter the new date');
      next = addCycle(item.due_date, item.cycle_unit, item.cycle_count, item.anchor_day);
    }
    db.prepare(`UPDATE items SET due_date = ?, anchor_day = ?, archived = 0, updated_at = datetime('now') WHERE id = ?`)
      .run(next, req.body.due_date ? Number(next.slice(8)) : item.anchor_day, item.id);
    res.json({ item: serializeItem(db, db.prepare('SELECT * FROM items WHERE id = ?').get(item.id), today(req)) });
  }));

  app.delete('/api/items/:id', requireUser, wrap(async (req, res) => {
    const item = getOwned(req);
    db.prepare('DELETE FROM items WHERE id = ?').run(item.id);
    res.json({ ok: true });
  }));

  app.get('/api/export', requireUser, (req, res) => {
    const t = today(req);
    const items = db.prepare('SELECT * FROM items WHERE user_id = ? ORDER BY due_date').all(req.user.id)
      .map(it => {
        const s = serializeItem(db, it, t);
        delete s.days_left; delete s.next_reminder; delete s.monthly_cost; delete s.id;
        s.reminders = s.reminders.map(({ id, ...r }) => r);
        return s;
      });
    res.set('Content-Disposition', `attachment; filename="subscription-minder-${t}.json"`);
    res.json({ exported: t, items });
  });

  // --- push ---

  app.post('/api/push/subscribe', requireUser, (req, res) => {
    const s = req.body.subscription || {};
    if (typeof s.endpoint !== 'string' || !/^https:\/\//.test(s.endpoint) || s.endpoint.length > 2000 ||
        typeof s.keys?.p256dh !== 'string' || typeof s.keys?.auth !== 'string') {
      throw bad('Bad push subscription');
    }
    db.prepare(`INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent) VALUES (?, ?, ?, ?, ?)
                ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth`)
      .run(req.user.id, s.endpoint, s.keys.p256dh, s.keys.auth, String(req.get('user-agent') || '').slice(0, 300));
    res.json({ ok: true, devices: db.prepare('SELECT COUNT(*) n FROM push_subscriptions WHERE user_id = ?').get(req.user.id).n });
  });

  app.post('/api/push/unsubscribe', requireUser, (req, res) => {
    db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(req.user.id, String(req.body.endpoint || ''));
    res.json({ ok: true });
  });

  app.get('/api/push/devices', requireUser, (req, res) => {
    res.json({ devices: db.prepare('SELECT id, user_agent, created_at FROM push_subscriptions WHERE user_id = ?').all(req.user.id) });
  });

  app.post('/api/notify/test', requireUser, wrap(async (req, res) => {
    const out = { push: 0, email: false };
    if (req.body.channel !== 'email') {
      out.push = await sendPushFn(db, req.user.id, { title: 'Subscription Minder', body: 'Push notifications are working 🎉', url: '/', tag: 'test' });
    }
    if (req.body.channel !== 'push') {
      try {
        out.email = await mailer.send({
          to: req.user.notify_email || req.user.email,
          subject: 'Subscription Minder test email',
          text: 'Email reminders are working. You can close this message.',
        });
      } catch (err) {
        out.emailError = err.message;
      }
    }
    res.json(out);
  }));

  // --- logos ---

  app.get('/api/logo/:domain', requireUser, wrap(async (req, res) => {
    const domain = normalizeDomain(req.params.domain);
    if (!domain) return res.status(400).end();
    const logo = await getLogo(db, domain);
    if (!logo) {
      res.set('Cache-Control', 'private, max-age=3600');
      return res.status(404).end();
    }
    res.set('Content-Type', logo.content_type);
    res.set('Cache-Control', 'private, max-age=604800');
    res.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.send(logo.data);
  }));

  // --- static PWA ---

  app.use(express.static(PUBLIC_DIR, {
    setHeaders(res, path) {
      if (path.endsWith('sw.js') || path.endsWith('.html')) res.set('Cache-Control', 'no-cache');
    },
  }));

  app.use('/api', (req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) console.error(err);
    res.status(status).json({ error: status >= 500 ? 'Something went wrong' : err.message });
  });

  return app;
}
