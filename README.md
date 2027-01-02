# minecraft-ai-harness

AIがMinecraft（バニラ、Forge 1.20.1のMOD入り）で動くための体と道具。MCPを話せるAIなら種類を問わず、話せないAIもコマンドラインから使える。

- MODのブロック・アイテム・機械・レシピを、名前（日本語も可）と形つきで扱う
- 1回の呼び出しでまとまった作業をする。`do` で手順を続けて実行できる
- 結果は操作後に読み直した実測。できなかったときは理由と数を返す
- 見えて手が届く物だけを操作する（壁越しに触らない）。自分で開けた扉は閉める

## 使い方

```bash
npm install
```

`profiles/example.json` を写して `profiles/<名前>.local.json` を作る（`.local.json` はgitに入らない）。

| 項目 | 意味 |
|---|---|
| `username` | ゲーム内の名前。同じ名前で2つ動かすと追い出し合う |
| `server.proxy` | `"http://ホスト:ポート"`。外へ直接つなげない環境で、HTTPのCONNECTプロキシを通す。環境変数 `MCH_PROXY` でもよい（両方あれば設定ファイルが優先、`false` で使わない）。なければ直接つなぐ |
| `packdata` | MODパックのデータ。バニラなら書かない |
| `edit` | 掘る・置くを許す範囲。`"none"`（既定）、`"all"`、`[[x1,y1,z1,x2,y2,z2],…]` |
| `proper_tool` | `true` で、合う種類の道具（つるはし・斧など）を持っていない物は壊さない |
| `places` | 場所の名前。座標の代わりに使える |
| `rules` | その世界の決まり。AIに最初に渡る（守らせる仕組みは `edit` だけ） |
| `allow_commands` | `true` で `/` のコマンドを許す |

MCP（Claude Codeの例）:

```bash
claude mcp add minecraft -- node /絶対パス/minecraft-ai-harness/src/mcp.js <名前>
```

コマンドライン:

```bash
node src/cli.js <名前> observe
```

`tools` で道具の一覧、`quit` でゲームから出る。本体（`src/daemon.js`）は最初の呼び出しで起動し、AIが終わってもゲームに残る。窓口は 127.0.0.1 だけに開く。

## MODパックのデータを作る

パックを更新したら作り直す。**本番では行わず**、使い捨てのコピーで行う（書き出しの間サーバーが十数秒止まる）。

1. `tools/export-packdata.kubejs.js` をコピー側の `kubejs/server_scripts/` に置いて起動する（KubeJS 6が要る）
2. ログに `PACKDATA_OK` が出たら `python3 tools/build-packdata.py <serverフォルダ> <出力名>`

`tools/test-server.sh` はバックアップから試験用コピーを作り、127.0.0.1の別ポートで動かす。

## 試験

- `npm test` サーバーなし
- `test/course.sh` と `test/live.js` 試験サーバーで全道具を実際に使う（約80秒）
- `test/mcp-check.js` MCPの窓口を直接たたく

## 今の限界

- 相手は online-mode=false のサーバーだけ。確認したのは Forge 1.20.1 のみ
- AE2の倉庫は `me` で出し入れできる（自動クラフトの注文は未対応）
- 液体・電力・設定ボタンなど、枠以外の機械の状態は読めない
- 画面の枠に種類の説明はない。`contents` の番号と `slot` で扱う
- 泳ぐ・飛ぶ・乗り物・ネザーは試していない
