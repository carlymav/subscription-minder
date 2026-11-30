// The reminder loop. Every few minutes it:
//   • rolls auto-renewing items forward to their next date once the old one passes
//   • for each user whose local "notify hour" has arrived and who hasn't been
//     processed yet today, works out which reminder rules are due and sends one
//     digest per channel (push / email).

import { tx } from './db.js';
import { CATEGORIES } from './catalog.js';
import { diffDays, describeDaysLeft, hourIn, rollForward, rulesDueToday, todayIn } from './schedule.js';
import { sendPush } from './channels.js';

export function verb(item) {
  if (item.kind === 'expiry') return 'expires';
  return item.auto_renew ? 'renews' : 'is due for renewal';
}

function money(item) {
  if (item.cost == null) return '';
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency: item.currency || 'USD' }).format(item.cost);
  } catch {
    return `${item.cost} ${item.currency}`;
  }
}

function prettyDate(d) {
  const [y, m, day] = d.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, day)).toLocaleDateString('en', {
    weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
  });
}

export function describe(item, today) {
  const left = diffDays(today, item.due_date);
  const when = describeDaysLeft(left);
  const cost = money(item);
  return {
    headline: `${item.name} ${verb(item)} ${when}`,
    detail: [prettyDate(item.due_date), cost].filter(Boolean).join(' · '),
  };
}

export function buildMessages(items, today, appUrl) {
  const lines = items.map(it => describe(it, today));
  const single = lines.length === 1;
  const subject = single ? lines[0].headline : `${lines.length} renewals & expiries coming up`;
  const text = [
    ...lines.map(l => `• ${l.headline} — ${l.detail}`),
    '',
    `Open Subscription Minder: ${appUrl}`,
    'You can change how often you hear about each item from its edit page.',
  ].join('\n');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const html = `<div style="font-family:system-ui,sans-serif;max-width:520px">
    <h2 style="margin:0 0 12px">${esc(subject)}</h2>
    <ul style="padding-left:18px">${items.map((it, i) =>
      `<li style="margin:6px 0">${CATEGORIES[it.category]?.icon ?? ''} <b>${esc(lines[i].headline)}</b><br><span style="color:#666">${esc(lines[i].detail)}</span></li>`).join('')}
    </ul>
    <p><a href="${esc(appUrl)}">Open Subscription Minder</a></p>
    <p style="color:#999;font-size:12px">Change how often you hear about each item from its edit page.</p></div>`;
  const push = {
    title: subject,
    body: single ? lines[0].detail : lines.slice(0, 4).map(l => l.headline).join('\n') + (lines.length > 4 ? `\n+${lines.length - 4} more` : ''),
    url: single ? `/#/item/${items[0].id}` : '/',
    tag: single ? `item-${items[0].id}` : 'digest',
  };
  return { subject, text, html, push };
}

/** Move auto-renewing items past their old date. */
export function rollForwardAll(db, userId, today) {
  const items = db.prepare(`SELECT * FROM items WHERE user_id = ? AND archived = 0 AND kind = 'renewal'
                            AND auto_renew = 1 AND cycle_unit IS NOT NULL AND due_date < ?`).all(userId, today);
  const upd = db.prepare(`UPDATE items SET due_date = ?, updated_at = datetime('now') WHERE id = ?`);
  for (const it of items) {
    const next = rollForward(it, today);
    if (next !== it.due_date) upd.run(next, it.id);
  }
  return items.length;
}

/** Work out today's reminders for one user (no sending). */
export function collectDue(db, userId, today) {
  const items = db.prepare('SELECT * FROM items WHERE user_id = ? AND archived = 0').all(userId);
  const rulesStmt = db.prepare('SELECT * FROM reminder_rules WHERE item_id = ?');
  const logStmt = db.prepare('SELECT sent_on FROM reminder_log WHERE rule_id = ? AND due_date = ?');
  const lastSent = (ruleId, due) => logStmt.get(ruleId, due)?.sent_on ?? null;
  const out = [];
  for (const item of items) {
    const rules = rulesDueToday(item, rulesStmt.all(item.id), today, lastSent);
    if (rules.length) {
      out.push({ item, rules, push: rules.some(r => r.push), email: rules.some(r => r.email) });
    }
  }
  return out.sort((a, b) => a.item.due_date.localeCompare(b.item.due_date));
}

export async function processUser(db, user, { mailer, appUrl, now = new Date(), force = false, sendPushFn = sendPush }) {
  const today = todayIn(user.timezone, now);
  rollForwardAll(db, user.id, today);
  if (!force && (user.last_run_date === today || hourIn(user.timezone, now) < user.notify_hour)) {
    return { skipped: true };
  }

  const due = collectDue(db, user.id, today);
  const result = { today, items: due.length, push: 0, email: false };

  const pushItems = user.push_enabled ? due.filter(d => d.push).map(d => d.item) : [];
  const emailItems = user.email_enabled ? due.filter(d => d.email).map(d => d.item) : [];

  if (pushItems.length) {
    result.push = await sendPushFn(db, user.id, buildMessages(pushItems, today, appUrl).push);
  }
  if (emailItems.length) {
    const msg = buildMessages(emailItems, today, appUrl);
    try {
      result.email = await mailer.send({ to: user.notify_email || user.email, subject: msg.subject, text: msg.text, html: msg.html });
    } catch (err) {
      console.error(`[email] failed for user ${user.id}:`, err.message);
    }
  }

  // Record what we've reminded about (even for channels the user switched off,
  // so turning one back on doesn't unleash a backlog).
  tx(db, () => {
    const log = db.prepare(`INSERT INTO reminder_log (rule_id, due_date, sent_on) VALUES (?, ?, ?)
                            ON CONFLICT(rule_id, due_date) DO UPDATE SET sent_on = excluded.sent_on`);
    for (const d of due) for (const r of d.rules) log.run(r.id, d.item.due_date, today);
    if (!force) db.prepare('UPDATE users SET last_run_date = ? WHERE id = ?').run(today, user.id);
  });
  return result;
}

export async function runOnce(db, deps) {
  const users = db.prepare('SELECT * FROM users').all();
  for (const user of users) {
    try {
      const r = await processUser(db, user, deps);
      if (!r.skipped && r.items) console.log(`[notify] user ${user.id}: ${r.items} reminder(s), push→${r.push} device(s), email ${r.email ? 'sent' : 'not sent'}`);
    } catch (err) {
      console.error(`[notify] user ${user.id} failed:`, err);
    }
  }
  // Housekeeping
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(Date.now());
}

export function startScheduler(db, deps, intervalMs = 5 * 60 * 1000) {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try { await runOnce(db, deps); } finally { running = false; }
  };
  setTimeout(tick, 2000);
  return setInterval(tick, intervalMs);
}
