const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  _id: String,
  area: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
  month: { type: String, required: true },
  kind: { type: String, enum: ['interval', 'weekends', 'weekends-upcoming', 'days', 'choose-days', 'choose-area', 'reservation-area', 'reservation-date', 'reservations', 'clarification'], required: true },
  areaIds: { type: [String], default: undefined },
  filter: String,
  firstDay: String,
  lastDay: String,
  clarification: {
    operation: { type: String, enum: ['schedule', 'cancel', 'availability', 'cancel-visit', 'cancel-reservation'] },
    request: String,
    expiresAt: Date
  },
  expiresAt: { type: Date, required: true, expires: 0 }
}, { versionKey: false });

module.exports = mongoose.model('WhatsAppAvailabilityContext', schema);
