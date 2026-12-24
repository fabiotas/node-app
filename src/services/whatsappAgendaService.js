const crypto = require('node:crypto');
const mongoose = require('mongoose');
const User = require('../models/User');
const Area = require('../models/Area');
const Occupancy = require('../models/Occupancy');
const Booking = require('../models/Booking');
require('../models/Guest');
const AvailabilityContext = require('../models/WhatsAppAvailabilityContext');
const Account = require('../models/WhatsAppAccount');
const VisitDraft = require('../models/WhatsAppVisitDraft');
const Action = require('../models/WhatsAppAction');
const visits = require('./visitService');
const weekends = require('./weekendAvailability');
const agenda = require('./agendaService');
const { availabilityCard } = require('./availabilityCard');
const { publicArea } = require('./areaSharing');

const CHALLENGE_MS = 10 * 60 * 1000;
const ACTION_MS = 15 * 60 * 1000;

function hash(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function phoneNumber(value) {
  if (typeof value !== 'string' || !/^\+?[1-9]\d{7,14}$/.test(value)) {
    throw agenda.agendaError(400, 'Número de WhatsApp inválido.');
  }
  return '+' + value.replace(/^\+/, '');
}

function messageId(value) {
  if (typeof value !== 'string' || !/^[!-~]{1,255}$/.test(value)) {
    throw agenda.agendaError(400, 'Identificador de mensagem inválido.');
  }
  return value;
}

function objectId(value) {
  if (!mongoose.isObjectIdOrHexString(value)) throw agenda.agendaError(400, 'Identificador inválido.');
  return value;
}

function assistantNumber() {
  return process.env.WHATSAPP_ASSISTANT_NUMBER || null;
}

async function profile(owner) {
  const account = await Account.findOne({ owner }).select('phone verifiedAt challengeExpiresAt');
  const pendingUntil = account?.challengeExpiresAt;
  return {
    phone: account?.phone || null,
    verifiedAt: account?.verifiedAt || null,
    pendingUntil: pendingUntil > new Date() ? pendingUntil : null,
    assistantNumber: assistantNumber()
  };
}

async function createChallenge(owner) {
  await eligibleOwner(owner);
  await Account.init();
  const code = crypto.randomBytes(18).toString('base64url');
  const expiresAt = new Date(Date.now() + CHALLENGE_MS);
  await Account.findOneAndUpdate({ owner }, {
    $set: { challengeHash: hash(code), challengeExpiresAt: expiresAt }
  }, { upsert: true });
  return { code, expiresAt, assistantNumber: assistantNumber() };
}

async function revoke(owner) {
  await VisitDraft.init();
  await mongoose.connection.transaction(async session => {
    await Account.updateOne({ owner }, {
      $unset: {
        phone: 1, verifiedAt: 1, linkedByMessageId: 1,
        challengeHash: 1, challengeExpiresAt: 1, pendingAction: 1
      }
    }, { session });
    await VisitDraft.deleteMany({ owner }).session(session);
  });
}


function ineligibleSender() {
  return Object.assign(agenda.agendaError(403, 'A conta precisa estar ativa, aprovada e administrar uma área.'), {
    silent: true
  });
}

async function eligibleOwner(owner, session) {
  const user = await User.exists({ _id: owner, active: true, approvalStatus: 'approved' }).session(session || null);
  if (!user || !await Area.exists({ owner }).session(session || null)) throw ineligibleSender();
}

async function link(sender, id, code) {
  const phone = phoneNumber(sender);
  const origin = messageId(id);
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{24}$/.test(code)) {
    throw agenda.agendaError(400, 'Código de vinculação inválido.');
  }
  await Promise.all([Account.init(), VisitDraft.init()]);
  try {
    return await mongoose.connection.transaction(async session => {
      const alreadyLinked = await Account.findOne({ phone, linkedByMessageId: origin }).session(session);
      if (alreadyLinked) {
        await eligibleOwner(alreadyLinked.owner, session);
        return { linked: true };
      }
      const account = await Account.findOneAndUpdate({
        challengeHash: hash(code), challengeExpiresAt: { $gt: new Date() }
      }, {
        $set: { phone, verifiedAt: new Date(), linkedByMessageId: origin },
        $unset: { challengeHash: 1, challengeExpiresAt: 1, pendingAction: 1 }
      }, { new: true, session });
      if (!account) throw agenda.agendaError(404, 'Código inválido, usado ou expirado. Gere outro no perfil.');
      await eligibleOwner(account.owner, session);
      await VisitDraft.deleteMany({ owner: account.owner }).session(session);
      return { linked: true };
    });
  } catch (error) {
    if (error.code === 11000) throw agenda.agendaError(409, 'Este número já está vinculado a outra conta.');
    throw error;
  }
}

