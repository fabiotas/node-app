const agenda = require('./whatsappAgendaService');
const limits = require('./usageLimits');
const { contactFrom, visitSummary, handleVisit } = require('./wahaVisitAdapter');
const { fullDate, civilToday, resolveMonth } = require('./weekendAvailability');
const ai = require('./openaiAgendaInterpreter');
const visitDraft = require('./wahaVisitDraft');
const rentals = require('./wahaRentalDraft');

const reasons = { locacao: 'rental', manutencao: 'maintenance', particular: 'personal' };
const help = [
  'Comandos da agenda do ÁreaHub:',
  'ÁREAS',
  'FOTO CODIGO AAAA-MM-DD [AAAA-MM-DD] para gerar um cartão de disponibilidade.',
  'VISITAS ou descreva a visita, por exemplo: Agende uma visita amanhã às 14h para Ana.',
  'AGENDA CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'OCUPAR CODIGO AAAA-MM-DD [AAAA-MM-DD] locação|manutenção|particular',
  'LIBERAR CODIGO AAAA-MM-DD [AAAA-MM-DD]',
  'Use o código exibido em ÁREAS. O último dia do intervalo é incluído.'
].join('\n');

const normalize = value => value.normalize('NFD').replace(/\p{Mark}/gu, '').toLowerCase();
const areaCodePattern = /^[0-9a-f]{8}$/i;
const dateFollowup = /^(?:me )?(?:fale|diga|mostre|liste|mande|envie) (?:as )?datas(?: (?:(?:dos|de) )?finais de semana(?: disponiveis)?)?$/;
const monthFollowup = /^(?:e )?(?:no )?mes (que vem|seguinte)$/;
const date = value => /^\d{4}-\d{2}-\d{2}$/.test(value || '');

function proposal(action) {
  const verb = action.operation === 'release' ? 'liberar' : 'ocupar';
  const reason = { rental: 'locação', maintenance: 'manutenção', personal: 'uso particular' }[action.reason];
  const period = action.firstDay === action.lastDay ? fullDate(action.firstDay) : fullDate(action.firstDay) + ' a ' + fullDate(action.lastDay);
  if (action.operation === 'release' && action.reason === 'rental') {
    const who = action.renterName ? ' de ' + action.renterName : '';
    return 'Confirma o cancelamento da reserva' + who + ' em ' + action.areaName + ', ' + period + '?';
  }
  return 'Confirma ' + verb + ' ' + action.areaName + ' em ' + period + ', dia inteiro' + (reason ? ', motivo: ' + reason : '') + '?\n' +
    'Responda OK ou CONFIRMAR ' + action.id + ' para aplicar. O pedido expira em 15 minutos.';
}

function ownedArea(areas, code, context) {
  if (code) {
    const key = String(code).toLowerCase();
    const matches = areas.filter(area => area.id.endsWith(key));
    return matches.length === 1 ? matches[0] : null;
  }
  return areas.length === 1 ? areas[0] : areas.find(area => area.id === context?.areaId) || null;
}

async function lookupAvailability(run) {
  try {
    return await run();
  } catch (error) {
    if (error.silent || error.status) throw error;
    return 'Não consegui consultar a disponibilidade agora. Tente novamente em instantes.';
  }
}

const monthNames = ['janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro'];
const namedMonth = new RegExp('\\b(' + monthNames.join('|') + ')(?: (?:de )?(\\d{4}))?\\b');
const weekendFilter = /\b(?:fin(?:al|ais) de semana|fins? de semana|sabados e domingos)\b/;
const allFilter = /^(?:todas|todos)$|\b(?:todas as datas|todos os dias|mes inteiro|dias uteis e feriados)\b/;

