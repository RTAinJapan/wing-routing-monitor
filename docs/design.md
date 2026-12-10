# 設計メモ

wing-routing-monitor の設計判断と、手を入れるときの勘所。プロトコルそのものは [wing-protocol.md](wing-protocol.md)。

## 目的と前提

- 用途: 「意図していない入力の音が誰か (走者モニター・会場 PA・配信) に入っていないか」を目視で確認する
- 縦 = 出力先 (BUS / MAIN / MATRIX)、横 = 入力 (CH / AUX / BUS / MAIN)。セル = センド状況 + 今流れているか
- **WING へは書き込まない** (読み取り専用)。本番卓を触るので、書き込み機能を足すなら別途合意を取ること
- Windows で使う前提だが、開発・検証は Linux / macOS でもできるようにしてある
- リアルタイム性は不要 (ユーザー判断)。設定値は数秒遅れてよい。メーターだけは滑らかに動かす

## 全体構成

```
┌──────────── Electron (src/electron/main.ts) ────────────┐
│  BrowserWindow ── http://127.0.0.1:17880/ を開くだけ     │
│                                                          │
│  ┌──── Node: src/server/server.ts ────┐                  │
│  │ HTTP: dist/web を配信               │◀── WebSocket ──▶ 画面 (src/web, React)
│  │ WS  : 状態を配信 / 設定を受け取る    │                  │
│  │ ConfigStore: config.json            │                  │
│  │ WingClient (src/wing/client.ts) ────┼── OSC UDP 2223 ─▶ WING
│  │                                     │── TCP 2222 ─────▶ (メーター要求)
│  │                                     │◀─ UDP 14136 ──── (メーター)
│  └─────────────────────────────────────┘                  │
└──────────────────────────────────────────────────────────┘
```

- Electron は「Node サーバを起動してその URL をウィンドウで開く」だけ。WING との通信はすべて Node 側
  - 理由: 同じ画面をブラウザでも開ける (LAN 公開で別端末から閲覧、CI / Linux で Playwright 検証)、IPC を書かずに済む
- `npm run serve` / `npm run dev` は Electron なしで同じサーバを動かす
- 単一インスタンス (`requestSingleInstanceLock`)。メーター受信ポートを二重に開かないため

## データの流れ

1. `WingClient` が監視対象 = 行と列に出てくるストリップの集合 (`collectTargets`) を決める
2. OSC ポーリング
   - 低速 (`pollIntervalMs`, 既定 3 秒): `/<kind>/<n> ,s "*"` ノードダンプ + ch/aux の `$name` `$col` + `/?`
   - 高速 (`fastPollIntervalMs`, 既定 1 秒): `$mute` `$fdr`
   - 送信は `enqueue()` で重複を除いてキューに積み、`pump()` が 2ms ごとに 8 パケットずつ送る
   - 任意で `/*S` イベント購読 (既定 OFF。他アプリと奪い合うため)
3. 受信した値は `StripRecord.params` (ストリップ以下の相対パス → 文字列) に入れる。画面へは `send/…` `main/…` だけ送る
   - ch / aux はダンプから入力まわりの設定も取り出して `settings` として送る (`src/shared/channel-settings.ts` の `extractChannelSettings`)。ゲイン / ファンタム / 極性 / モノ・ステレオはソース側なので、低速ポーリングで `/io/in/<grp>/<in>/{g,vph,pol,mode}` も読む (`SourceInfo`)。ソースによって持っていない値があるので、最初にソースのノードの子一覧を読んで (`sourceCapsFromChildren`) 持っていない値は要求しない
   - チャンネル設定ビュー (`src/web/components/ChannelSettingsView.tsx`) は系統ごとに `markOutliers()` で多数派と違う値に印を付ける
4. 変化したストリップだけを 50ms ごとにまとめて `strips` イベント → WebSocket で全画面へ
5. メーターは TCP で要求し、UDP 受信を 33ms ごとにまとめて `meters` イベント → WebSocket
6. 画面側
   - `store.ts`: WebSocket の受信を `useSyncExternalStore` で React に渡す
   - `meters.ts`: メーターは React の state に**載せない**。受信値を保持し、`requestAnimationFrame` で減衰 (30dB/s) を掛けて、`usePainter()` で登録した関数が DOM の style を直接書き換える
   - `shared/routing.ts` の `resolveSend()` でセルの状態を、`estimateFlowDb()` で「今流れ込んでいる音量」を計算する