async function linkedAccount(sender, session, lock = false) {
  const phone = phoneNumber(sender);
  const filter = { phone, verifiedAt: { $type: 'date' } };
  const account = lock
    ? await Account.findOneAndUpdate(filter, { $inc: { version: 1 } }, { session, new: true })
    : await Account.findOne(filter).session(session || null);
  if (!account) throw ineligibleSender();
  await eligibleOwner(account.owner, session);
  return account;
}

async function listAreas(sender) {
  const account = await linkedAccount(sender);
  return Area.find({ owner: account.owner }).select('name timeZone active').sort('name');
}

function contextKey(account) {
  return hash([account.id, account.verifiedAt.toISOString(), account.linkedByMessageId].join(':'));
}

async function visitDraft(sender) {
  const account = await linkedAccount(sender);
  return VisitDraft.findOne({ _id: contextKey(account), expiresAt: { $gt: new Date() } }).lean();
}

async function updateVisitDraft(sender, sourceId, expected, draft, reset = false) {
  await VisitDraft.init();
  const revision = messageId(sourceId);
  return mongoose.connection.transaction(async session => {
    const account = await linkedAccount(sender, session, true);
    const _id = contextKey(account);
    const current = await VisitDraft.findOne({ _id, expiresAt: { $gt: new Date() } }).session(session);
    if (current?.revision === revision) return current.toObject();
    if (expected && (current?.revision !== expected.revision || String(current._id) !== expected._id)) {
      throw agenda.agendaError(409, 'O rascunho mudou ou expirou. Confira a última resposta do agente.');
    }
    if (draft?.areaId && !await Area.exists({ _id: objectId(draft.areaId), owner: account.owner }).session(session)) {
      await VisitDraft.deleteOne({ _id }).session(session);
      return null;
    }
    if (reset && account.pendingAction && await Action.exists({
      _id: account.pendingAction,
      $or: [{ operation: 'visit-create' }, { operation: 'occupy', reason: 'rental' }]
    }).session(session)) {
      account.pendingAction = undefined;
      await account.save({ session });
    }
    if (!draft) {
      await VisitDraft.deleteOne({ _id }).session(session);
      return null;
    }
    return VisitDraft.findOneAndReplace({ _id }, {
      ...draft, _id, owner: account.owner, revision, expiresAt: new Date(Date.now() + ACTION_MS)
    }, { upsert: true, new: true, session, runValidators: true }).lean();
  });
}


async function rememberAvailability(account, area, month, kind, firstDay, lastDay, selection = {}) {
  await AvailabilityContext.findByIdAndUpdate(contextKey(account), {
    $set: { area: area._id, month, kind, expiresAt: new Date(Date.now() + 30 * 60000),
      ...(firstDay && { firstDay, lastDay }), ...selection },
    $unset: { ...(!firstDay && { firstDay: 1, lastDay: 1 }),
      ...(!selection.areaIds && { areaIds: 1 }), ...(!selection.filter && { filter: 1 }) }
  }, { upsert: true, runValidators: true });
}