const reservationNamesRequest = /\b(?:quem (?:reservou|alugou|esta com a reserva|fez a reserva)|nomes? (?:d[aeo]s? )?(?:(?:pessoas?|clientes?|hospedes?) que )?(?:reservaram|alugaram|fizeram reservas?)|(?:em )?nome de quem (?:esta|ficou|foi|e) (?:a )?(?:reserva|locacao)|(?:qual (?:e )?o )?nome (?:do responsavel|da pessoa|do cliente) (?:pela|da) (?:reserva|locacao))\b/;

const reservationListRequest = /^(?:(?:quais (?:sao )?|qual (?:e )?|(?:me )?(?:mostr[ae]|list[ae]|dig[ae]|consult[ae]|vej[ao]) |(?:quero|gostaria de) (?:ver|consultar|listar) |(?:tem|ha|teve) )?(?:(?:as?|os?|alguma[s]?) )?)(?:reservas?|loca(?:cao|coes)|alugue(?:l|is))\b(?:$| (?:de|do|da|dos|das|em|na|no|para|entre|deste|desse|neste|nesse|esse|este)\b)/;

const reservationDatesRequest = /\b(?:quais|qual|mostr[ae]|list[ae]|dig[ae]|consult[ae]|ver)\b.*\b(?:datas?|dias?)\b.*\b(?:alugad[ao]s?|reservad[ao]s?)\b/;
const reservationDateReply = new RegExp('^(?:e )?(?:(?:no mes de |no mes |em |de )?' + namedMonth.source +
  '|(?:nes[st]e|es[st]e|proximo) mes|mes (?:que vem|passado)|(?:dias? |de )?\\d{1,4}[ /-].*)$');

function monthPeriod(month) {
  const last = new Date(month + '-01T00:00:00Z');
  last.setUTCMonth(last.getUTCMonth() + 1, 0);
  return [month + '-01', last.toISOString().slice(0, 10)];
}

function reservationPeriod(clean, timeZone, context) {
  const today = civilToday(timeZone);
  const shortRange = clean.match(/\b(\d{1,2})\s*(?:a|ate)\s*(\d{1,2})\/(\d{1,2})(?:\/(\d{4}))?\b/);
  if (shortRange) {
    const [, first, last, month, year = today.slice(0, 4)] = shortRange;
    const prefix = year + '-' + month.padStart(2, '0') + '-';
    return [prefix + first.padStart(2, '0'), prefix + last.padStart(2, '0')];
  }
  const values = [...clean.matchAll(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}(?:\/\d{4})?)\b/g)].map(match => match[0]);
  if (!values.length) {
    const named = clean.match(namedMonth);
    if (named) {
      const number = String(monthNames.indexOf(named[1]) + 1).padStart(2, '0');
      const year = named[2] || (context?.month?.slice(5) === number ? context.month.slice(0, 4) : today.slice(0, 4));
      return monthPeriod(year + '-' + number);
    }
    const relative = clean.match(/\b(proximo mes|mes que vem|(?:nesse|neste|este|esse) mes|mes passado|ultimo mes)\b/);
    if (!relative) return null;
    const month = new Date(today.slice(0, 7) + '-01T00:00:00Z');
    if (/proximo|vem/.test(relative[0])) month.setUTCMonth(month.getUTCMonth() + 1);
    if (/passado|ultimo/.test(relative[0])) month.setUTCMonth(month.getUTCMonth() - 1);
    return monthPeriod(month.toISOString().slice(0, 7));
  }
  if (values.length > 2) return null;
  const explicitYear = values.find(value => value.length === 10)?.match(/\d{4}/)?.[0];
  const days = values.map(value => {
    if (date(value)) return value;
    const [day, month, year = explicitYear || today.slice(0, 4)] = value.split('/');
    return year + '-' + month.padStart(2, '0') + '-' + day.padStart(2, '0');
  });
  return [days[0], days[1] || days[0]];
}

