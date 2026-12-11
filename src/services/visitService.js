const mongoose = require('mongoose');
const Area = require('../models/Area');
const Visit = require('../models/Visit');
const agenda = require('./agendaService');
const { agendaError } = agenda;

const missingPhoneWarning = 'Sem o telefone cadastrado, você pode ter dificuldade para localizar o contato depois. Confirma que quer salvar assim?';

function requireId(value) {
  if (!mongoose.isObjectIdOrHexString(value)) throw agendaError(400, 'Identificador inválido.');
  return value;
}

function phoneNumber(value) {
  if (value == null || value === '') return '';
  if (typeof value !== 'string' || !/^\+?[\d ().-]{8,30}$/.test(value)) {
    throw agendaError(400, 'Informe um WhatsApp válido, com DDD.');
  }
  let digits = value.replace(/\D/g, '');
  if (!value.startsWith('+') && /^\d{10,11}$/.test(digits)) digits = '55' + digits;
  if (!/^[1-9]\d{7,14}$/.test(digits) || (digits.startsWith('55') && !/^55[1-9]\d{9,10}$/.test(digits))) {
    throw agendaError(400, 'Informe um WhatsApp válido, com DDD.');
  }
  return '+' + digits;
}

function optionalText(value, cap) {
  if (value == null) return '';
  if (typeof value !== 'string' || value.trim().length > cap) throw agendaError(400, 'Dados do visitante inválidos.');
  return value.trim();
}

function minutes(time) {
  if (typeof time !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) {
    throw agendaError(400, 'Informe um horário válido, no formato HH:MM.');
  }
  const [hour, minute] = time.split(':').map(Number);
  return hour * 60 + minute;
}

function formatTime(time) {
  return [Math.floor(time / 60), time % 60].map(value => String(value).padStart(2, '0')).join(':');
}

function prepareSchedule(area, input) {
  const day = agenda.civilDate(input.date);
  const start = minutes(input.startTime);
  const duration = input.durationMinutes ?? 30;
  if (!Number.isInteger(duration) || duration <= 0) throw agendaError(400, 'Informe uma duração válida em minutos.');
  const end = input.endTime ? minutes(input.endTime) : start + duration;
  if (end <= start || end >= 1440) throw agendaError(400, 'O término deve ser posterior ao início e ocorrer no mesmo dia.');
  function toInstant(value) {
    const local = new Date(day);
    local.setUTCMinutes(value);
    return agenda.localMidnight(local, area.timeZone);
  }
  const range = { start: toInstant(start), end: toInstant(end) };
  if (range.start <= new Date() || range.end <= range.start) throw agendaError(400, 'Escolha um horário futuro válido.');
  return { date: input.date, startTime: formatTime(start), endTime: formatTime(end), ...range };
}

async function findActive(area, id, session) {
  const visit = await Visit.findOne({ _id: requireId(id), area: area._id, owner: area.owner, cancelledAt: null })
    .session(session || null);
  if (!visit) throw agendaError(404, 'Visita ativa não encontrada.');
  if (visit.start <= new Date()) throw agendaError(409, 'Só é possível alterar uma visita futura.');
  return visit;
}

async function prepare(area, operation, input, session) {
  if (operation === 'visit-create') {
    return {
      ...prepareSchedule(area, input),
      name: optionalText(input.name, 100), phone: phoneNumber(input.phone), notes: optionalText(input.notes, 500)
    };
  }
  const current = await findActive(area, input.visitId, session);
  if (!['visit-reschedule', 'visit-cancel'].includes(operation)) throw agendaError(400, 'Operação inválida.');
  if (input.version && current.updatedAt.getTime() !== new Date(input.version).getTime()) {
    throw agendaError(409, 'A visita mudou. Atualize a agenda antes de continuar.');
  }
  const schedule = operation === 'visit-reschedule' ? prepareSchedule(area, input) : {
    date: current.date, startTime: current.startTime, endTime: current.endTime
  };
  return {
    ...schedule, visitId: current._id, version: current.updatedAt,
    name: current.name, phone: current.phone, notes: current.notes
  };
}

async function apply(area, operation, input, session) {
  const details = await prepare(area, operation, input, session);
  const filter = { _id: details.visitId, area: area._id, owner: area.owner };
  if (operation === 'visit-cancel') {
    return Visit.findOneAndUpdate(filter, { cancelledAt: new Date() }, { session, new: true });
  }
  if (!details.phone && input.acknowledgeMissingPhone !== true) throw agendaError(422, missingPhoneWarning);
  if (await agenda.hasConflict(area, details, session)) {
    throw agendaError(409, 'Já existe uma reserva ou bloqueio neste período.');
  }
  await agenda.assertNoVisitConflict(area, details, session, details.visitId);
  if (operation === 'visit-reschedule') {
    const { date, startTime, endTime, start, end } = details;
    return Visit.findOneAndUpdate(filter, { date, startTime, endTime, start, end }, { session, new: true });
  }
  const [created] = await Visit.create([{ ...details, area: area._id, owner: area.owner }], { session });
  return created;
}

async function list(owner, { areaId, from, to, future = false, cancelledOnly = false }) {
  const scope = { owner };
  if (areaId) scope._id = requireId(areaId);
  const areas = await Area.find(scope).select('name timeZone').sort('name');
  if (areaId && !areas.length) throw agendaError(404, 'Área não encontrada.');
  const filter = { owner, area: { $in: areas.map(area => area._id) } };
  if (from || to) {
    const first = agenda.civilDate(from);
    const last = agenda.civilDate(to);
    if (last < first || last - first > 62 * 86400000) throw agendaError(400, 'Escolha um intervalo válido de até 63 dias.');
    filter.date = { $gte: from, $lte: to };
  } else if (!future) {
    throw agendaError(400, 'Informe o período da consulta.');
  }
  if (future) {
    filter.cancelledAt = cancelledOnly ? { $type: 'date' } : null;
    filter.start = { $gt: new Date() };
  }
  const visits = await Visit.find(filter).sort({ start: 1, _id: 1 }).limit(future ? 100 : 1500).lean();
  const areaMap = new Map(areas.map(area => [area.id, area]));
  return visits.map(visit => {
    const area = areaMap.get(String(visit.area));
    return { ...visit, areaName: area.name, timeZone: area.timeZone };
  });
}

module.exports = { missingPhoneWarning, requireId, phoneNumber, prepare, apply, list };
