const mongoose = require('mongoose')
const { Schema } = mongoose

const AvatarSchema = new Schema({
  userId: { type: Schema.Types.ObjectId, required: true, unique: true, ref: 'User' },
  color: { type: String, default: '#00aaff' },
  scale: { type: Number, default: 1.0 },
  gltfModel: { type: String, default: null },
  updatedAt: { type: Date, default: Date.now }
})

module.exports = mongoose.model('Avatar', AvatarSchema)