async function naturalAvailability({ clean, context, sender, areas }) {
  if (/\b(?:cancel\w*|liber\w*|bloque\w*|ocup[ae]r|agend[ae]r|reserv[ae]r|visitas?|foto|cartao|imagem)\b/.test(clean)) return null;
  const relative = clean.match(/\b(proximo mes|mes que vem|mes seguinte|(?:nesse|neste|este|esse) mes)\b/);
  const named = clean.match(namedMonth);
  const filter = allFilter.test(clean) ? 'all' : weekendFilter.test(clean) ? 'weekends' : null;
  const namedAreas = areas.filter(area => clean.includes(normalize(area.name)) || clean.split(' ').includes(area.id.slice(-8)));
  const allAreas = /\b(?:nas? (?:duas|todas)|ambas|todos os espacos|todas as areas)\b/.test(clean);
  const selected = allAreas ? areas : namedAreas;
  const contextAreas = areas.filter(area => context?.areaIds?.includes(area.id));
  const lookup = (choices, firstDay, lastDay, scope, chooseArea = false) => lookupAvailability(() => agenda.dayAvailability(
    sender, choices.length === 1 ? choices[0].id : choices.map(area => area.id), firstDay, lastDay, scope,
    ...(chooseArea ? [true] : [])
  ));
  if (context?.kind === 'choose-area' && selected.length && !relative && !named) {
    return lookup(selected, context.firstDay, context.lastDay, filter || context.filter || null);
  }
  const continuation = Boolean(context && (/^e\b/.test(clean) || clean === named?.[0]));
  const filterReply = filter && !relative && !named && context?.firstDay &&
    /^(?:so |apenas |quero ver )?(?:os |as )?(?:finais? de semana|fim de semana|fins de semana|todas|todos|todas as datas|todos os dias)(?:[ ,].*)?$/.test(clean);
  const monthOnly = relative && (clean === relative[0] || clean === 'e ' + relative[0]);
  const query = /\b(?:disponive\w*|livre\w*|datas|todos os dias|todas as datas|agenda|fins de semana|finais de semana)\b/.test(clean);
  const exactDay = /\b\d{1,2}(?:[/-]\d{1,2}|\s+de\s+[a-z]+)\b/.test(clean);
  if (!filterReply && (!(relative || named) || exactDay || !(query || continuation || monthOnly))) return null;

  const fallback = ownedArea(areas, null, context);
  const choices = selected.length ? selected : contextAreas.length ? contextAreas : fallback ? [fallback] : [];
  if (filterReply) {
    return lookup(choices, context.firstDay, context.lastDay, filter, context.kind === 'choose-area');
  }

  const today = civilToday((choices[0] || areas[0]).timeZone);
  let month;
  if (relative) {
    const modes = { 'proximo mes': 'next', 'mes que vem': 'next', 'mes seguinte': 'following' };
    month = resolveMonth({ monthMode: modes[relative[0]] || 'current' }, today,
      context && { ...context, kind: 'weekends' })?.month;
  } else {
    const number = String(monthNames.indexOf(named[1]) + 1).padStart(2, '0');
    const anchor = continuation && context?.month ? context.month : today;
    const year = named[2] || String(Number(anchor.slice(0, 4)) + Number(number < anchor.slice(5, 7)));
    month = year + '-' + number;
  }
  if (!month) return 'Qual mês você quer consultar?';
  const inherited = continuation || monthOnly
    ? (context?.kind.startsWith('weekends') ? 'weekends' : context?.kind === 'days' ? 'all' : null) : null;
  const chooseArea = !choices.length || (context?.kind === 'choose-area' && !selected.length);
  return lookup(chooseArea ? areas : choices, ...monthPeriod(month), filter || inherited, chooseArea);
}