async function availabilityContext(sender) {
  const account = await linkedAccount(sender);
  const context = await AvailabilityContext.findOne({
    _id: contextKey(account), expiresAt: { $gt: new Date() }
  }).lean();
  if (!context) return null;
  if (!await Area.exists({ _id: context.area, owner: account.owner })) return null;
  return { areaId: String(context.area), month: context.month, kind: context.kind,
    firstDay: context.firstDay, lastDay: context.lastDay, areaIds: context.areaIds, filter: context.filter,
    clarification: context.clarification?.expiresAt > new Date() ? context.clarification : null };
}

async function rememberClarification(sender, area, operation, request) {
  const account = await linkedAccount(sender);
  const expiresAt = new Date(Date.now() + 15 * 60000);
  await AvailabilityContext.findByIdAndUpdate(contextKey(account), {
    $setOnInsert: { area: objectId(area.id), month: weekends.civilToday(area.timeZone).slice(0, 7), kind: 'clarification' },
    $set: { clarification: { operation, request: request.slice(0, 1000), expiresAt } },
    $max: { expiresAt }
  }, { upsert: true, runValidators: true });
  if (operation !== 'availability' && account.pendingAction) {
    await Account.updateOne({ _id: account._id, pendingAction: account.pendingAction }, { $unset: { pendingAction: 1 } });
  }
}

async function takeClarification(sender, clarification) {
  const account = await linkedAccount(sender);
  const result = await AvailabilityContext.updateOne({
    _id: contextKey(account), 'clarification.operation': clarification.operation,
    'clarification.request': clarification.request, 'clarification.expiresAt': { $eq: clarification.expiresAt, $gt: new Date() }
  }, { $unset: { clarification: 1 } });
  return result.modifiedCount === 1;
}

async function availability(sender, areaId, firstDay, lastDay, { remember = false } = {}) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner }).select('name timeZone');
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
  const available = !(await agenda.hasConflict(area, range));
  if (remember) await rememberAvailability(account, area, firstDay.slice(0, 7), 'interval');
  return { available, timeZone: area.timeZone, ...(remember && { areaName: area.name }) };
}

async function dayAvailability(sender, areaId, firstDay, lastDay, filter, chooseArea = false) {
  const account = await linkedAccount(sender);
  const ids = (Array.isArray(areaId) ? areaId : [areaId]).map(objectId);
  const areas = await Area.find({ _id: { $in: ids }, owner: account.owner }).select('name timeZone').sort('name');
  if (areas.length !== ids.length) throw agenda.agendaError(404, 'Área não encontrada.');
  agenda.calendarRange(firstDay, lastDay, areas[0].timeZone);
  const month = firstDay.slice(0, 7);
  if (Date.parse(lastDay) - Date.parse(firstDay) > 62 * 86400000) {
    throw agenda.agendaError(400, 'Escolha um período de até 63 dias.');
  }
  const label = fullPeriod(firstDay, lastDay);
  const selection = { areaIds: areas.map(area => area.id), ...(filter && { filter }) };
  if (chooseArea) {
    await rememberAvailability(account, areas[0], month, 'choose-area', firstDay, lastDay, selection);
    return 'Qual área você quer consultar para ' + label + '? Posso verificar todas também.\n' +
      areas.map(area => area.name).join('\n');
  }
  if (!filter) {
    await rememberAvailability(account, areas[0], month, 'choose-days', firstDay, lastDay, selection);
    return 'Para ' + label + ', você quer ver só os fins de semana ou todas as datas, incluindo dias úteis e feriados?';
  }

  const replies = await Promise.all(areas.map(area => freeDaysReply(area, firstDay, lastDay, filter, label)));
  await rememberAvailability(account, areas[0], month, filter === 'weekends' ? 'weekends' : 'days', firstDay, lastDay, selection);
  return replies.join('\n\n');
}

