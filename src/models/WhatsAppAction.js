const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  area: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
  areaName: { type: String, required: true },
  phone: { type: String, required: true },
  timeZone: { type: String, required: true },
  operation: { type: String, enum: ['occupy', 'release'], required: true },
  firstDay: { type: String, required: true },
  lastDay: { type: String, required: true },
  reason: { type: String, enum: ['rental', 'maintenance', 'personal'], required: true },
  entry: { type: mongoose.Schema.Types.ObjectId, ref: 'Occupancy' },
  entryVersion: Date,
  expiresAt: { type: Date, required: true },
  sourceMessageId: { type: String, required: true, unique: true },
  confirmationMessageId: String,
  appliedAt: Date
}, { timestamps: true });

schema.index({ confirmationMessageId: 1 }, { unique: true, sparse: true });
schema.index({ owner: 1, createdAt: -1 });

module.exports = mongoose.model('WhatsAppAction', schema);
