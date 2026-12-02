const mongoose = require('mongoose');
const Area = require('../models/Area');
const Occupancy = require('../models/Occupancy');
const agenda = require('../services/agendaService');

function checkId(id) {
  if (!mongoose.isObjectIdOrHexString(id)) throw agenda.agendaError(400, 'Identificador inválido.');
}

function sendError(res, error) {
  if (!error.status) console.error('Erro na agenda:', error);
  return res.status(error.status || 500).json({
    success: false,
    message: error.status ? error.message : 'Não foi possível consultar ou alterar a agenda.'
  });
}

const availability = scope => async (req, res) => {
  try {
    checkId(req.params.id);
    const area = await Area.findOne({ _id: req.params.id, ...scope(req) }).select('timeZone');
    if (!area) throw agenda.agendaError(404, 'Área não encontrada.');

    const { firstDay, lastDay, checkIn, checkOut } = req.query;
    let range;
    if (firstDay !== undefined || lastDay !== undefined) {
      range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
    } else {
      const start = new Date(checkIn);
      const end = new Date(checkOut);
      if (typeof checkIn !== 'string' || typeof checkOut !== 'string' || !(start < end)) {
        throw agenda.agendaError(400, 'Informe um intervalo válido.');
      }
      range = agenda.bookingRange(start, end, area.timeZone);
    }
    const available = !(await agenda.hasConflict(area, range));
    res.json({ success: true, data: { available, area: area._id, timeZone: area.timeZone } });
  } catch (error) {
    sendError(res, error);
  }
};

exports.availability = availability(() => ({
  active: true,
  $or: [{ approvalStatus: 'approved' }, { approvalStatus: { $exists: false } }]
}));
exports.ownerAvailability = availability(req => ({ owner: req.user._id }));

exports.list = async (req, res) => {
  try {
    checkId(req.params.id);
    const area = await Area.findOne({ _id: req.params.id, owner: req.user._id }).select('timeZone');
    if (!area) throw agenda.agendaError(404, 'Área não encontrada.');
    const entries = await Occupancy.find({ area: area._id, releasedAt: null })
      .select('firstDay lastDay reason').sort('start');
    res.json({ success: true, data: { entries, timeZone: area.timeZone } });
  } catch (error) {
    sendError(res, error);
  }
};

exports.create = async (req, res) => {
  try {
    checkId(req.params.id);
    const { firstDay, lastDay, reason } = req.body;
    if (!['rental', 'maintenance', 'personal'].includes(reason)) {
      throw agenda.agendaError(400, 'Escolha um motivo de ocupação.');
    }
    const entry = await agenda.withAreaLock(req.params.id, req.user._id, async (area, session) => {
      const range = agenda.calendarRange(firstDay, lastDay, area.timeZone);
      if (await agenda.hasConflict(area, range, session)) {
        throw agenda.agendaError(409, 'Já existe uma ocupação ou reserva neste período.');
      }
      const [created] = await Occupancy.create([{
        area: area._id, ...range, firstDay, lastDay, reason, createdBy: req.user._id
      }], { session });
      return created;
    });
    res.status(201).json({ success: true, data: entry });
  } catch (error) {
    sendError(res, error);
  }
};

exports.release = async (req, res) => {
  try {
    checkId(req.params.id);
    checkId(req.params.entryId);
    await agenda.withAreaLock(req.params.id, req.user._id, async (area, session) => {
      const entry = await Occupancy.findOneAndUpdate(
        { _id: req.params.entryId, area: area._id, releasedAt: null },
        { releasedAt: new Date(), releasedBy: req.user._id },
        { session }
      );
      if (!entry) throw agenda.agendaError(404, 'Ocupação ativa não encontrada.');
    });
    res.json({ success: true });
  } catch (error) {
    sendError(res, error);
  }
};