async function reply({ sender, id, text, audio = false }) {
  const [rawCommand, ...args] = text.trim().split(/\s+/);
  let command = normalize(rawCommand);
  if (audio && command === 'vincular') {
    return 'Digite o comando com o código para confirmar ou vincular sua conta.';
  }
  if (command === 'vincular') {
    if (args.length !== 1) return null;
    try {
      await limits.linking(sender);
      await agenda.link(sender, id, args[0]);
      return 'WhatsApp verificado no ÁreaHub. Envie ÁREAS para consultar suas áreas.';
    } catch (error) {
      if (error.silent || [400, 404, 409, 429].includes(error.status)) return null;
      throw error;
    }
  }

  try {
    const areas = await agenda.listAreas(sender);
    if (!areas.length) return null;
    if (!audio) await limits.whatsapp(sender);
    const list = () => areas.map(area => area.name + ' · código ' + area.id.slice(-8)).join('\n');
    const askArea = () => 'Qual área você quer consultar? Envie o nome completo.\n' + list();
    const contact = contactFrom(text);
    const clean = normalize(contact.text.trim()).replace(/[?!.,]+$/, '').trim().replace(/\s+/g, ' ');
    const draft = await agenda.visitDraft(sender);
    const visitInput = { sender, id, areas, contact, clean, draft };
    const continuation = draft?.kind === 'rental'
      ? await rentals.continueDraft(visitInput) : await visitDraft.continueDraft(visitInput);
    if (continuation) return continuation;
    if (contact.phone && !contact.text.replace('[telefone omitido]', '').trim()) {
      const pending = await agenda.pending(sender);
      if (pending?.operation !== 'visit-create') return 'Envie o pedido da visita junto com o WhatsApp do visitante.';
      return visitSummary(await agenda.propose(sender, id, {
        ...pending.visit, areaId: pending.areaId, operation: 'visit-create', phone: contact.phone
      }));
    }
    if (command === 'visitas' && args.length === 0) {
      return handleVisit({ sender, id, intent: { action: 'visit-list' }, areas, contact });
    }
    if (command === 'areas' && args.length === 0) return list();
    const narrowedGroup = clean.match(/^(?:so|apenas) (?:a |o )?(?:d[aeo] )?(.+)$/);
    if (narrowedGroup && !weekendFilter.test(clean) && !allFilter.test(clean)) {
      const pending = await agenda.pending(sender);
      if (pending?.operation === 'visit-cancel-group') {
        const matches = pending.cancelledVisits.filter(visit => {
          const name = normalize(visit.name || '');
          return name === narrowedGroup[1] || name.startsWith(narrowedGroup[1] + ' ');
        });
        await agenda.withdrawPending(sender, pending.id);
        if (matches.length !== 1) return 'Qual visita você quer cancelar? Pode me informar o nome e o horário.';
        return visitSummary(await agenda.propose(sender, id, {
          areaId: String(pending.areaId), visitId: matches[0].visitId, operation: 'visit-cancel'
        }));
      }
    }
    const shortApproval = /^(?:ok|sim|confirmo|pode|pode confirmar|pode agendar|pode reservar|pode cancelar|confirmo o cancelamento)$/.test(clean) && !contact.phone;
    let actionId;
    if (!audio && shortApproval) {
      const pending = await agenda.pending(sender);
      if (!pending) return 'Não há confirmação pendente. Se o pedido expirou, envie um novo.';
      actionId = pending.id;
    } else if (command === 'confirmar' || (audio && shortApproval)) {
      if (audio || args.length === 0) {
        const pending = await agenda.pending(sender);
        return pending
          ? 'Para aplicar a proposta, digite OK ou CONFIRMAR ' + pending.id + '.'
          : 'Não há confirmação pendente. Se o pedido expirou, envie um novo.';
      }
      if (args.length === 1) actionId = args[0];
    }
    if (actionId) {
      const action = await agenda.confirm(sender, id, actionId);
      const visitResult = {
        'visit-create': 'Visita agendada.', 'visit-reschedule': 'Visita reagendada.', 'visit-cancel': 'Visita cancelada.'
      }[action.operation];
      if (visitResult) return visitResult;
      if (action.operation === 'visit-cancel-group') return 'Cancelei as ' + action.cancelledVisits.length + ' visitas em ' + action.areaName + '.';
      if (action.operation === 'release' && action.reason === 'rental') return 'Reserva cancelada em ' + action.areaName + '.';
      if (action.operation === 'occupy' && action.reason === 'rental') return 'Locação registrada na agenda do ÁreaHub.';
      return action.operation === 'release' ? 'Ocupação liberada na agenda do ÁreaHub.' : 'Período ocupado na agenda do ÁreaHub.';
    }
    if (command === 'foto' && areaCodePattern.test(args[0] || '') && date(args[1]) &&
        (args.length === 2 || (args.length === 3 && date(args[2])))) {
      const area = ownedArea(areas, args[0]);
      if (!area) return askArea();
      return await lookupAvailability(() => agenda.shareAvailability(sender, area.id, args[1], args[2] || args[1]));
    }
    if (!['agenda', 'ocupar', 'liberar'].includes(command) || !areaCodePattern.test(args[0] || '') || !date(args[1])) {

      const context = await agenda.availabilityContext(sender);
      const selectedArea = areas.find(area => {
        const name = normalize(area.name);
        return clean === name || clean === 'na ' + name || clean === area.id.slice(-8);
      });
      if (context?.kind === 'reservation-area' && selectedArea) {
        return lookupAvailability(() => agenda.reservationNames(sender, selectedArea.id, context.firstDay, context.lastDay));
      }
      const reservationQuery = reservationNamesRequest.test(clean) || reservationListRequest.test(clean.replace(/^e /, '')) ||
        reservationDatesRequest.test(clean);
      const reservationFollowup = ['reservation-date', 'reservations'].includes(context?.kind) && reservationDateReply.test(clean);
      if (reservationQuery || reservationFollowup) {
        const namedAreas = areas.filter(area => clean.includes(normalize(area.name)) || clean.split(' ').includes(area.id.slice(-8)));
        const area = namedAreas.length === 1 ? namedAreas[0] : ownedArea(areas, null,
          context?.kind === 'reservation-area' || (context?.kind === 'reservation-date' && !context.areaIds) ? null : context);
        const explicitPeriod = reservationPeriod(clean, (area || areas[0]).timeZone, context);
        const inheritedPeriod = context?.firstDay && context?.lastDay ? [context.firstDay, context.lastDay]
          : context?.month && context.kind.startsWith('weekends') ? monthPeriod(context.month) : null;
        const period = explicitPeriod || (reservationQuery ? inheritedPeriod : null);
        if (!period) {
          await agenda.rememberReservationDate(sender, (area || areas[0]).id, Boolean(area));
          return 'De qual dia ou mês você quer ver as reservas?';
        }
        if (!area || namedAreas.length > 1) {
          const response = await lookupAvailability(() => agenda.reservationNames(sender, areas[0].id, ...period, true));
          return response || askArea();
        }
        return lookupAvailability(() => agenda.reservationNames(sender, area.id, ...period));
      }
      const monthly = await naturalAvailability({ clean, context, sender, areas });
      if (monthly) return monthly;
      const datesRequested = dateFollowup.test(clean);
      const monthRequested = monthFollowup.exec(clean);
      if (datesRequested || monthRequested) {
        if (!context?.kind.startsWith('weekends')) {
          return 'Você quer ver os finais de semana de qual mês?';
        }
        const area = ownedArea(areas, null, context);
        if (!area) return askArea();
        const monthMode = datesRequested ? 'context' : monthRequested[1] === 'que vem' ? 'next' : 'following';
        return await lookupAvailability(() => agenda.weekendAvailability(sender, area.id, { monthMode }, context));
      }
      const rentalRequest = rentals.isRentalRequest(clean);
      if (rentalRequest && !ai.enabled()) return await rentals.update({ ...visitInput, fresh: true });
      if (!ai.enabled() || ['ajuda', 'confirmar', 'sim', 'nao'].includes(command)) return help;
      const previousArea = areas.find(area => area.id === context?.areaId);
      const modelContext = previousArea ? {
        areaCode: previousArea.id.slice(-8), month: context.month, kind: context.kind
      } : null;
      let intent;
      try {
        await limits.modelText();
        intent = await ai.interpret(contact.text, areas, modelContext, draft?.kind === 'rental' ? null : draft?.step, draft?.kind === 'rental' ? draft.step : null);
      } catch (error) {
        if (error.status === 429) return error.message;
        if (rentalRequest) return await rentals.update({ ...visitInput, fresh: true });
        return 'Não consegui interpretar o pedido agora. Envie AJUDA para ver os comandos disponíveis.';
      }
      if (rentalRequest || (intent.action === 'occupy' && intent.reason === 'locacao')) {
        return await rentals.update({ ...visitInput, intent, fresh: true });
      }
      if (intent.action === 'rental-followup' && draft?.kind === 'rental') {
        return await rentals.update({ ...visitInput, intent });
      }
      if (intent.action === 'visit-create') return await visitDraft.update({ ...visitInput, intent, fresh: true });
      if (intent.action === 'visit-followup') {
        if (!draft || draft.kind === 'rental') return 'Envie um novo pedido de visita com a data e o horário.';
        return await visitDraft.update({ ...visitInput, intent });
      }
      if (intent.action.startsWith('visit-')) return handleVisit({ sender, id, intent, areas, contact });
      if (intent.action === 'list') return list();
      if (intent.action === 'share-image') {
        const namedAreas = areas.filter(item => clean.includes(normalize(item.name)) ||
          clean.split(/\s+/).includes(item.id.slice(-8)));
        const requestedArea = areas.length === 1 ? ownedArea(areas, intent.areaCode) :
          namedAreas.length === 1 ? namedAreas[0] : null;
        if (intent.clarify === 'area' || !requestedArea) return askArea();
        if (intent.clarify === 'date' || !date(intent.firstDay)) return 'Para qual data ou período você quer a imagem de ' + requestedArea.name + '?';
        return await lookupAvailability(() => agenda.shareAvailability(
          sender, requestedArea.id, intent.firstDay, date(intent.lastDay) ? intent.lastDay : intent.firstDay
        ));
      }
      if (intent.action === 'availability' && date(intent.firstDay) && date(intent.lastDay) && intent.firstDay !== intent.lastDay) {
        const area = ownedArea(areas, intent.areaCode, context);
        if (!area || intent.clarify === 'area') return askArea();
        const filter = /\b(?:todos os dias|todas as datas|dias uteis e feriados)\b/.test(clean) ? 'all' : null;
        return lookupAvailability(() => agenda.dayAvailability(sender, area.id, intent.firstDay, intent.lastDay, filter));
      }
      if (intent.action === 'weekend-availability') {
        if (intent.clarify === 'area') return askArea();
        if (intent.clarify === 'date') return 'De qual mês você quer ver os finais de semana?';
        const area = ownedArea(areas, intent.areaCode, context);
        if (!area) return askArea();
        const relativeMonth = clean.match(/\b(neste mes|nesse mes|este mes|esse mes|mes que vem|proximo mes)\b/);
        const monthMode = relativeMonth
          ? (/mes que vem|proximo mes/.test(relativeMonth[0]) ? 'next' : 'current')
          : intent.monthMode;
        return await lookupAvailability(() => agenda.weekendAvailability(sender, area.id, { ...intent, monthMode }, context));
      }
      if (intent.clarify === 'area') return 'Qual área você quer consultar ou alterar? Envie o nome completo.\n' + list();
      if (intent.action === 'release' && intent.reason === 'locacao') {
        const area = ownedArea(areas, intent.areaCode, context);
        if (!area) return 'Em qual área está a reserva?\n' + list();
        const first = date(intent.firstDay) ? intent.firstDay : null;
        const last = date(intent.lastDay) ? intent.lastDay : first;
        if (!first && !intent.visitorName) return 'Qual reserva você quer cancelar? Pode me dizer o nome ou a data.';
        const matches = await agenda.findRentals(sender, area.id, first, last, intent.visitorName);
        const active = matches.filter(entry => !entry.releasedAt);
        if (!active.length) return matches.length === 1 ? 'Essa reserva já consta como cancelada.' : 'Não encontrei uma reserva ativa. Pode me informar o nome ou a data?';
        if (active.length > 1) return 'Qual destas reservas você quer cancelar?\n' + active.slice(0, 12).map(entry =>
          fullDate(entry.firstDay) + (entry.renterName ? ' · ' + entry.renterName : '')).join('\n');
        return proposal(await agenda.propose(sender, id, { areaId: area.id, entryId: active[0].id, operation: 'release' }));
      }
      if (intent.clarify === 'reason') return 'Qual é o motivo da ocupação: locação, manutenção ou uso particular? Reenvie o pedido completo.';
      if (intent.clarify === 'date') return 'Qual é a data ou o período de dias inteiros? Reenvie o pedido com dia, mês e ano.';
      const mapped = { availability: 'agenda', occupy: 'ocupar', release: 'liberar' }[intent.action];
      if (!['agenda', 'ocupar', 'liberar'].includes(mapped)) return help;
      if (!date(intent.firstDay) || !date(intent.lastDay)) return 'Envie a data completa do período que você quer consultar ou alterar.';
      command = mapped;
      const selected = ownedArea(areas, intent.areaCode);
      if (command === 'agenda' && !selected) return askArea();
      args.splice(0, args.length, selected?.id.slice(-8) || intent.areaCode || '', intent.firstDay, intent.lastDay);
      if (command === 'ocupar' && typeof intent.reason === 'string') args.push(intent.reason);
    }
    const areaCode = args.shift()?.toLowerCase();
    const matches = areaCodePattern.test(areaCode || '') ? areas.filter(area => area.id.endsWith(areaCode)) : [];
    if (matches.length !== 1) return 'Envie ÁREAS para ver os códigos das suas áreas.';
    const [area] = matches;
    const firstDay = args.shift();
    const lastDay = date(args[0]) ? args.shift() : firstDay;
    if (!date(firstDay)) return help;
    const input = { areaId: area.id, firstDay, lastDay };
    if (command === 'ocupar') {
      if (reasons[normalize(args[0] || '')] === 'rental') {
        return await rentals.update({
          ...visitInput, contact: contactFrom(args.slice(1).join(' ')),
          clean: areaCode, intent: { firstDay, lastDay }, fresh: true
        });
      }
      const reason = args.length === 1 && reasons[normalize(args[0])];
      if (!reason) return help;
      return proposal(await agenda.propose(sender, id, { ...input, reason, operation: 'occupy' }));
    }
    if (args.length !== 0) return help;
    if (command === 'agenda') {
      return await lookupAvailability(async () => {
        const result = await agenda.availability(sender, area.id, firstDay, lastDay, { remember: true });
        const period = firstDay === lastDay ? fullDate(firstDay) : fullDate(firstDay) + ' a ' + fullDate(lastDay);
        return result.areaName + (result.available ? ' está disponível em ' : ' tem ocupação em ') + period + '.';
      });
    }
    const entries = await agenda.listOccupancies(sender, area.id, firstDay, lastDay);
    const entry = entries.length === 1 && entries[0];
    if (!entry || entry.firstDay !== firstDay || entry.lastDay !== lastDay) {
      return 'Informe exatamente o período completo de uma ocupação cadastrada em Minhas Áreas → Agenda.';
    }
    return proposal(await agenda.propose(sender, id, { ...input, entryId: entry.id, operation: 'release' }));
  } catch (error) {
    if (error.silent) return null;
    if (error.status) return error.message;
    throw error;
  }
}

module.exports = { reply };