## センドの解釈 (`src/shared/routing.ts`)

- `sendPrefix()` が (入力種別, 出力先種別) → params のキー接頭辞を決める。経路が無い組み合わせは `null`
- `active` = `on && lvl > -144`
- 流入推定: `POST`/`GRP` はチャンネル出力メーター、`PRE` は入力メーターにセンドレベルを足す。入力がミュート中 (`$mute > 0`) なら pre always on 以外は流れない扱い
- 出力先自身のミュート / フェーダーはセルには掛けず、行全体を暗くして表す

## 設定 (`src/shared/config.ts`)

- `normalizeConfig()` が外部から来た設定 (ファイル・画面・JSON インポート) を必ず通る。欠けた値は既定値、範囲外は丸め、不正な行・列は捨てる
- 既定のレイアウト (行・列) は空。WING に繋いだあと「WING から取り込む」で名前の付いたストリップを並べ、表示名・グループはあとから付ける (卓ごとにチャンネル配置が違うので、決め打ちのプリセットは持たない)
  - 取り込み: `WingClient.scanNames()` が全ストリップの `name` (ch / aux は `$name` も) を個別に読む (`src/wing/scan.ts`)。未応答分は 1 回だけ再要求し 3 秒で打ち切る
  - `$name` / `$col` の有無は接続時に `/ch/1` の子一覧を読んで判定する (FW 2.0 には無い)。無い卓では要求しないので、取り込みはすぐ終わる
  - bus は `main/M/on` `main/M/lvl` も読み、MAIN に送っている名前付きバスを入力の列 (ch / aux の後) に足す。ch → BUS1 → MAIN のような間接経路は「BUS1 の列 × MAIN の行」で見る (セルに 2 段の経路は出さない)
  - 行・列への変換は `src/shared/layout-import.ts`。出力先 = 名前ありの main → bus → mtx、入力 = 名前ありの ch → aux (番号順)。「表示名・グループを引き継ぐ」を付けると同じ種別・番号の既存定義から引き継ぐ
- 保存場所: Electron は `%APPDATA%\wing-routing-monitor\config.json`、`npm run serve` はカレントの `wing-routing-monitor.config.json`、`npm run dev` は `./dev.config.json`
- 既定値を変えても、既存の config.json を持つ環境には反映されない (保存値が優先)

## よくある変更の入口

| やりたいこと                           | 触る場所                                                                                                                              |
| -------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| 新しい出力先種別 (例: 物理出力) を足す | `shared/types.ts` (DestKind, STRIP_COUNT), `shared/routing.ts` (sendPrefix), `wing/native.ts` (METER_TYPE), `shared/config.ts` (検証) |
| WING から読む値を増やす                | `wing/client.ts` (`pollSlow` / `pollFast` / `handleOsc`, 画面に送るなら `KEEP_PARAM`)                                                 |
| セルの見た目                           | `web/components/Matrix.tsx` の `Cell`, `web/styles.css`                                                                               |
| 光らせる条件                           | `shared/routing.ts` の `estimateFlowDb`, 表示設定の `signalThresholdDb`                                                               |
| 実機と挙動が違った                     | まず [wing-protocol.md](wing-protocol.md) の ❓ / 📄 の項目を疑う                                                                     |

## 検証方法

### 型チェック・lint・整形

`npm test` で `oxfmt --check` → `oxlint` → `tsc` ×3 → ユニットテストの順に走る。どれもネイティブ実装なので数秒で終わる。

- TypeScript は 7 (ネイティブ版)。`tsconfig.node.json` は `"module": "nodenext"` で CommonJS を出力する (TypeScript 7 で `moduleResolution: "node"` が廃止されたため。`package.json` に `"type"` が無いので出力は CommonJS のまま)
- 画面の CSS import の型は `src/web/vite-env.d.ts` (`vite/client`) で解決する
- oxlint は correctness カテゴリ + React の hooks ルール (`rules-of-hooks`, `exhaustive-deps`) を error にしている。React Compiler 前提のルール `react/refs` `react/purity` `react/set-state-in-effect` は切ってある (React Compiler は使っておらず、`usePainter` の最新 props を ref で持つ書き方などは意図したもの)
- oxfmt の設定 (`.oxfmtrc.json`) は旧 Prettier 設定から `oxfmt --migrate=prettier` で移したもの。md / yml / css / html も整形対象