async function freeDaysReply(area, firstDay, lastDay, filter, label) {
  const free = [];
  for (let day = new Date(firstDay + 'T00:00:00Z'); day.toISOString().slice(0, 10) <= lastDay; day.setUTCDate(day.getUTCDate() + 1)) {
    if (filter === 'weekends' && ![0, 6].includes(day.getUTCDay())) continue;
    const date = day.toISOString().slice(0, 10);
    if (await agenda.hasConflict(area, agenda.calendarRange(date, date, area.timeZone))) continue;
    const previous = free.at(-1);
    if (previous && new Date(previous[1] + 'T00:00:00Z').getTime() === day.getTime() - 86400000) {
      previous[1] = date;
    } else {
      free.push([date, date]);
    }
  }
  const subject = area.name + ' · ' + label;
  return free.length
    ? subject + '\nDatas livres: ' + free.map(([first, last]) => fullPeriod(first, last)).join(', ') + '.'
    : subject + '\nNenhuma data livre para o filtro selecionado.';
}

function fullPeriod(first, last) {
  return first === last ? weekends.fullDate(first) : weekends.fullDate(first) + ' a ' + weekends.fullDate(last);
}

async function shareAvailability(sender, areaId, firstDay, lastDay) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner, ...publicArea })
    .select('name timeZone images shareImageIndex customShareImage');
  if (!area) throw agenda.agendaError(404, 'Escolha uma área com anúncio publicado.');
  const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
  if (firstDay < weekends.civilToday(area.timeZone)) {
    throw agenda.agendaError(400, 'Escolha uma data a partir de hoje para compartilhar.');
  }
  if (await agenda.hasConflict(area, range)) {
    return 'Há uma ocupação nesse período em ' + area.name + '. Escolha datas livres para gerar o cartão.';
  }
  const card = { areaName: area.name, shareImage: area.toJSON().shareImage, firstDay, lastDay };
  const origin = (process.env.FRONTEND_URL || 'https://areahub.com.br').split(',')[0].trim();
  const url = new URL('/areas/' + area.id, origin).href;
  const first = weekends.fullDate(firstDay);
  const dates = firstDay === lastDay ? first : first + ' a ' + weekends.fullDate(lastDay);
  let image;
  try { image = await availabilityCard(card); } catch (error) {
    console.error('Falha ao gerar cartão de disponibilidade:', error.name);
    return 'Não consegui gerar a imagem agora. Link da área: ' + url;
  }
  return { image, caption: area.name + ' · Disponível em ' + dates + '\n' + url };
}


async function weekendAvailability(sender, areaId, intent, context) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner }).select('name timeZone');
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  const today = weekends.civilToday(area.timeZone);
  const selection = weekends.resolveMonth(intent, today, context);
  if (!selection) throw agenda.agendaError(400, 'De qual mês você quer ver os finais de semana?');
  const { month, upcoming } = selection;
  const groups = await Promise.all(weekends.weekendGroups(month, upcoming ? today : undefined).map(group =>
    Promise.all(group.map(async day => ({
      ...day, free: !(await agenda.hasConflict(area, agenda.calendarRange(day.date, day.date, area.timeZone)))
    })))
  ));
  await rememberAvailability(account, area, month, upcoming ? 'weekends-upcoming' : 'weekends');
  return weekends.weekendReply(area.name, month, groups);
}

function requireRenterPhone(value) {
  if (typeof value === 'string' && /^0[\d ().-]+$/.test(value) && /^0[1-9]\d{9,10}$/.test(value.replace(/\D/g, ''))) {
    value = value.replace(/^0[ .-]*/, '');
  }
  const digits = typeof value === 'string' ? value.replace(/\D/g, '') : '';
  if (!digits || (!value.startsWith('+') && !/^(?:55)?[1-9]\d{9,10}$/.test(digits))) {
    throw agenda.agendaError(400, 'Informe o telefone ou WhatsApp de quem está alugando, com DDD.');
  }
  return visits.phoneNumber(value);
}


