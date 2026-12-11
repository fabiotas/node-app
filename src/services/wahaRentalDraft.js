const agenda = require('./whatsappAgendaService');
const phonePrompt = 'Qual é o telefone ou WhatsApp de quem está alugando? Envie o número com DDD.';
const { civilDate } = require('./agendaService');
const { civilToday, fullDate } = require('./weekendAvailability');

const rentalRequest = /^(?:(?:quero|desejo|preciso)\s+(?:de\s+)?|(?:gostaria de)\s+)?(?:gravar|registrar|marcar|agendar|criar|fazer|confirmar)\s+(?:(?:uma|a|minha)\s+)?(?:reserva|locacao)\b|^(?:aluguei|reservei|fechei (?:uma |a )?locacao)\b/;
const isRentalRequest = text => rentalRequest.test(text);
const cancelDraft = /^(?:cancelar|cancela|desistir)(?: (?:o )?rascunho(?: da reserva)?)?$/;
const monthlyDays = /(?:\bdias?\s+|^)(\d{1,2})(?:\s*(?:e|a|ate)\s*(\d{1,2}))?\s+(?:deste|desse|do proximo|do mes que vem)\s+(?:mes\b)?/;
const datesOnly = /^(?:dias?\s+)?(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?)(?:\s+(?:e|a|ate)\s+(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?))?$/;
const cleanName = name => name.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();

function datesIn(text, timeZone, now = new Date()) {
  const today = civilToday(timeZone, now);
  const relative = monthlyDays.exec(text + ' ');
  if (relative) {
    const date = new Date(today.slice(0, 7) + '-01T00:00:00Z');
    if (/proximo|que vem/.test(relative[0])) date.setUTCMonth(date.getUTCMonth() + 1);
    const month = date.toISOString().slice(0, 7);
    if (relative[2] && /\be\b/.test(relative[0]) && Number(relative[2]) - Number(relative[1]) !== 1) return [];
    return [relative[1], relative[2] || relative[1]].map(day => month + '-' + day.padStart(2, '0'));
  }
  const found = [...text.matchAll(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?)\b/g)];
  if (!found.length || found.length > 2) return [];
  const days = found.map(([value]) => {
    if (value.includes('-')) return value;
    const [day, month, year] = value.split('/');
    const suffix = month.padStart(2, '0') + '-' + day.padStart(2, '0');
    const sameYear = today.slice(0, 4) + '-' + suffix;
    return year ? year + '-' + suffix : sameYear >= today ? sameYear : (Number(today.slice(0, 4)) + 1) + '-' + suffix;
  });
  if (days.length === 2 && /\be\b/.test(text.slice(found[0].index + found[0][0].length, found[1].index)) &&
      Date.parse(days[1]) - Date.parse(days[0]) !== 86400000) return [];
  return days;
}

function summarize(action) {
  const start = fullDate(action.firstDay);
  const end = fullDate(action.lastDay);
  const period = start === end ? start : start + ' a ' + end;
  return 'Confirma registrar a locação em ' + action.areaName + ' de ' + period +
    ', por dia inteiro, para ' + action.renterName + '?\nContato de quem está alugando: ' + action.renterPhone + '\nSe os dados estiverem corretos, digite OK ou CONFIRMAR ' + action.id + ' para gravar. O pedido expira em 15 minutos.';
}

