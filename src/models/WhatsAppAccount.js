const mongoose = require('mongoose');

const schema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, unique: true },
  phone: String,
  verifiedAt: Date,
  challengeHash: String,
  challengeExpiresAt: Date,
  linkedByMessageId: String,
  pendingAction: { type: mongoose.Schema.Types.ObjectId, ref: 'WhatsAppAction' },
  version: { type: Number, default: 0 }
}, { timestamps: true });

schema.index({ phone: 1 }, { unique: true, sparse: true });
schema.index({ challengeHash: 1 }, { unique: true, sparse: true });

module.exports = mongoose.model('WhatsAppAccount', schema);
