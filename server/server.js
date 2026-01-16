require('dotenv').config()
const express = require('express')
const http = require('http')
const cors = require('cors')
const bcrypt = require('bcrypt')
const jwt = require('jsonwebtoken')
const mongoose = require('mongoose')
const { Server } = require('socket.io')

const User = require('./models/User')
const Avatar = require('./models/Avatar')
const Room = require('./models/Room')
const PositionLog = require('./models/PositionLog')

const app = express()
app.use(cors())
app.use(express.json())

const PORT = process.env.PORT || 4000
const JWT_SECRET = process.env.JWT_SECRET || 'devsecret'
const MONGO_URL = process.env.MONGO_URL || 'mongodb://localhost:27017/metaverse_db'

// connect to mongo
mongoose.connect(MONGO_URL, { useNewUrlParser: true, useUnifiedTopology: true })
  .then(()=> console.log('MongoDB connected'))
  .catch(err => { console.error('MongoDB connect error', err); process.exit(1) })

// helper: JWT
function signToken(payload) {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' })
}
function verifyToken(token) {
  try {
    return jwt.verify(token, JWT_SECRET)
  } catch (e) {
    return null
  }
}

// --- REST endpoints ---

app.post('/api/register', async (req, res) => {
  try {
    const { email, password, name } = req.body
    if (!email || !password || !name) return res.status(400).json({ error: 'missing fields' })
    const existing = await User.findOne({ email })
    if (existing) return res.status(409).json({ error: 'email exists' })
    const hashed = await bcrypt.hash(password, 10)
    const user = await User.create({ email, password: hashed, name })
    // create default avatar
    await Avatar.create({ userId: user._id })
    const token = signToken({ id: user._id, email: user.email })
    res.json({ token, user: { id: user._id, email: user.email, name: user.name } })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'server error' })
  }
})

app.post('/api/login', async (req, res) => {
  try {
    const { email, password } = req.body
    const user = await User.findOne({ email })
    if (!user) return res.status(401).json({ error: 'invalid credentials' })
    const ok = await bcrypt.compare(password, user.password)
    if (!ok) return res.status(401).json({ error: 'invalid credentials' })
    const avatar = await Avatar.findOne({ userId: user._id })
    const token = signToken({ id: user._id, email: user.email })
    res.json({ token, user: { id: user._id, email: user.email, name: user.name, avatar } })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'server error' })
  }
})

// auth middleware
async function authMiddleware(req, res, next) {
  const header = req.headers.authorization
  if (!header) return res.status(401).json({ error: 'no token' })
  const token = header.split(' ')[1]
  const payload = verifyToken(token)
  if (!payload) return res.status(401).json({ error: 'invalid token' })
  req.user = payload
  next()
}

app.get('/api/me', authMiddleware, async (req, res) => {
  const user = await User.findById(req.user.id).lean()
  const avatar = await Avatar.findOne({ userId: req.user.id }).lean()
  res.json({ user: { ...user, avatar } })
})

app.put('/api/avatar', authMiddleware, async (req, res) => {
  try {
    const { color, scale, gltfModel } = req.body
    const update = { updatedAt: new Date() }
    if (color !== undefined) update.color = color
    if (scale !== undefined) update.scale = scale
    if (gltfModel !== undefined) update.gltfModel = gltfModel
    const av = await Avatar.findOneAndUpdate({ userId: req.user.id }, update, { upsert: true, new: true })
    res.json({ avatar: av })
  } catch (err) {
    console.error(err)
    res.status(500).json({ error: 'server error' })
  }
})

app.post('/api/rooms', authMiddleware, async (req, res) => {
  const { name } = req.body
  const room = await Room.create({ name })
  res.json({ room })
})

app.get('/api/rooms/:roomId/logs', authMiddleware, async (req, res) => {
  const { roomId } = req.params
  const logs = await PositionLog.find({ roomId }).sort({ timestamp: 1 }).lean()
  res.json({ logs })
})

app.get('/health', (req, res) => res.json({ ok: true }))

// --- Socket.IO with token handshake ---
const server = http.createServer(app)
const io = new Server(server, { cors: { origin: '*' } })

// Add middleware to verify token at handshake and attach userId
io.use((socket, next) => {
  const token = socket.handshake.auth?.token || (socket.handshake.headers && socket.handshake.headers.authorization && socket.handshake.headers.authorization.split(' ')[1])
  if (!token) return next() // allow anonymous sockets if you want; otherwise reject
  const payload = verifyToken(token)
  if (!payload) return next()
  socket.user = payload // attach user payload to socket
  next()
})

const rooms = {} // in-memory active avatars store

io.on('connection', (socket) => {
  console.log('socket connected', socket.id, 'user', socket.user ? socket.user.id : 'anon')

  socket.on('join_room', ({ roomId, user }) => {
    socket.join(roomId)
    if (!rooms[roomId]) rooms[roomId] = { avatars: {} }
    rooms[roomId].avatars[socket.id] = { id: socket.id, x:0, y:0, z:0, user }
    const others = Object.values(rooms[roomId].avatars).filter(a => a.id !== socket.id)
    socket.emit('initial_avatars', others)
    socket.to(roomId).emit('peer_joined', { id: socket.id, avatar: rooms[roomId].avatars[socket.id] })
  })

  socket.on('avatar_move', async ({ roomId, pos, tokenUserId }) => {
    if (rooms[roomId] && rooms[roomId].avatars[socket.id]) {
      rooms[roomId].avatars[socket.id] = { ...rooms[roomId].avatars[socket.id], ...pos }
    }
    socket.to(roomId).emit('movement_update', { id: socket.id, pos })

    // persist position if user id known
    try {
      const uid = tokenUserId || (socket.user && socket.user.id) || null
      if (uid) {
        await PositionLog.create({ roomId, userId: uid, x: pos.x, y: pos.y, z: pos.z })
      }
    } catch (e) {
      console.error('save pos error', e)
    }
  })

  socket.on('chat', ({ roomId, from, text }) => {
    io.to(roomId).emit('chat', { from, text })
  })

  socket.on('webrtc:offer', ({ toSocketId, offer, fromSocketId, meta }) => {
    io.to(toSocketId).emit('webrtc:offer', { offer, fromSocketId, meta })
  })
  socket.on('webrtc:answer', ({ toSocketId, answer, fromSocketId }) => {
    io.to(toSocketId).emit('webrtc:answer', { answer, fromSocketId })
  })
  socket.on('webrtc:ice-candidate', ({ toSocketId, candidate, fromSocketId }) => {
    io.to(toSocketId).emit('webrtc:ice-candidate', { candidate, fromSocketId })
  })

  socket.on('leave_room', ({ roomId }) => {
    socket.leave(roomId)
    if (rooms[roomId]) {
      delete rooms[roomId].avatars[socket.id]
      socket.to(roomId).emit('peer_left', { id: socket.id })
      if (Object.keys(rooms[roomId].avatars).length === 0) delete rooms[roomId]
    }
  })

  socket.on('disconnect', () => {
    for (const roomId of Object.keys(rooms)) {
      if (rooms[roomId].avatars[socket.id]) {
        delete rooms[roomId].avatars[socket.id]
        io.to(roomId).emit('peer_left', { id: socket.id })
      }
      if (Object.keys(rooms[roomId].avatars).length === 0) delete rooms[roomId]
    }
  })
})

server.listen(PORT, () => console.log(`Server listening on ${PORT}`))
