const agenda = require('./whatsappAgendaService');
const { missingPhoneWarning } = require('./visitService');

const phonePattern = /(?<![\d+])(?:(?:\+?55[ .-]*|0[ .-]*)?(?:\(\d{2}\)|\d{2})[ .-]*\d{4,5}[ .-]*\d{4}|\+?[1-9]\d{7,14}|\+\d{1,3}(?:[ .-]+\d{2,5}){2,4})(?!\d)/g;
const spokenDigits = /\b(?:(?:zero|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove)[ ,.-]+){4,}(?:zero|um|uma|dois|duas|três|tres|quatro|cinco|seis|sete|oito|nove)\b/gi;
const digitWords = { zero: '0', um: '1', uma: '1', dois: '2', duas: '2', 'três': '3', tres: '3', quatro: '4', cinco: '5', seis: '6', sete: '7', oito: '8', nove: '9' };
const isoDay = /^\d{4}-\d{2}-\d{2}$/;

function contactFrom(text) {
  const phones = new Set();
  const sanitized = text.replace(phonePattern, (phone, offset) => {
    const before = text.slice(Math.max(0, offset - 24), offset);
    if (phone.length === 8 && /c[oó]digo\s*(?:da visita\s*)?:?\s*$/i.test(before)) return phone;
    phones.add(phone);
    return '[telefone omitido]';
  }).replace(spokenDigits, phrase => {
    const digits = phrase.toLowerCase().match(/\p{L}+/gu).map(word => digitWords[word]).join('');
    if (digits.length >= 10 && digits.length <= 13) phones.add(digits);
    return '[telefone omitido]';
  });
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
  lines.push('Se os dados estiverem corretos, digite OK ou CONFIRMAR ' + action.id + ' para aplicar. O pedido expira em 15 minutos.');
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

async function handleVisit({ sender, id, intent, areas }) {
  const operation = intent.action;
  const matchingAreas = intent.areaCode ? areas.filter(area => area.id.endsWith(intent.areaCode)) : areas;
  if (intent.areaCode && matchingAreas.length !== 1) return 'Qual é o nome completo da área?';
  const filter = matchingAreas.length === 1 ? { areaId: matchingAreas[0].id } : {};
  if (isoDay.test(intent.referenceDate || '')) {
    filter.from = intent.referenceDate;
    filter.to = intent.referenceDate;
  }
  if (operation === 'visit-cancel' && !filter.from && !intent.visitorName && !intent.visitCode) {
    return 'Qual visita você quer cancelar? Pode me dizer o nome ou a data.';
  }
  const match = entries => entries.filter(visit => {
    if (intent.visitCode && shortCode(visit._id) !== intent.visitCode.toLowerCase()) return false;
    if (intent.referenceTime && visit.startTime !== intent.referenceTime) return false;
    if (!intent.visitorName || operation === 'visit-list') return true;
    const normalizeName = value => (value || '').normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase().trim();
    const name = normalizeName(intent.visitorName);
    const saved = normalizeName(visit.name);
    return saved === name || saved.startsWith(name + ' ');
  });
  const active = await agenda.listVisits(sender, filter);
  const found = match(active);
  if (operation === 'visit-list') return visitList(found);
  if (operation === 'visit-cancel' && !found.length) {
    const previous = await agenda.listVisits(sender, { ...filter, cancelledOnly: true });
    if (match(previous).length === 1) return 'Essa visita já consta como cancelada.';
  }
  if (!found.length) return 'Não encontrei uma visita ativa com esses dados. Você pode me informar a data ou o código da visita?';
  if (operation === 'visit-cancel' && intent.allMatches && filter.from && found.length > 1) {
    const selectedArea = String(found[0].area);
    if (found.some(visit => String(visit.area) !== selectedArea)) return 'De qual área você quer cancelar as visitas?';
    if (active.length >= 100) return 'Há muitas visitas nessa data. Informe um horário ou nome para refinar a busca.';
    const action = await agenda.propose(sender, id, {
      areaId: selectedArea, operation: 'visit-cancel-group', visitIds: found.map(visit => visit._id)
    });
    const items = action.cancelledVisits.map(visit => (visit.name || 'Visitante sem nome') + ' às ' + visit.startTime);
    return 'Confirma cancelar as ' + items.length + ' visitas de ' + filter.from.split('-').reverse().join('/') +
      ' em ' + action.areaName + '?\n' + items.join('\n');
  }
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
