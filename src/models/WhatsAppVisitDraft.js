const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String,
  owner: { type: mongoose.Schema.Types.ObjectId, required: true, index: true },
  revision: { type: String, required: true },
  kind: { type: String, enum: ['rental'] },
  firstDay: String,
  lastDay: String,
  dateExpression: String,
  areaId: String,
  day: String,
  startTime: String,
  endTime: String,
  durationMinutes: Number,
  name: String,
  notes: String,
  phone: String,
  skipPhone: Boolean,
  correction: String,
  step: { type: String, required: true },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { versionKey: false });

module.exports = mongoose.model('WhatsAppVisitDraft', schema);