function present(action) {
  return {
    id: action.id, areaId: action.area, areaName: action.areaName, timeZone: action.timeZone,
    operation: action.operation, firstDay: action.firstDay, lastDay: action.lastDay, reason: action.reason,
    renterPhone: action.renterPhone, renterName: action.renterName,
    visit: action.operation.startsWith('visit-') && action.operation !== 'visit-cancel-group' ? action.visit.toObject() : undefined,
    cancelledVisits: action.cancelledVisits,
    expiresAt: action.expiresAt, appliedAt: action.appliedAt || null
  };
}

async function propose(sender, sourceId, input) {
  const sourceMessageId = messageId(sourceId);
  const areaId = objectId(input.areaId);
  if (!['occupy', 'release', 'visit-create', 'visit-cancel', 'visit-reschedule'].includes(input.operation)) {
    throw agenda.agendaError(400, 'Operação inválida.');
  }
  await Action.init();
  return mongoose.connection.transaction(async session => {
    const account = await linkedAccount(sender, session, true);
    const existing = await Action.findOne({ sourceMessageId }).session(session);
    if (existing) {
      if (!existing.owner.equals(account.owner) || existing.phone !== account.phone ||
          (!existing.appliedAt && (!account.pendingAction?.equals(existing._id) || existing.expiresAt <= new Date()))) {
        throw agenda.agendaError(409, 'Esta mensagem já foi processada.');
      }
      return present(existing);
    }
    if (await Action.exists({ confirmationMessageId: sourceMessageId }).session(session)) {
      throw agenda.agendaError(409, 'Esta mensagem já foi processada.');
    }
    if (input.draftRevision) {
      const removed = await VisitDraft.deleteOne({
        _id: contextKey(account), revision: input.draftRevision, areaId: String(areaId),
        expiresAt: { $gt: new Date() }
      }).session(session);
      if (!removed.deletedCount) throw agenda.agendaError(409, 'O rascunho mudou ou expirou. Confira a última resposta do agente.');
    }
    const area = await Area.findOne({ _id: areaId, owner: account.owner }).session(session);
    if (!area) throw agenda.agendaError(404, 'Área não encontrada.');

    let details;
    if (input.operation === 'occupy') {
      agenda.validateReason(input.reason);
      const range = agenda.calendarRange(input.firstDay, input.lastDay, area.timeZone);
      if (await agenda.hasConflict(area, range, session)) {
        throw agenda.agendaError(409, 'Já existe uma ocupação ou reserva neste período.');
      }
      await agenda.assertNoVisitConflict(area, range, session);
      details = { firstDay: input.firstDay, lastDay: input.lastDay, reason: input.reason };
      if (input.reason === 'rental') {
        details.renterPhone = requireRenterPhone(input.renterPhone);
        details.renterName = input.name?.trim().slice(0, 100);
      }
    } else if (input.operation === 'release') {
      const entry = await Occupancy.findOne({
        _id: objectId(input.entryId), area: area._id, releasedAt: null
      }).session(session);
      if (!entry) throw agenda.agendaError(404, 'Ocupação ativa não encontrada.');
      details = {
        firstDay: entry.firstDay, lastDay: entry.lastDay, reason: entry.reason,
        entry: entry._id, entryVersion: entry.updatedAt, renterName: entry.renterName
      };
    } else if (input.operation === 'visit-cancel-group') {
      if (input.visitIds.length < 2 || input.visitIds.length > 100) {
        throw agenda.agendaError(400, 'Escolha as visitas que deseja cancelar.');
      }
      const cancelledVisits = [];
      for (const visitId of input.visitIds) {
        cancelledVisits.push(await visits.prepare(area, 'visit-cancel', { visitId }, session));
      }
      details = { cancelledVisits };
    } else {
      if (input.operation === 'visit-create' && (!input.name?.trim() || !input.phone)) {
        throw agenda.agendaError(400, 'Informe o nome e o celular de quem vai visitar.');
      }
      const visit = await visits.prepare(area, input.operation, input, session);
      if (input.operation !== 'visit-cancel') {
        if (await agenda.hasConflict(area, visit, session)) throw agenda.agendaError(409, 'Já existe uma reserva ou bloqueio neste período.');
        await agenda.assertNoVisitConflict(area, visit, session, visit.visitId);
      }
      details = { visit };
    }

    const [action] = await Action.create([{
      owner: account.owner, phone: account.phone, area: area._id, areaName: area.name,
      timeZone: area.timeZone, operation: input.operation, ...details, sourceMessageId,
      expiresAt: new Date(Date.now() + ACTION_MS)
    }], { session });
    account.pendingAction = action._id;
    await account.save({ session });
    return present(action);
  });
}