### シミュレータ (`sim/wing-sim.ts`)

実機なしで画面まで確認するための簡易 WING。対応範囲: ディスカバリ、`/?`、ノードダンプ、子一覧 (引数なしの読み出し)、`name` `col` `mute` `$mute` `$fdr` `$muteovr`、`/*S` 購読、メーター要求→UDP 送信。

- 卓の状態は **実機 (FW 2.0) で取ったセンド一覧** `test/fixtures/wing-fw2/sends.txt` から作る (`sim/wing-model.ts`)。名前・ミュート・フェーダー・センドが実機と同じ (走者ヘッドセット = BUS9〜16 (PRE)、全マイク・ゲーム → BUS1 `A (LEFT)` / BUS2 `B (RIGHT)` → MAIN1〜3 など)
- 構成も FW 2.0 に合わせてある: ch / aux の send は 1〜16 のみ、bus の send は 1〜8 + MX1〜8、`$name` / `$col` には応答しない。`--source-names` を付けると `$name` / `$col` に応答する (ソース連動名がある FW 相当)
- ダンプの形式・経路キーが実機と同じことは `test/wing-fw2.test.ts` で確かめている
- 数秒ごとに一部の値が変わる: CROWD (ch34) のフェーダー、HS A3 (ch3) のミュート、GAME B2 (ch30) → HS B2 (bus14) のセンドレベル
- 実機データにある誤設定っぽい経路 (例: HS B1 (ch13) → HS B2 (bus14)、HS B2 (ch14) → HS B3 (bus15)) もそのまま入っている

```sh
npm run sim                     # 127.0.0.1 の 2223/udp, 2222/tcp, 2222/udp (FW 2.0 相当)
npm run sim -- --source-names   # $name / $col にも応答する
npm run build
node dist/node/server/cli.js --config /tmp/x.json --port 17881   # x.json の wing.address を 127.0.0.1 に
```

### 画面のスクリーンショット (Linux / クラウド環境)

Playwright でブラウザから `http://127.0.0.1:17881/` を開いて撮る。数秒待つとメーターと値が入る。
Electron 自体の起動確認は `xvfb-run` + Playwright の `_electron.launch({executablePath: "node_modules/electron/dist/electron", args: ["--no-sandbox", "."]})` で動いた。

### 実機を調べるとき (Windows の Git Bash)

Git Bash (MSYS) では `/ch/1/name` のような `/` 始まりの引数が `C:/Program Files/Git/ch/1/name` に変換されてしまう。
調査スクリプトに OSC アドレスを渡すときは `MSYS_NO_PATHCONV=1` を付けて実行する (例: `MSYS_NO_PATHCONV=1 npx tsx probe.ts /ch/1/name`)。
WING へは読み取りだけを送ること (値を付けて送ると書き込みになる)。

### Windows パッケージ

`npx electron-builder --win zip --x64` は Linux でも成功する (portable exe は Wine が要る可能性がある)。CI では Windows ランナーで `npm run dist` している。

アイコンの元は `build/icon.svg` (W の字 = 入力から出力への経路、背景のマス = ルーティング表)。
変えたら `node scripts/make-icon.mjs` で `build/icon.ico` (exe 用、16〜256px)・`build/icon.png`・`src/web/public/icon.png` (ファビコンとウィンドウ用) を作り直してコミットする。描画に Playwright を使う (プロジェクトの依存には入れていない)。

### 実機で最初に確かめること

1. 接続して OSC・メーターが「OK」になる (ならなければファイアウォールとメーター受信ポート)
2. セルのセンド値が卓の表示と一致する (ノードダンプの形式) — 2026-12-05 に FW 2.0 で確認済み
3. ch + bus + main を混ぜたメーター要求で、行見出し (bus/main) のメーターが動く — 2026-12-05 に確認済み (BUS9〜16 は音があるときを未確認)
4. チャンネルをミュートしたとき列見出しの出力メーターが落ちる (output = ポストミュートか)
5. ミュートグループでミュートしたときの `$mute` の値 (1 か 2 か)

確かめた結果は [wing-protocol.md](wing-protocol.md) の印 (✅ / 📄 / ❓) に反映する。
