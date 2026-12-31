#!/usr/bin/env node
'use strict'
// コマンドラインの窓口。MCPを話せないAIやスクリプト用。
//   mch <設定> tools                     使える道具の一覧
//   mch <設定> <道具> ['{"引数":…}']     1つ実行
//   mch <設定> listen <正規表現>         「名前: 発言」が合うまで待ち、それまでの会話を出して終わる
//   mch <設定> quit                      本体を終える
const { Client } = require('./client')
;(async () => {
  const [name, tool, json] = process.argv.slice(2)
  if (!tool) { console.error('使い方: mch <設定> <tools|quit|道具名> [引数のJSON]'); process.exit(2) }
  const c = new Client(name)
  if (tool === 'quit') { console.log(JSON.stringify(await c.request('POST', '/quit'))); return }
  await c.ensure()
  if (tool === 'tools') {
    for (const t of (await c.tools()).tools) console.log(`${t.name}  ${t.description}\n    ${Object.entries(t.inputSchema.properties).map(([k, v]) => k + (t.inputSchema.required.includes(k) ? '*' : '')).join(', ')}`)
    return
  }
  if (tool === 'listen') {
    const re = new RegExp(json || '.', 'i'); const heard = []
    for (;;) {
      const r = await c.call('wait_chat', { seconds: 50 })
      heard.push(...(r.chat || []))
      if (heard.some(l => re.test(l))) { console.log(heard.slice(-20).join('\n')); return }
      const o = await c.call('observe', { brief: true })
      heard.push(...(o.chat || []))
      const bad = o.online ? (o.events || []).filter(e => /死亡|切断/.test(e)) : /譲って/.test(o.reason) ? [o.reason] : []
      if (bad.length || heard.some(l => re.test(l))) { console.log([...bad, ...heard.slice(-20)].join('\n')); return }
    }
  }
  const r = await c.call(tool, json ? JSON.parse(json) : {})
  if (r.map) { const { map, ...rest } = r; console.log(map); console.log(JSON.stringify(rest, null, 1)) } else console.log(JSON.stringify(r, null, 1))
  process.exit(r.ok === false ? 1 : 0)
})().catch(e => { console.error(e.message); process.exit(1) })
