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


test('asks for a monthly filter and carries it into a follow-up month', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const areaId = '1234567890abcdef12345678';
  let context;
  t.mock.method(agenda, 'listAreas', async () => [{ id: areaId, name: 'Baiano 2', timeZone: 'America/Sao_Paulo' }]);
  t.mock.method(limits, 'whatsapp', async () => {});
  t.mock.method(agenda, 'visitDraft', async () => null);
  t.mock.method(agenda, 'availabilityContext', async () => context);
  const lookup = t.mock.method(agenda, 'dayAvailability', async (_, id, firstDay, lastDay, filter) => {
    context = { areaId: id, firstDay, lastDay, month: firstDay.slice(0, 7),
      kind: filter === 'all' ? 'days' : filter === 'weekends' ? 'weekends' : 'choose-days' };
    return 'resposta da agenda';
  });
  const send = (id, text) => reply({ sender: '+5519999991234', id, text });
  await send('relative', 'Quais datas estão disponíveis para o próximo mês?');
  assert.equal(lookup.mock.calls[0].arguments[4], null);
  await send('first', 'Quais datas estão disponíveis em janeiro de 2027?');
  assert.deepEqual(lookup.mock.calls[1].arguments.slice(2), ['2027-01-01', '2027-01-31', null]);
  await send('filter', 'Só os finais de semana');
  assert.deepEqual(lookup.mock.calls[2].arguments.slice(2), ['2027-01-01', '2027-01-31', 'weekends']);
  await send('followup', 'E em fevereiro?');
  const february = lookup.mock.calls[3].arguments;
  assert.equal(february[2].slice(5), '02-01');
  assert.equal(february[4], 'weekends');
  await send('all', 'Quero ver todos os dias de janeiro 2027');
  assert.deepEqual(lookup.mock.calls[4].arguments.slice(2), ['2027-01-01', '2027-01-31', 'all']);

  const otherId = '1234567890abcdef99999999';
  agenda.listAreas.mock.mockImplementation(async () => [
    { id: areaId, name: 'Baiano 2', timeZone: 'America/Sao_Paulo' },
    { id: otherId, name: 'Boa Vista', timeZone: 'America/Sao_Paulo' }
  ]);
  context = null;
  await send('multi-start', 'Quais datas estão livres em janeiro de 2027?');
  assert.deepEqual(lookup.mock.calls[5].arguments.slice(1), [[areaId, otherId], '2027-01-01', '2027-01-31', null, true]);
  context.kind = 'choose-area';
  await send('multi-area', 'Nas duas');
  assert.deepEqual(lookup.mock.calls[6].arguments.slice(1), [[areaId, otherId], '2027-01-01', '2027-01-31', null]);
});

test('looks up who reserved a shorthand date range without interpreting availability', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const areaId = '1234567890abcdef12345678';
  t.mock.method(agenda, 'listAreas', async () => [{ id: areaId, name: 'Baiano 2', timeZone: 'America/Sao_Paulo' }]);
  t.mock.method(agenda, 'visitDraft', async () => null);
  t.mock.method(agenda, 'availabilityContext', async () => null);
  t.mock.method(limits, 'whatsapp', async () => {});
  const lookup = t.mock.method(agenda, 'reservationNames', async () => 'Camila');
  const sender = '+5519999991234';
  assert.equal(await reply({ sender, id: 'reserved', text: 'Quem reservou dia 12 a 13/12/2027?' }), 'Camila');
  assert.deepEqual(lookup.mock.calls[0].arguments, [sender, areaId, '2027-12-12', '2027-12-13']);
  assert.equal(await reply({ sender, id: 'reserved-more', text: 'Quem reservou dia 12 a 13/12?' }), 'Camila');
  const [first, last] = lookup.mock.calls[1].arguments.slice(2);
  assert.match(first, /^\d{4}-12-12$/);
  assert.equal(last, first.slice(0, 8) + '13');
  assert.equal(await reply({ sender, id: 'reserved-month',
    text: 'Me mostre os nomes das pessoas que reservaram em dezembro 2026' }), 'Camila');
  assert.deepEqual(lookup.mock.calls[2].arguments, [sender, areaId, '2026-12-01', '2026-12-31']);

  for (const text of ['Quais são as locações de dezembro de 2026?',
    'Me mostra as reservas de dezembro de 2026', 'Locações de dezembro de 2026']) {
    assert.equal(await reply({ sender, id: text, text }), 'Camila');
    assert.deepEqual(lookup.mock.calls.at(-1).arguments, [sender, areaId, '2026-12-01', '2026-12-31']);
  }
});

