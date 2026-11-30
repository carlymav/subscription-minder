import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
import { createApp } from '../server/app.js';
import { processUser } from '../server/notifier.js';
import { addDays, todayIn } from '../server/schedule.js';

let server, base, db;
const sentEmails = [];
const sentPushes = [];
const mailer = { configured: true, async send(m) { sentEmails.push(m); return true; } };
const sendPushFn = async (_db, userId, payload) => { sentPushes.push({ userId, payload }); return 1; };

before(async () => {
  db = openDb(':memory:');
  const app = createApp(db, { allowSignup: true, trustProxy: false }, { mailer, vapidPublicKey: 'test-key', sendPushFn });
  await new Promise(r => { server = app.listen(0, r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

function client() {
  let cookie = '';
  return async (path, { method = 'GET', body, headers = {} } = {}) => {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json', 'x-requested-with': 'subscription-minder', cookie, ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const set = res.headers.get('set-cookie');
    if (set) cookie = set.split(';')[0];
    const data = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
    return { status: res.status, data };
  };
}

test('full flow: sign up, add items, reminders get sent once', async () => {
  const api = client();
  assert.equal((await api('/api/items')).status, 401);

  const signup = await api('/api/auth/signup', { method: 'POST', body: { email: 'a@example.com', password: 'hunter2hunter2', timezone: 'UTC' } });
  assert.equal(signup.status, 201);

  const today = todayIn('UTC');
  const netflix = await api('/api/items', {
    method: 'POST',
    body: { name: 'Netflix', category: 'subscription', due_date: addDays(today, 3), cost: 15.49, currency: 'usd', cycle_unit: 'month', domain: 'https://www.netflix.com/' },
  });
  assert.equal(netflix.status, 201, JSON.stringify(netflix.data));
  assert.equal(netflix.data.item.domain, 'www.netflix.com');
  assert.equal(netflix.data.item.currency, 'USD');
  assert.equal(netflix.data.item.reminders.length, 2, 'category default rules applied');
  assert.equal(netflix.data.item.days_left, 3);
  assert.ok(Math.abs(netflix.data.item.monthly_cost - 15.49) < 1e-9);

  const passport = await api('/api/items', {
    method: 'POST',
    body: { name: 'Passport', category: 'passport', due_date: addDays(today, 200), reference: 'X1234', reminders: [{ lead_days: 270, repeat_days: 30, push: true, email: false }] },
  });
  assert.equal(passport.data.item.kind, 'expiry');
  assert.equal(passport.data.item.auto_renew, false);

  // Validation
  assert.equal((await api('/api/items', { method: 'POST', body: { name: '', due_date: today } })).status, 400);
  assert.equal((await api('/api/items', { method: 'POST', body: { name: 'x', due_date: '2026-02-30' } })).status, 400);
  assert.equal((await api('/api/items', { method: 'POST', body: { name: 'x', due_date: today, domain: 'localhost' } })).status, 400);

  // Run the notifier "after" the user's notify hour.
  const user = db.prepare('SELECT * FROM users').get();
  const r1 = await processUser(db, user, { mailer, appUrl: 'http://x', force: true, sendPushFn });
  assert.equal(r1.items, 2);
  assert.equal(sentEmails.length, 1, 'one digest email');
  assert.match(sentEmails[0].subject, /Netflix renews in 3 days/, 'passport is push-only so email is only Netflix');
  assert.equal(sentPushes.length, 1);
  assert.match(sentPushes[0].payload.title, /2 renewals/);

  // Same day again: nothing new.
  const r2 = await processUser(db, user, { mailer, appUrl: 'http://x', force: true, sendPushFn });
  assert.equal(r2.items, 0);

  // Editing reminders without changing timing keeps history (no duplicate send).
  const pid = passport.data.item.id;
  await api(`/api/items/${pid}`, { method: 'PUT', body: { reminders: [{ lead_days: 270, repeat_days: 30, push: true, email: true }] } });
  const r3 = await processUser(db, user, { mailer, appUrl: 'http://x', force: true, sendPushFn });
  assert.equal(r3.items, 0);

  // Mark renewed with a new date.
  const renewed = await api(`/api/items/${pid}/renewed`, { method: 'POST', body: { due_date: addDays(today, 3650) } });
  assert.equal(renewed.data.item.days_left, 3650);

  const list = await api('/api/items');
  assert.equal(list.data.items.length, 2);
  assert.equal(list.data.items[0].name, 'Netflix');
});

test('auto-renewing items roll forward when listed', async () => {
  const api = client();
  await api('/api/auth/signup', { method: 'POST', body: { email: 'b@example.com', password: 'hunter2hunter2', timezone: 'UTC' } });
  const today = todayIn('UTC');
  const created = await api('/api/items', { method: 'POST', body: { name: 'Gym', category: 'membership', due_date: addDays(today, -10), cycle_unit: 'week' } });
  assert.equal(created.status, 201);
  const { data } = await api('/api/items');
  const gym = data.items.find(i => i.name === 'Gym');
  assert.ok(gym.days_left >= 0 && gym.days_left < 7, `rolled forward, got ${gym.days_left}`);
});

test('users cannot see each other’s items', async () => {
  const a = client();
  const b = client();
  await a('/api/auth/signup', { method: 'POST', body: { email: 'c@example.com', password: 'hunter2hunter2' } });
  await b('/api/auth/signup', { method: 'POST', body: { email: 'd@example.com', password: 'hunter2hunter2' } });
  const item = await a('/api/items', { method: 'POST', body: { name: 'Secret', due_date: '2030-01-01' } });
  assert.equal((await b(`/api/items/${item.data.item.id}`)).status, 404);
  assert.equal((await b(`/api/items/${item.data.item.id}`, { method: 'DELETE' })).status, 404);
  assert.equal((await b('/api/items')).data.items.length, 0);
});

test('mutating requests need the CSRF header; login works', async () => {
  const res = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(res.status, 403);
  const api = client();
  assert.equal((await api('/api/auth/login', { method: 'POST', body: { email: 'a@example.com', password: 'wrong' } })).status, 401);
  const ok = await api('/api/auth/login', { method: 'POST', body: { email: 'A@example.com', password: 'hunter2hunter2' } });
  assert.equal(ok.status, 200);
  assert.equal((await api('/api/me')).data.user.email, 'a@example.com');
});