async function listOccupancies(sender, areaId, firstDay, lastDay) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner });
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
  return Occupancy.find({
    area: area._id, releasedAt: null, start: { $lt: range.end }, end: { $gt: range.start }
  }).select('firstDay lastDay reason renterName').sort('start');
}

async function rememberReservationDate(sender, areaId, selected) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner }).select('timeZone');
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  await rememberAvailability(account, area, weekends.civilToday(area.timeZone).slice(0, 7),
    'reservation-date', undefined, undefined, selected ? { areaIds: [area.id] } : {});
}

async function reservationNames(sender, areaId, firstDay, lastDay, chooseArea = false) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner }).select('name timeZone');
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
  if (Date.parse(lastDay) - Date.parse(firstDay) > 62 * 86400000) {
    throw agenda.agendaError(400, 'Escolha um período de até 63 dias.');
  }
  if (chooseArea) {
    await rememberAvailability(account, area, firstDay.slice(0, 7), 'reservation-area', firstDay, lastDay);
    return null;
  }
  const [rentals, bookings] = await Promise.all([
    Occupancy.find({ area: area._id, reason: 'rental', releasedAt: null,
      start: { $lt: range.end }, end: { $gt: range.start } })
      .select('firstDay lastDay renterName start').lean(),
    Booking.find(agenda.bookingCandidates(area, range, [...agenda.ACTIVE_STATUSES, 'completed']))
      .select('guest guestModel checkIn checkOut status').populate('guest', 'name').lean()
  ]);
  const format = new Intl.DateTimeFormat('pt-BR', {
    timeZone: area.timeZone, day: '2-digit', month: '2-digit', year: 'numeric'
  });
  const items = rentals.map(rental => ({
    start: rental.start,
    text: (rental.renterName || 'Locação sem nome cadastrado') + ' · ' + fullPeriod(rental.firstDay, rental.lastDay)
  }));
  for (const booking of bookings) {
    if (!agenda.bookingOverlaps(area, range, booking)) continue;
    const period = agenda.bookingRange(booking.checkIn, booking.checkOut, area.timeZone);
    const pending = booking.status === 'pending' ? ' · aguardando confirmação' : '';
    items.push({ start: period.start,
      text: (booking.guest?.name || 'Reserva sem nome cadastrado') + ' · entrada ' + format.format(period.start) +
        ', saída ' + format.format(period.end) + pending });
  }
  await rememberAvailability(account, area, firstDay.slice(0, 7), 'reservations', firstDay, lastDay);
  const heading = area.name + ' · ' + fullPeriod(firstDay, lastDay);
  if (!items.length) return heading + '\nNão encontrei reservas nesse período.';
  return heading + '\n' + items.sort((a, b) => a.start - b.start).slice(0, 12).map(item => item.text).join('\n') +
    (items.length > 12 ? '\nPara ver as demais, consulte um período menor.' : '');
}

async function findRentals(sender, areaId, firstDay, lastDay, name) {
  const account = await linkedAccount(sender);
  const area = await Area.findOne({ _id: objectId(areaId), owner: account.owner }).select('timeZone');
  if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
  const filter = { area: area._id, reason: 'rental' };
  if (firstDay) {
    const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
    filter.start = { $lt: range.end };
    filter.end = { $gt: range.start };
  }
  const entries = await Occupancy.find(filter).select('firstDay lastDay renterName releasedAt').sort('start');
  if (!name) return entries;
  const normalize = value => (value || '').normalize('NFD').replace(/\p{Mark}/gu, '').trim().toLowerCase();
  const target = normalize(name);
  return entries.filter(entry => {
    const saved = normalize(entry.renterName);
    return saved === target || saved.startsWith(target + ' ');
  });
}