test('keeps the search period when switching from free dates to reservations', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const areaId = '1234567890abcdef12345678';
  const period = ['2032-12-01', '2032-12-31'];
  let context = { areaId, kind: 'days', month: '2032-12', firstDay: period[0], lastDay: period[1] };
  t.mock.method(agenda, 'listAreas', async () => [{ id: areaId, name: 'Baiano 2', timeZone }]);
  t.mock.method(agenda, 'visitDraft', async () => null);
  t.mock.method(agenda, 'availabilityContext', async () => context);
  t.mock.method(limits, 'whatsapp', async () => {});
  const lookup = t.mock.method(agenda, 'reservationNames', async () => {
    context.kind = 'reservations';
    return 'Camila';
  });
  const sender = '+5519999991234';
  for (const text of ['E as reservas?', 'Quais datas estão alugadas?', 'No mês de dezembro']) {
    assert.equal(await reply({ sender, id: text, text }), 'Camila');
    assert.deepEqual(lookup.mock.calls.at(-1).arguments, [sender, areaId, ...period]);
  }

  context = null;
  t.mock.method(agenda, 'rememberReservationDate', async () => { context = { areaId, kind: 'reservation-date' }; });
  assert.match(await reply({ sender, id: 'missing', text: 'Quais datas estão alugadas?' }), /De qual dia ou mês/);
  assert.equal(await reply({ sender, id: 'period', text: 'No mês de dezembro de 2032' }), 'Camila');
  assert.deepEqual(lookup.mock.calls.at(-1).arguments, [sender, areaId, ...period]);
});

test('secretary clarifies the request and continues without a model call', async t => {
  const agenda = require('../src/services/whatsappAgendaService');
  const limits = require('../src/services/usageLimits');
  const ai = require('../src/services/openaiAgendaInterpreter');
  const { reply } = require('../src/services/wahaAgendaAdapter');
  const areaId = '1234567890abcdef12345678';
  let clarification;
  let draft;
  t.mock.method(agenda, 'listAreas', async () => [{ id: areaId, name: 'Boa Vista', timeZone }]);
  t.mock.method(agenda, 'visitDraft', async () => draft);
  t.mock.method(agenda, 'availabilityContext', async () => ({ areaId, kind: 'interval', clarification }));
  t.mock.method(agenda, 'rememberClarification', async (_, area, operation, request) => {
    clarification = { operation, request };
  });
  t.mock.method(agenda, 'takeClarification', async () => { clarification = null; return true; });
  t.mock.method(agenda, 'updateVisitDraft', async (_, id, __, data) => (draft = { ...data, revision: id }));
  t.mock.method(agenda, 'dayAvailability', async (_, area, first, last) => first + ' até ' + last);
  const findRental = t.mock.method(agenda, 'findRentals', async () => [{ id: 'reservation-1' }]);
  const propose = t.mock.method(agenda, 'propose', async () => ({
    operation: 'release', reason: 'rental', renterName: 'Ana', areaName: 'Boa Vista', firstDay: '2099-12-12', lastDay: '2099-12-12'
  }));
  const confirm = t.mock.method(agenda, 'confirm', async () => { throw new Error('Sem confirmação explícita'); });
  t.mock.method(limits, 'whatsapp', async () => {});
  t.mock.method(ai, 'enabled', () => false);
  const interpret = t.mock.method(ai, 'interpret', async () => { throw new Error('Sem serviço de IA'); });
  const send = text => reply({ sender: '+5519999991234', id: text, text });

  assert.match(await send('Olá'), /Olá!/);
  assert.match(await send('Me dá uma mão'), /datas livres ou reservadas.*agendar ou cancelar/);
  assert.match(await send('Quais datas estão livres?'), /Para qual dia ou mês/);
  assert.equal(await send('Em fevereiro de 2096'), '2096-02-01 até 2096-02-29');
  assert.match(await send('Quero marcar 10/12/2099 às 14h'), /uma visita ou uma reserva/);
  assert.match(await send('Visita'), /Qual é o nome/);
  assert.equal(draft.day, '2099-12-10');
  assert.equal(draft.startTime, '14:00');
  assert.match(await send('🙃'), /Qual é o nome/);
  draft = null;
  assert.match(await send('Quero cancelar'), /cancelar uma visita ou uma reserva/);
  assert.match(await send('Reserva'), /Qual reserva você quer cancelar/);
  assert.equal(propose.mock.callCount(), 0);
  assert.match(await send('Da Ana'), /Confirma o cancelamento da reserva de Ana/);
  assert.equal(findRental.mock.calls[0].arguments.at(-1), 'ana');
  assert.equal(propose.mock.callCount(), 1);
  assert.equal(confirm.mock.callCount(), 0);
  assert.equal(interpret.mock.callCount(), 0);
});
