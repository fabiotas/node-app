const test = require('node:test');
const assert = require('node:assert/strict');
const { civilToday, resolveMonth, weekendGroups, weekendReply, fullDate } = require('../src/services/weekendAvailability');

test('calculates upcoming Saturdays and Sundays in the area civil calendar', () => {
  const today = civilToday('America/Sao_Paulo', new Date('2026-12-13T03:01:00Z'));
  const plan = resolveMonth({ monthMode: 'current' }, today);
  assert.deepEqual(plan, { month: '2026-12', upcoming: true });
  assert.deepEqual(weekendGroups(plan.month, today).map(days => days.map(day => day.date)), [
    ['2026-12-13'], ['2026-12-19', '2026-12-20'], ['2026-12-26', '2026-12-27']
  ]);
});

test('handles month and year boundaries with a partial first or last weekend', () => {
  assert.deepEqual(weekendGroups('2026-11')[0], [{ date: '2026-11-01', weekday: 'domingo' }]);
  assert.deepEqual(weekendGroups('2026-10').at(-1), [{ date: '2026-10-31', weekday: 'sábado' }]);
  const now = new Date('2027-01-01T01:30:00Z');
  assert.equal(civilToday('America/Sao_Paulo', now), '2026-12-31');
  assert.equal(civilToday('UTC', now), '2027-01-01');
  assert.deepEqual(resolveMonth({ monthMode: 'next' }, '2026-12-31'), { month: '2027-01', upcoming: true });
  assert.deepEqual(weekendGroups('2028-02').flat().map(day => day.date).at(-1), '2028-02-27');
});

test('distinguishes the previous consultation from an explicit month', () => {
  const context = { month: '2027-02', kind: 'weekends' };
  assert.equal(resolveMonth({ monthMode: 'context' }, '2026-12-10'), null);
  assert.deepEqual(resolveMonth({ monthMode: 'context' }, '2026-12-10', context), { month: '2027-02', upcoming: false });
  assert.deepEqual(resolveMonth({ monthMode: 'following' }, '2026-12-10', context), { month: '2027-03', upcoming: true });
  assert.deepEqual(resolveMonth({ monthMode: 'explicit', month: '2028-11' }, '2026-12-10', context), { month: '2028-11', upcoming: false });
  assert.equal(resolveMonth({ monthMode: 'explicit', month: '2026-13' }, '2026-12-10', context), null);
});

test('lists full, partial and unavailable weekends with dates', () => {
  const groups = weekendGroups('2026-12', '2026-12-12').map((days, index) =>
    days.map((day, dayIndex) => ({ ...day, free: index === 0 || (index === 1 && dayIndex === 1) })));
  const reply = weekendReply('Boa Vista', '2026-12', groups);
  assert.match(reply, /Boa Vista · dezembro de 2026/);
  assert.match(reply, /12 e 13\/12\* — sábado e domingo livres/);
  assert.match(reply, /19 e 20\/12\* — só domingo livre \(20\/12\)/);
  assert.match(reply, /26 e 27\/12\* — ambos ocupados/);
  assert.match(weekendReply('Boa Vista', '2026-12', groups.slice(1)), /Nenhum fim de semana inteiro está livre/);
  assert.equal(fullDate('2026-12-12'), '12/12/2026');
});
