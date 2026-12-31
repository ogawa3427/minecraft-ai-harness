'use strict'
// 本体への連絡役。動いていなければ起動する。
const fs = require('fs')
const http = require('http')
const path = require('path')
const { spawn } = require('child_process')
const { load, runtimeFile, ROOT } = require('./profile')

class Client {
  constructor (name) { this.profile = load(name); this.rt = runtimeFile(this.profile) }

  info () {
    try { const r = JSON.parse(fs.readFileSync(this.rt, 'utf8')); process.kill(r.pid, 0); return r } catch { return null }
  }

  async ensure () {
    if (this.info()) return
    const out = fs.openSync(path.join(ROOT, 'runtime', `${this.profile.name}.log`), 'a')
    spawn(process.execPath, [path.join(__dirname, 'daemon.js'), this.profile.file], { detached: true, stdio: ['ignore', out, out] }).unref()
    for (let i = 0; i < 100; i++) { if (this.info()) return; await new Promise(resolve => setTimeout(resolve, 100)) }
    throw new Error(`本体が起動しない。runtime/${this.profile.name}.log を見ること`)
  }

  request (method, url, body) {
    const r = this.info()
    if (!r) return Promise.reject(new Error('本体が動いていない'))
    return new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: r.port, method, path: url, headers: { authorization: `Bearer ${r.token}`, 'content-type': 'application/json' } }, res => {
        let s = ''
        res.setEncoding('utf8')
        res.on('data', d => { s += d })
        res.on('end', () => { try { resolve(JSON.parse(s)) } catch (e) { reject(e) } })
      })
      req.on('error', reject)
      req.end(body ? JSON.stringify(body) : undefined)
    })
  }

  tools () { return this.request('GET', '/tools') }
  call (tool, args) { return this.request('POST', '/call', { tool, args }) }
}
module.exports = { Client }
