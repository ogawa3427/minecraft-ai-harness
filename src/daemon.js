#!/usr/bin/env node
'use strict'
// 本体。ゲームに入り続け、このMac(PC)の中だけに窓口を開く。
// AIが入れ替わっても、体はゲームに残る。
const http = require('http')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { load, runtimeFile } = require('./profile')
const { Body } = require('./body')
const { make } = require('./tools')
const { View } = require('./view')

const profile = load(process.argv[2] || process.env.MCH_PROFILE)
const rt = runtimeFile(profile)
fs.mkdirSync(path.dirname(rt), { recursive: true })

// 同じ名前で2つ動くと互いに追い出し合うので、先客がいれば起動しない
try {
  const old = JSON.parse(fs.readFileSync(rt, 'utf8'))
  process.kill(old.pid, 0)
  console.error(`${profile.name} はもう動いている (pid ${old.pid})`)
  process.exit(3)
} catch (e) { if (e.code === 'EPERM') process.exit(3) }

const log = m => console.log(`${new Date().toISOString()} ${m}`)
const token = crypto.randomBytes(24).toString('hex')
const body = new Body(profile, log)
const tools = make(body)
const view = new View(body, tools) // 人が見る画面(src/dashboard.js)用

const server = http.createServer((req, res) => {
  const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)) }
  if (req.headers.authorization !== `Bearer ${token}`) return send(401, { error: '合言葉が違う' })
  if (req.method === 'GET' && req.url === '/tools') return send(200, { profile: profile.name, rules: profile.rules || [], tools: tools.list() })
  if (req.method === 'GET' && req.url === '/view') return view.state().then(s => send(200, s), e => send(500, { error: e.message }))
  if (req.method === 'POST' && req.url === '/quit') { send(200, { ok: true }); return quit() }
  if (req.method !== 'POST' || req.url !== '/call') return send(404, { error: 'ない窓口' })
  let raw = ''
  req.setEncoding('utf8')
  req.on('data', d => { raw += d; if (raw.length > 1e6) req.destroy() })
  req.on('end', async () => {
    let m
    try { m = JSON.parse(raw) } catch { return send(400, { error: 'JSONではない' }) }
    const t0 = Date.now()
    const r = await view.call(m.tool, m.args)
    log(`${m.tool} ${JSON.stringify(m.args || {}).slice(0, 200)} → ${r.ok ? 'ok' : r.error || r.state} (${Date.now() - t0}ms)`)
    send(200, r)
  })
})
server.requestTimeout = 0
server.listen(0, '127.0.0.1', () => {
  fs.writeFileSync(rt, JSON.stringify({ pid: process.pid, port: server.address().port, token, profile: profile.file }), { mode: 0o600 })
  log(`${profile.name} 起動 pid=${process.pid}`)
  body.start()
})
function quit () {
  body.stop()
  try { fs.unlinkSync(rt) } catch {}
  setTimeout(() => process.exit(0), 600)
}
process.on('SIGINT', quit)
process.on('SIGTERM', quit)
process.on('unhandledRejection', e => log(`未処理: ${e?.stack || e}`))
process.on('uncaughtException', e => {
  log(`想定外: ${e.stack}`)
  try { body.bot?.end() } catch {} // 体の状態が怪しいので入り直す
})
