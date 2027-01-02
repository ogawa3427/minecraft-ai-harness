'use strict'
// HTTP CONNECT プロキシ越しの接続。外へ直接つなげない環境（VMの中のAIなど）のため。
// 設定ファイルの server.proxy か環境変数 MCH_PROXY に http://ホスト:ポート を書く。なければ直接つなぐ。
// URL には合言葉が入ることがあるので、エラーや記録に出さない。
const net = require('net')
const LIMIT = 16384

/** @returns null（直接）か { host, port, auth }。server.proxy を false にすると環境変数も使わない */
function proxyTarget (server, env = process.env) {
  const raw = server.proxy ?? env.MCH_PROXY
  if (!raw) return null
  const where = server.proxy ? '設定ファイルの server.proxy' : '環境変数 MCH_PROXY'
  let u; let auth = null
  try {
    u = new URL(raw)
    if (u.username || u.password) auth = Buffer.from(`${decodeURIComponent(u.username)}:${decodeURIComponent(u.password)}`).toString('base64')
  } catch { throw new Error(`${where} を読めない。http://ホスト:ポート の形で書く`) }
  if (u.protocol !== 'http:' || !u.hostname) throw new Error(`${where} は http://ホスト:ポート の形だけに対応`)
  return { host: u.hostname.replace(/^\[|\]$/g, ''), port: Number(u.port || 80), auth }
}

/** minecraft-protocol の connect に渡す関数。直接つなぐときは undefined。abort() で途中の接続をやめる */
function makeConnect (server, { env, timeout = 20000 } = {}) {
  const proxy = proxyTarget(server, env)
  if (!proxy) return undefined
  const target = `${net.isIPv6(server.host) ? `[${server.host}]` : server.host}:${server.port || 25565}`
  let abort = () => {}; let aborted = false
  const connect = client => {
    if (aborted) return
    const socket = net.connect(proxy.port, proxy.host)
    let buf = Buffer.alloc(0)
    const finish = () => {
      clearTimeout(timer)
      socket.off('data', onData).off('error', onError).off('close', onClose)
      abort = () => {}
    }
    const drop = () => { finish(); socket.on('error', () => {}); socket.destroy() }
    const fail = why => { drop(); client.emit('error', new Error(`プロキシ: ${why}`)) }
    const onError = e => fail(`つながらない（${e.code || e.message}）`)
    const onClose = () => fail('返事の前に切断された')
    const onData = chunk => {
      buf = Buffer.concat([buf, chunk])
      const end = buf.indexOf('\r\n\r\n')
      if (end > LIMIT || (end < 0 && buf.length > LIMIT)) return fail('返事のヘッダーが長すぎる')
      if (end < 0) return
      const status = buf.toString('latin1', 0, end).split('\r\n')[0]
      if (!/^HTTP\/1\.[01] 2\d\d(\s|$)/.test(status)) return fail(`CONNECT を断られた（${status.replace(/[^\x20-\x7e]/g, '').slice(0, 80)}）`)
      finish() // ここから先のエラーや切断は、setSocket の側が受け持つ
      socket.pause()
      const rest = buf.subarray(end + 4)
      if (rest.length) socket.unshift(rest)
      client.setSocket(socket)
      client.emit('connect')
    }
    // 無通信の時間ではなく、全体の時間で切る
    const timer = setTimeout(() => fail(`${timeout / 1000}秒以内に返事がない`), timeout)
    abort = drop
    socket.on('data', onData).on('error', onError).on('close', onClose)
    socket.once('connect', () => socket.write(`CONNECT ${target} HTTP/1.1\r\nHost: ${target}\r\n${proxy.auth ? `Proxy-Authorization: Basic ${proxy.auth}\r\n` : ''}\r\n`))
  }
  connect.abort = () => { aborted = true; abort() }
  return connect
}

module.exports = { makeConnect, proxyTarget }
