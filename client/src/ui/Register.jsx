import React, { useState } from 'react'

export default function Register({ onSuccess, onSwitch }) {
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [name, setName] = useState('')
  const [err, setErr] = useState('')

  async function submit(e) {
    e.preventDefault()
    try {
      const res = await fetch((import.meta.env.VITE_SERVER_URL || 'http://localhost:4000') + '/api/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password, name })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'failed')
      onSuccess(data)
    } catch (e) {
      setErr(e.message)
    }
  }

  return (
    <div style={{ width:360 }}>
      <h2>Register</h2>
      <form onSubmit={submit}>
        <div><input value={name} onChange={e=>setName(e.target.value)} placeholder="name" /></div>
        <div><input value={email} onChange={e=>setEmail(e.target.value)} placeholder="email" /></div>
        <div><input type="password" value={password} onChange={e=>setPassword(e.target.value)} placeholder="password" /></div>
        <div><button className="btn" type="submit">Create</button> <button onClick={onSwitch} type="button" className="btn" style={{background:'#aaa'}}>Back</button></div>
      </form>
      {err && <div style={{color:'salmon'}}>{err}</div>}
    </div>
  )
}