async function update({ sender, id, areas, clean, draft, contact = {}, intent = {}, fresh = false }) {
  const previous = fresh || draft?.kind !== 'rental' ? {} : draft;
  const literal = ' ' + clean.replace(/[^a-z0-9]+/g, ' ').trim() + ' ';
  const named = areas.filter(area => {
    const name = cleanName(area.name).replace(/[^a-z0-9]+/g, ' ').trim();
    return literal.includes(' ' + area.id.slice(-8) + ' ') || (name && literal.includes(' ' + name + ' '));
  });
  const area = named.length === 1 ? named[0] : named.length === 0 && intent.clarify !== 'area'
    ? areas.find(item => item.id === previous.areaId) || (areas.length === 1 ? areas[0] : null) : null;
  const data = { kind: 'rental', areaId: area?.id, firstDay: previous.firstDay, lastDay: previous.lastDay, dateExpression: previous.dateExpression };
  data.name = intent.visitorName?.trim() || previous.name;
  data.phone = previous.phone;
  let contactError;
  if (contact.ambiguous) {
    data.phone = undefined;
    contactError = 'Envie apenas um telefone de quem está alugando, com DDD.';
  } else if (contact.phone) {
    try {
      data.phone = agenda.requireRenterPhone(contact.phone);
    } catch (error) {
      if (!error.status) throw error;
      data.phone = undefined;
      contactError = 'Informe um telefone válido, com DDD.';
    }
  }
  const rawDates = [...clean.matchAll(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?)\b/g)];
  const dateText = monthlyDays.exec(clean + ' ')?.[0] || (rawDates.length
    ? clean.slice(rawDates[0].index, rawDates.at(-1).index + rawDates.at(-1)[0].length).slice(0, 140)
    : undefined);
  if (dateText) data.dateExpression = dateText;
  else if (intent.firstDay) {
    data.firstDay = intent.firstDay;
    data.lastDay = intent.lastDay || intent.firstDay;
    data.dateExpression = undefined;
  }

  let prompt;
  if (!area) {
    data.step = 'area';
    prompt = 'Em qual área será a locação?\n' + areas.map(item => item.name).join('\n');
  } else {
    if (data.dateExpression) {
      const [start, end = start] = datesIn(data.dateExpression, area.timeZone);
      data.firstDay = start;
      data.lastDay = end;
      data.dateExpression = undefined;
    }
    data.step = 'dates';
    if (!data.firstDay) {
      prompt = 'Qual é o dia ou período da locação em ' + area.name + '?';
    } else {
      try {
        civilDate(data.firstDay);
        civilDate(data.lastDay);
        if (data.firstDay < civilToday(area.timeZone) || data.lastDay < data.firstDay) {
          prompt = 'Informe um período válido a partir de hoje, com o último dia igual ou posterior ao primeiro.';
        }
      } catch (error) {
        if (!error.status) throw error;
        prompt = 'Essa data não é válida. Qual é o dia ou período da locação?';
      }
    }
  }
  if (!prompt && !data.name) {
    data.step = 'name';
    prompt = 'Em nome de quem fica a reserva?';
  }
  if (!prompt && !data.phone) {
    data.step = 'phone';
    prompt = contactError || phonePrompt;
  }
  if (!prompt) data.step = 'summary';
  const saved = await agenda.updateVisitDraft(sender, id, draft, data, fresh);
  if (!saved) return 'A área não está mais disponível na sua conta.';
  if (prompt) return prompt;
  return summarize(await agenda.propose(sender, id, {
    ...data, operation: 'occupy', reason: 'rental', renterPhone: saved.phone, draftRevision: saved.revision
  }));
}

async function continueDraft(input) {
  const { draft, clean, sender, id, areas } = input;
  if (draft?.kind !== 'rental') return null;
  if (cancelDraft.test(clean)) {
    await agenda.updateVisitDraft(sender, id, draft, null, true);
    return 'Rascunho da locação descartado.';
  }
  if (draft.step === 'phone' && /\b(?:sem (?:o )?(?:telefone|numero|contato|whatsapp)|nao (?:tenho|sei))\b/.test(clean)) {
    return 'O contato é obrigatório para registrar a locação. ' + phonePrompt;
  }
  const name = input.contact.text.replaceAll('[telefone omitido]', '').trim();
  if (draft.step === 'name' && /^[\p{L}][\p{L}\p{Mark}'’ -]{0,79}$/u.test(name)
      && !/^(?:sim|nao|ok|pode|confirmo)$/.test(clean)
      && !/\b(?:agenda|consulta|datas|visita|reserva|cancel\w*|amanha|hoje)\b/.test(clean)) {
    return update({ ...input, intent: { visitorName: name } });
  }
  const includesPhone = /^(?:(?:o )?(?:telefone|whatsapp|contato|numero)(?: e)?\s*:?\s*)?(?:\[telefone omitido\][\s,;/.+-]*)+$/;
  if (includesPhone.test(clean) || (draft.step === 'phone' && (input.contact.phone || input.contact.ambiguous))) {
    return update(input);
  }
  if (draft.step === 'phone' && /^[\d (),.\-+]+$/.test(clean)) {
    return 'Informe um telefone válido, com DDD.';
  }
  if (datesOnly.test(clean) || monthlyDays.exec(clean + ' ')?.[0].trim() === clean || areas.some(area => clean === cleanName(area.name))) {
    return update(input);
  }
  return null;
}

module.exports = { isRentalRequest, update, continueDraft, datesIn };
