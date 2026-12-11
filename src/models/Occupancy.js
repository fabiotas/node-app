const mongoose = require('mongoose');

const occupancySchema = new mongoose.Schema({
  area: { type: mongoose.Schema.Types.ObjectId, ref: 'Area', required: true },
  start: { type: Date, required: true },
  end: { type: Date, required: true },
  firstDay: { type: String, required: true },
  lastDay: { type: String, required: true },
  reason: { type: String, enum: ['rental', 'maintenance', 'personal'], required: true },
  renterName: String,
  renterPhone: { type: String, select: false },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  releasedAt: Date,
  releasedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }
}, { timestamps: true });

occupancySchema.index({ area: 1, releasedAt: 1, start: 1, end: 1 });

module.exports = mongoose.model('Occupancy', occupancySchema);
