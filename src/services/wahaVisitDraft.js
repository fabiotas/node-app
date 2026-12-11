const agenda = require('./whatsappAgendaService');
const { civilDate, localMidnight } = require('./agendaService');
const { phoneNumber } = require('./visitService');
const { civilToday, fullDate } = require('./weekendAvailability');
const { visitSummary } = require('./wahaVisitAdapter');

const normalize = value => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
const datePattern = /(?<![\d/])(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?(?![\d/])/;
const isoPattern = /\b\d{4}-\d{2}-\d{2}\b/;
const timePattern = /\b(\d{1,2})(?::(\d{2})|h(\d{2})?|\s*(?:horas?|hrs?))\b/gi;
const affirmative = /^(?:sim|isso(?: mesmo)?|correto|confirmo)$/;
const negative = /^(?:nao|incorreto)$/;
const skipPhone = /\b(?:sem (?:o )?(?:telefone|numero|contato|whatsapp)|nao (?:tenho|sei)(?: o (?:telefone|numero|contato|whatsapp))?)\b/;
const cancelDraft = /^(?:cancelar|cancela|desistir)(?: (?:o )?rascunho(?: da visita)?)?$/;
const correctionTime = /^(?:as\s+)?(\d{1,2})$/;

function visitFields(text, intent = {}, hourOnly = false) {
  const dates = [...text.matchAll(new RegExp(datePattern, 'g')), ...text.matchAll(new RegExp(isoPattern, 'g'))];
  const date = datePattern.exec(text);
  const rawDay = date
    ? [date[3], date[2].padStart(2, '0'), date[1].padStart(2, '0')].filter(Boolean).join('-')
    : text.match(isoPattern)?.[0];
  const times = [...text.matchAll(timePattern)].map(match =>
    match[1].padStart(2, '0') + ':' + (match[2] || match[3] || '00'));
  const hour = hourOnly && correctionTime.exec(text);
  return {
    day: dates.length > 1 ? 'ambiguous' : rawDay || intent.visitDay || intent.firstDay,
    startTime: times[0] || (hour && hour[1].padStart(2, '0') + ':00') || intent.startTime,
    endTime: times[1] || intent.endTime,
    durationMinutes: intent.durationMinutes,
    name: intent.visitorName,
    notes: intent.visitNotes
  };
}

function validDay(date) {
  try { return civilDate(date); } catch (error) {
    if (!error.status) throw error;
    return null;
  }
}

function nextOccurrence(monthDay, today) {
  const startYear = Number(today.slice(0, 4));
  for (let year = startYear; year <= startYear + 8; year++) {
    const date = year + '-' + monthDay;
    if (date >= today && validDay(date)) return date;
  }
  return null;
}

function scheduleDay(day, startTime, timeZone, now = new Date()) {
  const today = civilToday(timeZone, now);
  if (day === 'today') day = today;
  if (day === 'tomorrow') day = new Date(Date.parse(today + 'T00:00:00Z') + 86400000).toISOString().slice(0, 10);
  const date = /^\d{2}-\d{2}$/.test(day) ? nextOccurrence(day, today) : day;
  const civil = date && validDay(date);
  if (!civil) return {};
  if (date < today) return { past: date, correction: nextOccurrence(date.slice(5), today) };
  if (startTime) {
    const [hour, minute] = startTime.split(':').map(Number);
    civil.setUTCHours(hour, minute);
    if (localMidnight(civil, timeZone) <= now) return { date, pastTime: true };
  }
  return { date };
}

function selectedArea(areas, text, code) {
  const matches = code
    ? areas.filter(area => area.id.endsWith(String(code).toLowerCase()))
    : areas.filter(area => [normalize(area.name), area.id.slice(-8)].includes(text));
  return matches.length === 1 ? matches[0] : null;
}

async function update({ sender, id, areas, contact, clean, draft, intent, fresh = false }) {
  const fields = visitFields(clean, intent, draft?.step === 'time' && !fresh);
  const areaPicked = selectedArea(areas, clean, intent?.areaCode);
  const area = areaPicked || (!fresh && areas.find(item => item.id === draft?.areaId)) ||
    ((!intent?.areaCode && intent?.clarify !== 'area' && areas.length === 1) ? areas[0] : null);
  const {
    day, startTime, endTime, durationMinutes, name, notes, phone, correction
  } = (!fresh && draft) || {};
  const data = {
    areaId: area?.id, day, startTime, endTime, durationMinutes, name, notes, phone, correction
  };
  for (const [key, value] of Object.entries(fields)) {
    if (value != null && value !== false) data[key] = value;
  }
  if (fields.endTime) data.durationMinutes = undefined;
  if (fields.durationMinutes && !fields.endTime) data.endTime = undefined;
  if (fields.day) data.correction = undefined;
  if (correction && !fields.day && affirmative.test(clean)) {
    data.day = correction;
    data.correction = undefined;
  }
  if (correction && !fields.day && negative.test(clean)) {
    data.day = undefined;
    data.correction = undefined;
  }
  if (contact.ambiguous) {
    data.phone = undefined;
  } else if (contact.phone) {
    data.phone = phoneNumber(contact.phone);
  }

  let prompt;
  let resolved;
  if (!area) {
    data.step = 'area';
    prompt = 'Em qual área será a visita?\n' + areas.map(item => item.name).join('\n');
  } else {
    const validTime = /^([01]\d|2[0-3]):[0-5]\d$/;
    const start = validTime.test(data.startTime || '') ? data.startTime : undefined;
    resolved = data.day ? scheduleDay(data.day, start, area.timeZone) : {};
    if (resolved.date) data.day = resolved.date;
    if (resolved.past) {
      data.step = 'correction';
      data.correction = resolved.correction;
      prompt = fullDate(resolved.past) + ' já passou. ' + (data.correction
        ? 'Você quis dizer ' + fullDate(data.correction) + (start ? ' às ' + start : '') + '?'
        : 'Qual é a data correta?');
    } else if (!resolved.date) {
      data.step = 'day';
      prompt = data.day === 'ambiguous' ? 'Qual das datas você quer usar para a visita?'
        : data.day ? 'Essa data não é válida. Qual é a data da visita?' : 'Qual é a data da visita em ' + area.name + '?';
    } else if (!start || resolved.pastTime) {
      data.step = 'time';
      data.startTime = undefined;
      prompt = (resolved.pastTime ? 'Esse horário já passou. ' : '') +
        'Que horas começa a visita de ' + fullDate(resolved.date) + ' em ' + area.name + '?';
    } else if (!data.name?.trim()) {
      data.step = 'name';
      prompt = 'Qual é o nome de quem vai visitar?';
    } else if (contact.ambiguous || !data.phone) {
      data.step = 'phone';
      prompt = (contact.ambiguous ? 'Informe só um número. ' : '') +
        'Qual é o celular de quem vai visitar, com DDD?';
    } else {
      data.step = 'summary';
    }
  }
  const saved = await agenda.updateVisitDraft(sender, id, draft, data, fresh);
  if (!saved) return 'A área da visita não está mais disponível na sua conta.';
  if (prompt) return prompt;
  return visitSummary(await agenda.propose(sender, id, {
    ...data, operation: 'visit-create', date: resolved.date, draftRevision: saved.revision
  }));
}

async function continueDraft(input) {
  const { draft, clean, areas, contact, sender, id } = input;
  if (cancelDraft.test(clean)) {
    if (!draft && (await agenda.pending(sender))?.operation !== 'visit-create') return null;
    await agenda.updateVisitDraft(sender, id, draft, null, true);
    return 'Agendamento de visita descartado.';
  }
  if (!draft) return null;
  const remainder = clean.replaceAll('[telefone omitido]', '').trim();
  const timeOnly = /^(?:as\s+)?\d{1,2}(?::\d{2}|h\d{0,2}|\s*(?:horas?|hrs?))$/;
  const dateAndTime = /^(?:dia\s+)?(?:\d{1,2}\/\d{1,2}(?:\/\d{4})?|\d{4}-\d{2}-\d{2})(?:\s+(?:as\s+)?\d{1,2}(?::\d{2}|h\d{0,2}|\s*(?:horas?|hrs?)))?$/;
  if (draft.step === 'name' && /^[\p{L}][\p{L}\p{Mark}'’ -]{0,79}$/u.test(remainder)
      && !/^(?:sim|nao|ok|pode|confirmo)$/.test(remainder)
      && !/\b(?:agenda|consulta|datas|visita|reserva|cancel\w*|amanha|hoje)\b/.test(remainder)) {
    return update({ ...input, intent: { visitorName: contact.text.replaceAll('[telefone omitido]', '').trim() } });
  }
  if (selectedArea(areas, clean) || (!remainder && (contact.phone || contact.ambiguous)) ||
      (draft.step === 'phone' && skipPhone.test(clean)) || timeOnly.test(clean) || dateAndTime.test(clean) ||
      (draft.step === 'time' && correctionTime.test(clean)) || (draft.step === 'correction' && (affirmative.test(clean) || negative.test(clean)))) {
    return update(input);
  }
  return null;
}

module.exports = { update, continueDraft, scheduleDay, visitFields };
