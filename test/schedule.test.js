import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  addCycle, addMonths, diffDays, isDateStr, monthlyCost, nextReminderDate, rollForward, rulesDueToday, todayIn, hourIn,
} from '../server/schedule.js';

test('date validation', () => {
  assert.ok(isDateStr('2026-02-28'));
  assert.ok(isDateStr('2028-02-29'));
  assert.ok(!isDateStr('2026-02-29'));
  assert.ok(!isDateStr('2026-13-01'));
  assert.ok(!isDateStr('26-01-01'));
});

test('month arithmetic keeps the billing anchor day', () => {
  assert.equal(addMonths('2026-01-31', 1, 31), '2026-02-28');
  assert.equal(addMonths('2026-02-28', 1, 31), '2026-03-31');
  assert.equal(addMonths('2026-12-15', 1), '2027-01-15');
  assert.equal(addCycle('2028-02-29', 'year', 1, 29), '2029-02-28');
  assert.equal(addCycle('2029-02-28', 'year', 1, 29), '2030-02-28');
  assert.equal(addCycle('2032-02-28', 'year', 0 + 1, 29), '2033-02-28');
  assert.equal(addCycle('2026-01-01', 'week', 2), '2026-01-15');
  assert.equal(addCycle('2026-01-01', 'month', 3, 1), '2026-04-01');
});

test('rollForward advances auto-renewing items only', () => {
  const sub = { kind: 'renewal', auto_renew: 1, cycle_unit: 'month', cycle_count: 1, due_date: '2026-01-31', anchor_day: 31 };
  assert.equal(rollForward(sub, '2026-03-05'), '2026-03-31');
  assert.equal(rollForward(sub, '2026-01-31'), '2026-01-31', 'due today stays today');
  assert.equal(rollForward({ ...sub, auto_renew: 0 }, '2026-03-05'), '2026-01-31');
  assert.equal(rollForward({ ...sub, kind: 'expiry' }, '2026-03-05'), '2026-01-31');
});

test('reminder rules fire once at the window start then repeat', () => {
  const item = { due_date: '2026-12-31' };
  const rules = [{ id: 1, lead_days: 30, repeat_days: 7 }, { id: 2, lead_days: 1, repeat_days: 0 }];
  const log = new Map();
  const lastSent = (id, due) => log.get(`${id}:${due}`) ?? null;
  const fire = (today) => {
    const due = rulesDueToday(item, rules, today, lastSent).map(r => r.id);
    for (const id of due) log.set(`${id}:${item.due_date}`, today);
    return due;
  };
  assert.deepEqual(fire('2026-11-30'), [], '31 days out: nothing');
  assert.deepEqual(fire('2026-12-01'), [1], 'window opens');
  assert.deepEqual(fire('2026-12-02'), []);
  assert.deepEqual(fire('2026-12-08'), [1], 'a week later');
  assert.deepEqual(fire('2026-12-15'), [1]);
  assert.deepEqual(fire('2026-12-22'), [1]);
  assert.deepEqual(fire('2026-12-29'), [1]);
  assert.deepEqual(fire('2026-12-30'), [2], 'day before');
  assert.deepEqual(fire('2026-12-31'), []);
  assert.deepEqual(fire('2027-01-01'), [], 'after the date: nothing');
});

test('a missed window still sends once when the server comes back', () => {
  const item = { due_date: '2026-12-31' };
  const rules = [{ id: 1, lead_days: 30, repeat_days: 0 }];
  assert.deepEqual(rulesDueToday(item, rules, '2026-12-20', () => null).map(r => r.id), [1]);
});

test('next reminder date', () => {
  const item = { due_date: '2026-12-31' };
  const rules = [{ id: 1, lead_days: 30, repeat_days: 7 }, { id: 2, lead_days: 1, repeat_days: 0 }];
  assert.equal(nextReminderDate(item, rules, '2026-10-01', () => null), '2026-12-01');
  assert.equal(nextReminderDate(item, rules, '2026-12-03', (id) => (id === 1 ? '2026-12-01' : null)), '2026-12-08');
  assert.equal(nextReminderDate(item, rules, '2026-12-29', (id) => (id === 1 ? '2026-12-29' : null)), '2026-12-30');
  assert.equal(nextReminderDate(item, [{ id: 3, lead_days: 7, repeat_days: 0 }], '2026-12-29', () => '2026-12-24'), null);
});

test('monthly cost normalisation', () => {
  assert.equal(monthlyCost({ cost: 120, cycle_unit: 'year', cycle_count: 1 }), 10);
  assert.equal(monthlyCost({ cost: 30, cycle_unit: 'month', cycle_count: 3 }), 10);
  assert.equal(monthlyCost({ cost: 10, cycle_unit: null }), null);
  assert.ok(Math.abs(monthlyCost({ cost: 10, cycle_unit: 'week', cycle_count: 1 }) - 43.48) < 0.01);
});

test('time zones', () => {
  const now = new Date('2026-06-01T02:30:00Z');
  assert.equal(todayIn('UTC', now), '2026-06-01');
  assert.equal(todayIn('America/Los_Angeles', now), '2026-05-31');
  assert.equal(hourIn('Asia/Tokyo', now), 11);
  assert.equal(diffDays('2026-05-31', '2026-06-01'), 1);
});
