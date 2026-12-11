const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  area: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
  areaName: { type: String, required: true },
  phone: { type: String, required: true },
  timeZone: { type: String, required: true },
  operation: { type: String, enum: ['occupy', 'release', 'visit-create', 'visit-reschedule', 'visit-cancel', 'visit-cancel-group'], required: true },
  renterName: String,
  renterPhone: String,
  firstDay: String,
  lastDay: String,
  reason: { type: String, enum: ['rental', 'maintenance', 'personal'] },
  entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Occupancy' },
  entryVersion: Date,
  visit: {
    visitId: mongoose.Schema.Types.ObjectId,
    version: Date,
    date: String,
    startTime: String,
    endTime: String,
    name: String,
    phone: String,
    notes: String
  },
  cancelledVisits: [{ visitId: mongoose.Schema.Types.ObjectId, version: Date, date: String, startTime: String, name: String }],
  expiresAt: { type: Date, required: true },
  sourceMessageId: { type: String, required: true, unique: true },
  confirmationMessageId: String,
  appliedAt: Date
}, { timestamps: true });

schema.index({ confirmationMessageId: 1 }, { unique: true, sparse: true });
schema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model('WhatsAppAction', schema);
