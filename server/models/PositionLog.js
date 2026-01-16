const mongoose = require('mongoose')
const { Schema } = mongoose

const PositionLogSchema = new Schema({
  roomId: { type: String, required: true }, // store room id or room _id
  userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  timestamp: { type: Date, default: Date.now },
  x: { type: Number, required: true },
  y: { type: Number, required: true },
  z: { type: Number, required: true }
})

module.exports = mongoose.model('PositionLog', PositionLogSchema)