async function withdrawPending(sender, actionId) {
  const account = await linkedAccount(sender);
  const result = await Account.updateOne({ _id: account._id, pendingAction: objectId(actionId) },
    { $unset: { pendingAction: 1 } });
  if (!result.modifiedCount) throw agenda.agendaError(409, 'O pedido mudou. Confira a agenda antes de continuar.');
}

async function pending(sender) {
  const account = await linkedAccount(sender);
  if (!account.pendingAction) return null;
  const action = await Action.findOne({
    _id: account.pendingAction, owner: account.owner, phone: account.phone, expiresAt: { $gt: new Date() }
  });
  if (!action || !await Area.exists({ _id: action.area, owner: account.owner })) return null;
  return present(action);
}

async function confirm(sender, id, actionId) {
  const confirmationMessageId = messageId(id);
  await Action.init();
  try {
    return await mongoose.connection.transaction(async session => {
      const account = await linkedAccount(sender, session, true);
      const action = await Action.findOne({
        _id: objectId(actionId), owner: account.owner, phone: account.phone
      }).session(session);
      if (!action) throw agenda.agendaError(404, 'Confirmação não encontrada.');
      const area = await agenda.lockArea(action.area, account.owner, session);
      if (action.appliedAt) return present(action);
      if (await Action.exists({ sourceMessageId: confirmationMessageId }).session(session)) {
        throw agenda.agendaError(409, 'A confirmação precisa vir de uma nova mensagem.');
      }
      if (!account.pendingAction?.equals(action._id) || action.expiresAt <= new Date()) {
        throw agenda.agendaError(409, 'A confirmação expirou ou foi substituída. Envie um novo pedido.');
      }
      if (area.timeZone !== action.timeZone || area.name !== action.areaName) {
        throw agenda.agendaError(409, 'A área mudou. Envie um novo pedido.');
      }
      if (action.operation === 'occupy') {
        if (action.reason === 'rental' && !action.renterPhone) {
          throw agenda.agendaError(409, 'Esta locação está sem contato. Envie um novo pedido com o telefone de quem está alugando.');
        }
        const entry = await agenda.occupy(area, account.owner, action, session);
        action.entry = entry._id;
      } else if (action.operation === 'release') {
        await agenda.release(area, account.owner, action.entry, session, action.entryVersion);
      } else if (action.operation === 'visit-cancel-group') {
        for (const visit of action.cancelledVisits) {
          await visits.apply(area, 'visit-cancel', visit.toObject(), session);
        }
      } else {
        if (action.operation === 'visit-create' && (!action.visit.name?.trim() || !action.visit.phone)) {
          throw agenda.agendaError(409, 'Informe o nome e o celular em um novo pedido de visita.');
        }
        const entry = await visits.apply(area, action.operation, {
          ...action.visit.toObject(), acknowledgeMissingPhone: true
        }, session);
        action.visit.visitId = entry._id;
      }
      action.appliedAt = new Date();
      action.confirmationMessageId = confirmationMessageId;
      await action.save({ session });
      account.pendingAction = undefined;
      await account.save({ session });
      return present(action);
    });
  } catch (error) {
    if (error.code === 11000) throw agenda.agendaError(409, 'Esta confirmação já foi processada.');
    throw error;
  }
}

async function listVisits(sender, filter) {
  const account = await linkedAccount(sender);
  return visits.list(account.owner, { ...filter, future: true });
}

module.exports = {
  profile, createChallenge, revoke, link, listAreas, availability, availabilityContext, rememberClarification, takeClarification, dayAvailability, shareAvailability, weekendAvailability, listOccupancies, reservationNames, rememberReservationDate, findRentals, listVisits, visitDraft, updateVisitDraft, requireRenterPhone, pending, withdrawPending, propose, confirm
};
