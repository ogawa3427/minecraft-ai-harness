#!/usr/bin/env node
'use strict'
// 人が見る画面。見るだけで、体は動かせない。このPCの中(127.0.0.1)だけに開く。
//   node src/dashboard.js [ポート(既定8765)]
// 本体とは別に動くので、本体を入れ直しても開いたままでよい。
const http = require('http')
const fs = require('fs')
const path = require('path')
const { ROOT } = require('./profile')
const port = Number(process.argv[2] || 8765)
const dir = path.join(ROOT, 'runtime')

function running () {
  const out = {}
  for (const f of fs.existsSync(dir) ? fs.readdirSync(dir) : []) {
    if (!f.endsWith('.json')) continue
    try {
      const r = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))
      if (!r.pid || !r.token) continue
      process.kill(r.pid, 0)
      out[f.slice(0, -5)] = r
    } catch {}
  }
  return out
}
function ask (r) {
  return new Promise((resolve, reject) => {
    const q = http.get({ host: '127.0.0.1', port: r.port, path: '/view', headers: { authorization: `Bearer ${r.token}` }, timeout: 4000 }, res => {
      let s = ''
      res.setEncoding('utf8')
      res.on('data', d => { s += d })
      res.on('end', () => res.statusCode === 200 ? resolve(s) : reject(new Error(res.statusCode === 404 ? 'この本体は画面に対応する前に起動した。入れ直すと映る' : `本体が ${res.statusCode} を返した`)))
    })
    q.on('timeout', () => q.destroy(new Error('本体の返事がない')))
    q.on('error', reject)
  })
}
http.createServer(async (req, res) => {
  const send = (code, type, body) => { res.writeHead(code, { 'content-type': type + '; charset=utf-8', 'cache-control': 'no-store', 'x-frame-options': 'DENY' }); res.end(body) }
  // 他のサイトが名前を付け替えて中身を読むのを防ぐ
  if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(req.headers.host || '') || req.method !== 'GET') return send(403, 'text/plain', '不可')
  const url = new URL(req.url, 'http://127.0.0.1')
  if (url.pathname === '/') return send(200, 'text/html', fs.readFileSync(path.join(__dirname, 'dashboard.html')))
  if (url.pathname !== '/api') return send(404, 'text/plain', 'ない')
  const all = running(); const names = Object.keys(all).sort()
  const name = all[url.searchParams.get('p')] ? url.searchParams.get('p') : names[0]
  if (!name) return send(200, 'application/json', JSON.stringify({ names }))
  try { send(200, 'application/json', `{"names":${JSON.stringify(names)},"name":${JSON.stringify(name)},"state":${await ask(all[name])}}`) } catch (e) { send(200, 'application/json', JSON.stringify({ names, name, error: e.message })) }
}).listen(port, '127.0.0.1', () => console.log(`http://127.0.0.1:${port}`))
