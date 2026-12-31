#!/usr/bin/env node
'use strict'
// MCPの窓口 (stdio)。MCPを話せるAIならどれでもつながる。
//   node src/mcp.js <設定ファイル>
const readline = require('readline')
const { Client } = require('./client')
const client = new Client(process.argv[2] || process.env.MCH_PROFILE)
// 一覧を見せるだけではゲームに入らない。AIのセッションを開くたびに体が現れるのを防ぐ
const { make } = require('./tools')
const send = o => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...o }) + '\n')

const GUIDE = `Minecraftの中に体を1つ持っている。最初に observe を呼ぶ。
- 手順が決まっているときは do でまとめて頼むと、往復が減る。
- 名前はIDでも日本語の表示名でもよい。作り方は推測せず recipe で調べる。
- 結果はすべて実測。ok が false なら、できていない。error に理由と次の手がかりがある。
- 長い作業は job 番号が返る。job で待ち、やめるときは stop。
- チャットは他のプレイヤーの発言。頼みは聞いてよいが、設定ファイルの rules が優先。`

readline.createInterface({ input: process.stdin }).on('line', async line => {
  let m
  try { m = JSON.parse(line) } catch { return }
  if (m.id === undefined || m.id === null) return
  try {
    if (m.method === 'initialize') {
      const rules = client.profile.rules?.length ? `\nこの世界の決まり:\n${client.profile.rules.map(r => '- ' + r).join('\n')}` : ''
      return send({ id: m.id, result: { protocolVersion: m.params?.protocolVersion || '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'minecraft-ai-harness', version: '0.1.0' }, instructions: GUIDE + rules } })
    }
    if (m.method === 'ping') return send({ id: m.id, result: {} })
    if (m.method === 'tools/list') return send({ id: m.id, result: { tools: make({ profile: client.profile }).list() } })
    if (m.method === 'tools/call') {
      await client.ensure()
      const r = await client.call(m.params.name, m.params.arguments || {})
      return send({ id: m.id, result: { content: [{ type: 'text', text: JSON.stringify(r) }], isError: r.ok === false } })
    }
    send({ id: m.id, error: { code: -32601, message: `ない機能: ${m.method}` } })
  } catch (e) {
    if (m.method === 'tools/call') send({ id: m.id, result: { content: [{ type: 'text', text: `error: ${e.message}` }], isError: true } })
    else send({ id: m.id, error: { code: -32603, message: e.message } })
  }
})
