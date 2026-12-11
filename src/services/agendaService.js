const mongoose = require('mongoose');
const Area = require('../models/Area');
const Booking = require('../models/Booking');
const Visit = require('../models/Visit');
const Occupancy = require('../models/Occupancy');

const ACTIVE_STATUSES = ['pending', 'confirmed'];

function agendaError(status, message) {
  return Object.assign(new Error(message), { status });
}

function civilDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw agendaError(400, 'Informe datas no formato AAAA-MM-DD.');
  }
  const date = new Date(value + 'T00:00:00.000Z');
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw agendaError(400, 'Informe datas válidas.');
  }
  return date;
}

function localMidnight(date, timeZone) {
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone, calendar: 'iso8601', numberingSystem: 'latn', hourCycle: 'h23',
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit'
  });
  let instant = date.getTime();
  for (let attempt = 0; attempt < 4; attempt++) {
    const parts = Object.fromEntries(formatter.formatToParts(instant).map(({ type, value }) => [type, value]));
    const wallTime = Date.parse(parts.year + '-' + parts.month + '-' + parts.day +
      'T' + parts.hour + ':' + parts.minute + ':' + parts.second + 'Z');
    const difference = date.getTime() - wallTime;
    if (difference === 0) return new Date(instant);
    instant += difference;
  }
  throw agendaError(400, 'O início do dia é ambíguo no fuso desta área.');
}

function calendarRange(firstDay, lastDay, timeZone) {
  const start = civilDate(firstDay);
  const end = civilDate(lastDay);
  if (end < start) throw agendaError(400, 'A data final deve ser igual ou posterior à inicial.');
  end.setUTCDate(end.getUTCDate() + 1);
  return { start: localMidnight(start, timeZone), end: localMidnight(end, timeZone) };
}

function bookingRange(checkIn, checkOut, timeZone) {
  if ([checkIn, checkOut].every(date => date.toISOString().endsWith('T00:00:00.000Z'))) {
    return { start: localMidnight(checkIn, timeZone), end: localMidnight(checkOut, timeZone) };
  }
  return { start: checkIn, end: checkOut };
}

async function hasConflict(area, range, session) {
  const occupancy = await Occupancy.exists({
    area: area._id, releasedAt: null, start: { $lt: range.end }, end: { $gt: range.start }
  }).session(session || null);
  if (occupancy) return true;

  // Date-only bookings were stored at UTC midnight. Read them as civil dates in the area's zone.
  const candidates = await Booking.find(bookingCandidates(area, range, ACTIVE_STATUSES)).select('checkIn checkOut').session(session || null).lean();

  return candidates.some(booking => bookingOverlaps(area, range, booking));
}

function bookingCandidates(area, range, statuses) {
  return {
    area: area._id,
    status: { $in: statuses },
    checkIn: { $lt: new Date(range.end.getTime() + 86400000) },
    checkOut: { $gt: new Date(range.start.getTime() - 86400000) }
  };
}

function bookingOverlaps(area, range, booking) {
  const existing = bookingRange(booking.checkIn, booking.checkOut, area.timeZone);
  return existing.start < range.end && existing.end > range.start;
}

async function assertNoVisitConflict(area, { start, end }, session, exclude) {
  const conflict = await Visit.exists({
    area: area._id, cancelledAt: null, start: { $lt: end }, end: { $gt: start },
    ...(exclude && { _id: { $ne: exclude } })
  }).session(session || null);
  if (conflict) throw agendaError(409, 'Já existe uma visita nesse horário. Reagende ou cancele a visita antes de continuar.');
}

async function lockArea(areaId, ownerId, session, { allowAdmin = false } = {}) {
  // This write serializes conflict checks and agenda writes across both collections.
  const area = await Area.findOneAndUpdate(
    { _id: areaId, ...(!allowAdmin && { owner: ownerId }) },
    { $inc: { agendaVersion: 1 } },
    { new: true, session, timestamps: false }
  );
  if (!area) throw agendaError(404, 'Área não encontrada.');
  return area;
}

async function withAreaLock(areaId, ownerId, operation, options) {
  return mongoose.connection.transaction(async session => {
    const area = await lockArea(areaId, ownerId, session, options);
    return operation(area, session);
  });
}

function validateReason(reason) {
  if (!['rental', 'maintenance', 'personal'].includes(reason)) {
    throw agendaError(400, 'Escolha um motivo de ocupação.');
  }
}

async function occupy(area, owner, { firstDay, lastDay, reason, renterPhone, renterName }, session) {
  validateReason(reason);
  const range = calendarRange(firstDay, lastDay, area.timeZone);
  if (await hasConflict(area, range, session)) {
    throw agendaError(409, 'Já existe uma ocupação ou reserva neste período.');
  }
  await assertNoVisitConflict(area, range, session);
  const [entry] = await Occupancy.create([{
    area: area._id, ...range, firstDay, lastDay, reason, createdBy: owner,
    ...(reason === 'rental' && renterName ? { renterName } : {}),
    ...(reason === 'rental' && renterPhone ? { renterPhone } : {})
  }], { session });
  return entry;
}

async function release(area, owner, entryId, session, version) {
  const entry = await Occupancy.findOneAndUpdate(
    { _id: entryId, area: area._id, releasedAt: null, ...(version && { updatedAt: version }) },
    { releasedAt: new Date(), releasedBy: owner },
    { session }
  );
  if (!entry) throw agendaError(404, 'Ocupação ativa não encontrada ou alterada.');
}

module.exports = {
  ACTIVE_STATUSES, agendaError, calendarRange, bookingRange, bookingCandidates, bookingOverlaps, hasConflict, lockArea, withAreaLock,
  validateReason, occupy, release, assertNoVisitConflict, civilDate, localMidnight
};
