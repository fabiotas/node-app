const test = require('node:test');
const assert = require('node:assert/strict');
const { scheduleDay, visitFields } = require('../src/services/wahaVisitDraft');
const { contactFrom } = require('../src/services/wahaVisitAdapter');

const timeZone = 'America/Sao_Paulo';

test('keeps the explicit year and identifies the time in the reported reply', () => {
  const fields = visitFields('10/12/2016 as 20 hrs', { firstDay: '2026-12-10' });
  assert.equal(fields.day, '2016-12-10');
  assert.equal(fields.startTime, '20:00');
  assert.deepEqual(scheduleDay(fields.day, fields.startTime, timeZone, new Date('2026-12-07T19:00Z')), {
    past: '2016-12-10', correction: '2026-12-10'
  });
});

test('chooses the next local occurrence without rolling over early at UTC midnight', () => {
  const date = new Date('2027-01-01T01:00Z');
  assert.deepEqual(scheduleDay('12-31', '23:30', timeZone, date), { date: '2026-12-31' });
  assert.deepEqual(scheduleDay('12-30', null, timeZone, date), { date: '2027-12-30' });
  assert.deepEqual(scheduleDay('12-31', '21:30', timeZone, date), { date: '2026-12-31', pastTime: true });
  assert.deepEqual(scheduleDay('02-30', null, timeZone, date), {});
  assert.deepEqual(scheduleDay('02-29', null, timeZone, date), { date: '2028-02-29' });
});

test('handles short hours and strips phones while preserving the date', () => {
  const contact = contactFrom('10/12 às 20h, WhatsApp (19) 99999-1234');
  assert.equal(contact.phone, '(19) 99999-1234');
  assert.doesNotMatch(contact.text, /99999/);
  assert.equal(visitFields(contact.text).day, '12-10');
  assert.equal(visitFields(contact.text).startTime, '20:00');
  assert.equal(visitFields('20', {}, true).startTime, '20:00');
  assert.equal(visitFields('10/12 ou 12/12').day, 'ambiguous');
});

test('reminds the owner of the visit confirmation code without applying it', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const id = '1234567890abcdef12345678';
  t.mock.method(agenda, 'listAreas', async () => [{ id, name: 'Boa Vista' }]);
  t.mock.method(agenda, 'visitDraft', async () => null);
  t.mock.method(agenda, 'pending', async () => ({ operation: 'visit-create', id }));
  t.mock.method(limits, 'whatsapp', async () => {});
  const apply = t.mock.method(agenda, 'confirm', async () => ({ operation: 'visit-create' }));
  const input = { sender: '+5519999991234', id: 'message' };

  for (const message of [{ text: 'Confirmar' }, { text: 'Sim', audio: true }, { text: 'CONFIRMAR ' + id, audio: true }]) {
    assert.match(await reply({ ...input, ...message }), /digite OK ou CONFIRMAR/i);
  }
  assert.equal(apply.mock.callCount(), 0);
  assert.equal(await reply({ ...input, id: 'next', text: 'OK!' }), 'Visita agendada.');
  assert.equal(apply.mock.callCount(), 1);
  assert.deepEqual(apply.mock.calls[0].arguments, [input.sender, 'next', id]);

  agenda.pending.mock.mockImplementation(async () => null);
  assert.match(await reply({ ...input, text: 'OK' }), /Não há confirmação pendente/);
});
