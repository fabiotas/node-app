const agenda = require('./whatsappAgendaService');
const { missingPhoneWarning } = require('./visitService');

const phonePattern = /(?<![\d+])(?:(?:\+?55[ .-]*)?(?:\(\d{2}\)|\d{2})[ .-]*\d{4,5}[ .-]*\d{4}|\+?[1-9]\d{7,14}|\+\d{1,3}(?:[ .-]+\d{2,5}){2,4})(?!\d)/g;
const spokenDigits = /\b(?:(?:zero|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove)[ ,.-]+){4,}(?:zero|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove)\b/gi;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

function contactFrom(text) {
  const phones = new Set();
  const sanitized = text.replace(phonePattern, (phone, offset) => {
    const before = text.slice(Math.max(0, offset - 24), offset);
    if (phone.length === 8 && /c[oó]digo\s*(?:da visita\s*)?:?\s*$/i.test(before)) return phone;
    phones.add(phone);
    return '[telefone omitido]';
  }).replace(spokenDigits, '[telefone omitido]');
  return { phone: phones.size === 1 ? phones.values().next().value : null, ambiguous: phones.size > 1, text: sanitized };
}

function shortCode(value) {
  return String(value).slice(-8);
}

function visitSummary(action) {
  const visit = action.visit;
  const verb = { 'visit-create': 'Agendar', 'visit-reschedule': 'Reagendar', 'visit-cancel': 'Cancelar' }[action.operation];
  const date = visit.date.split('-').reverse().join('/');
  const visitor = [visit.name, visit.phone, visit.notes].filter(Boolean).join(' · ');
  const lines = [
    verb + ' visita em ' + action.areaName + ' — ' + date + ', ' + visit.startTime + '–' + visit.endTime + ' (' + action.timeZone + ').',
    visitor ? 'Visitante: ' + visitor : null
  ];
  if (!visit.phone && action.operation !== 'visit-cancel') {
    if (action.operation === 'visit-create') lines.push('Envie o WhatsApp do visitante, com DDD, para incluir o contato.');
    lines.push(missingPhoneWarning);
  }
  lines.push('Digite CONFIRMAR ' + action.id + ' para aplicar. O pedido expira em 15 minutos.');
  return lines.filter(Boolean).join('\n');
}

function visitList(visits) {
  if (!visits.length) return 'Nenhuma visita futura encontrada.';
  const items = visits.slice(0, 12).map(visit => (
    shortCode(visit._id) + ' · ' + visit.areaName + ' · ' + visit.date.split('-').reverse().join('/') +
    ' ' + visit.startTime + '–' + visit.endTime + (visit.name ? ' · ' + visit.name : '')
  ));
  return items.join('\n') + (visits.length > 12 ? '\nInforme a área ou a data para refinar a busca.' : '');
}

async function handleVisit({ sender, id, intent, areas, contact }) {
  const operation = intent.action;
  const matchingAreas = intent.areaCode ? areas.filter(area => area.id.endsWith(intent.areaCode)) : areas;
  if (intent.areaCode && matchingAreas.length !== 1) return 'Qual é o nome completo da área?';
  if (operation === 'visit-create') {
    if (matchingAreas.length !== 1) return 'Em qual área será a visita? Reenvie o pedido com o nome da área.';
    if (!isoDay.test(intent.firstDay || '') || !intent.startTime) return 'Informe a data completa e o horário inicial da visita.';
    if (contact.ambiguous) return 'Informe só um WhatsApp do visitante no pedido.';
    return visitSummary(await agenda.propose(sender, id, {
      areaId: matchingAreas[0].id, operation, date: intent.firstDay, startTime: intent.startTime,
      endTime: intent.endTime, durationMinutes: intent.durationMinutes,
      name: intent.visitorName, notes: intent.visitNotes, phone: contact.phone
    }));
  }

  const filter = matchingAreas.length === 1 ? { areaId: matchingAreas[0].id } : {};
  if (isoDay.test(intent.referenceDate || '')) {
    filter.from = intent.referenceDate;
    filter.to = intent.referenceDate;
  }
  let found = await agenda.listVisits(sender, filter);
  if (intent.visitCode) found = found.filter(visit => shortCode(visit._id) === intent.visitCode.toLowerCase());
  if (intent.referenceTime) found = found.filter(visit => visit.startTime === intent.referenceTime);
  if (operation === 'visit-list') return visitList(found);
  if (!found.length) return visitList(found);
  if (found.length !== 1) return 'Qual visita você quer alterar? Reenvie o pedido com o código da visita.\n' + visitList(found);
  if (operation === 'visit-reschedule' && (!isoDay.test(intent.firstDay || '') || !intent.startTime)) {
    return 'Informe a nova data completa e o horário inicial. Inclua o código ' + shortCode(found[0]._id) + ' no pedido.';
  }
  const [visit] = found;
  return visitSummary(await agenda.propose(sender, id, {
    areaId: String(visit.area), visitId: visit._id, operation, date: intent.firstDay,
    startTime: intent.startTime, endTime: intent.endTime, durationMinutes: intent.durationMinutes
  }));
}

module.exports = { contactFrom, visitSummary, handleVisit };
