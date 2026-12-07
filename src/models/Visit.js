const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  area: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  date: { type: String, required: true },
  startTime: { type: String, required: true },
  endTime: { type: String, required: true },
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  name: String,
  phone: String,
  notes: String,
  cancelledAt: Date
}, { timestamps: true, versionKey: false });

schema.index({ area: 1, cancelledAt: 1, start: 1, end: 1 });
schema.index({ owner: 1, date: 1 });

module.exports = mongoose.model('Visit', schema);
