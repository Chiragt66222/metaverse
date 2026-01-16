const mongoose = require('mongoose')
const { Schema } = mongoose

const RoomSchema = new Schema({
  name: { type: String, required: true },
  createdAt: { type: Date, default: Date.now }
})

module.exports = mongoose.model('Room', RoomSchema)
