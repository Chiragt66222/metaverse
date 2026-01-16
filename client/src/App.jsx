import React, { useEffect, useState } from 'react'
import Scene from './three/Scene'
import Login from './ui/Login'
import Register from './ui/Register'

export default function App(){
  const [token, setToken] = useState(localStorage.getItem('token') || null)
  const [user, setUser] = useState(JSON.parse(localStorage.getItem('user') || 'null'))
  const [view, setView] = useState('login') // 'login' | 'register' | 'lobby' | 'scene'
  const [roomId, setRoomId] = useState('classroom-1')

  useEffect(()=> {
    if (token && user) setView('scene')
  }, [token, user])

  function onLogin({ token, user }) {
    setToken(token); setUser(user)
    localStorage.setItem('token', token)
    localStorage.setItem('user', JSON.stringify(user))
    setView('scene')
  }

  function onLogout() {
    setToken(null); setUser(null)
    localStorage.removeItem('token')
    localStorage.removeItem('user')
    setView('login')
  }

  if (!token) {
    return (
      <div style={{ padding: 20 }}>
        {view === 'login' ? <Login onSuccess={onLogin} onSwitch={()=>setView('register')} /> : <Register onSuccess={onLogin} onSwitch={()=>setView('login')} />}
      </div>
    )
  }

  // scene view
  return (
    <Scene
      roomId={roomId}
      user={user}
      token={token}
      onLogout={onLogout}
    />
  )
}
