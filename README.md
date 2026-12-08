# WING Routing Monitor

BEHRINGER WING の **出力先 (縦) × 入力チャンネル (横)** のセンド状況を 1 画面で見渡すための Windows 用デスクトップアプリ。
「意図していないチャンネルの音が誰かのモニターに入っている」を目視で素早く見つけるためのもの。

- 配信レイアウト ([rtainjapan-layouts](https://github.com/RTAinJapan/rtainjapan-layouts), nodecg) とは独立して動く。同時に使ってもよい
- **WING へは読み取りのみ**。設定を書き換える通信は一切しない

## 画面の見方

| 表示                      | 意味                                                                                                                                                           |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 紺色のセル                | その入力が出力先へ送られる設定 (センド ON かつレベルが -∞ でない)                                                                                              |
| 緑に光るセル              | 今まさに音が流れ込んでいる (推定流入レベルが閾値以上)。左端の緑バーが流入レベル                                                                                |
| 赤い斜線のセル + `MUTE`   | 送る設定はあるが、入力側がミュート中 (ミュートグループ / DCA 由来も含む)                                                                                       |
| 赤い斜線のセル + `FDR -∞` | POST / GRP のセンドの設定はあるが、入力側のフェーダー (DCA 込み) が -∞ (例: フェーダーを下げたバス → MAIN)。PRE のセンドはフェーダーに関係なく流れるので対象外 |
| 空のセル                  | 送られない (センド OFF、またはレベル -∞ のときは `-∞` と薄く表示)                                                                                              |
| 灰色の斜線                | その組み合わせの経路が存在しない (例: MAIN → BUS)                                                                                                              |
| `PRE` / `POST` / `GRP`    | センドのタップ位置。`*` は pre always on (ミュートしても送られる)                                                                                              |
| セル下端の細いバー        | センドレベル (フェーダーカーブ)                                                                                                                                |
| 列見出し                  | 名前・WING 上の名前・入力 (薄) / 出力 (濃) メーター・フェーダー位置・ミュート                                                                                  |
| 行見出し                  | 名前・WING 上の名前・フェーダー値・出力メーター。ミュート中の出力先は行ごと赤く暗くなる                                                                        |

セルにマウスを乗せると、センドの詳細 (ON/OFF・レベル・タップ・ミュート状況) が出る。

「流れ込んでいる」の推定は `入力側メーター + センドレベル` で計算している (POST/GRP はチャンネル出力メーター、PRE はチャンネル入力メーター)。
厳密なバス入力レベルではなく「光らせるための目安」。閾値は設定 → 表示 で変更できる。

## 使い方 (Windows)

1. [Releases](https://github.com/RTAinJapan/wing-routing-monitor/releases) から `wing-routing-monitor-X.Y.Z-portable.exe` (1 ファイル版) か `wing-routing-monitor-X.Y.Z-win-x64.zip` を入手する。手元でビルドする場合は `npm run dist` で `release/` に出力される
2. zip を展開して `WING Routing Monitor.exe` を起動 (または portable 版 exe を起動)
3. 初回は設定画面が開くので、WING の IP アドレスを入れる (「LAN から探す」で検索も可)
4. 保存して WING に繋がる (OSC: OK) と、メイン画面に「WING から取り込む」ボタンが出る。押すと WING で名前を付けた MAIN / BUS / MATRIX が出力先 (縦) に、CH / AUX と MAIN に送っている BUS が入力 (横) に並ぶ (マイク → BUS1 → MAIN のような間接経路は「BUS1 の列 × MAIN の行」で見る)
5. 必要なら「出力先 (縦)」「入力 (横)」タブで表示名・グループを付けたり、並べ替え・削除・追加をして保存。表示名が空なら WING 上の名前がそのまま出る

WING 側の名前を変えたあとは、各タブの「WING から取り込む」で並びを取り直せる (「表示名・グループを引き継ぐ」で付けた名前を残せる)。
以前のバージョンの既定レイアウト (A卓 / B卓のプリセット) が残っている場合も、同じボタンで WING の内容に置き換えられる。

設定 → 接続 の「最小化したらタスクバーに出さず、タスクトレイ (通知領域) に入れる」を ON にすると、最小化したウィンドウがタスクトレイに入る。
トレイのアイコンをクリックで元に戻り、右クリックのメニューから「ブラウザで開く」「終了」もできる。トレイに入れている間も WING との通信と画面サーバは動き続けるので、ブラウザや同じ LAN の別端末から見られる。

設定は `%APPDATA%\wing-routing-monitor\config.json` に保存される (メニュー「設定ファイル → 保存場所を開く」)。
JSON タブからレイアウトの書き出し / 読み込みもできるので、イベントごとのレイアウトをファイルで共有できる。

### ネットワーク / ファイアウォール

| 方向      | ポート                    | 用途                                         |
| --------- | ------------------------- | -------------------------------------------- |
| PC → WING | UDP 2223                  | OSC (センド設定・名前・ミュート等の読み出し) |
| PC → WING | TCP 2222                  | メーター要求                                 |
| WING → PC | UDP 14136 (設定で変更可)  | メーター受信                                 |
| PC → LAN  | UDP 2222 ブロードキャスト | WING 検索                                    |

初回起動時に Windows ファイアウォールの許可ダイアログが出たら「プライベート ネットワーク」を許可する。
メーターが「応答なし」のままなら、受信ポートがブロックされている可能性が高い。

### nodecg と同時に使うとき

- 同じ PC で動かす場合、**メーター受信ポートを nodecg (既定 14135) と別の番号にする** (既定 14136 なのでそのままで OK)
- 設定の「OSC イベント購読」は **OFF のまま** にする。WING の OSC 購読は「最後に購読したアプリ 1 つ」にしか届かないため、他に購読を使うツールと奪い合いになる。OFF でもポーリング (既定: センド設定・名前 3 秒、ミュート/フェーダー 1 秒) で更新される

### 別の端末から見る

設定 → 接続 →「同じ LAN の別端末のブラウザからも見られるようにする」を ON にして再起動すると、
`http://<この PC の IP>:17880/` を同じ LAN のブラウザ (タブレット等) で開いても同じ画面が見られる。

## 開発

詳しい資料:

- [docs/wing-protocol.md](docs/wing-protocol.md): WING の通信仕様のまとめ (OSC / ノードダンプ / メーター / 落とし穴、実機確認状況つき)
- [docs/design.md](docs/design.md): 設計判断・データの流れ・変更の入口・検証方法
- [docs/release.md](docs/release.md): リリース手順 (タグを付けると Windows 版をビルドしてリリースに添付する)

Node.js 22 以降。Linux / macOS でも開発・動作確認はできる (WING シミュレータ付き)。

```sh
npm install

# WING 実機が無いとき: シミュレータを起動 (127.0.0.1 の 2223/udp, 2222/tcp)
npm run sim

# 開発サーバ (画面: http://localhost:5180/ 、WING クライアント + WebSocket: 17880)
#   設定は ./dev.config.json に保存される。接続先に 127.0.0.1 を入れるとシミュレータに繋がる
npm run dev

npm test          # フォーマット確認 + lint + 型チェック + ユニットテスト
npm run format    # oxfmt で整形
npm run lint      # oxlint
npm start         # ビルドして Electron で起動
npm run dist      # Windows 用パッケージ (release/ に portable exe と zip)
npm run serve     # Electron を使わず Node だけで起動 (ブラウザで http://127.0.0.1:17880/)
```

シミュレータは実機 (FW 2.0) で取ったセンド一覧 (`test/fixtures/wing-fw2/sends.txt`) から卓の状態を作る。
名前・センド・経路の有無 (ch → MATRIX が無い、bus → BUS1〜8 だけ等) が実機と同じで、`$name` / `$col` には応答しない。
`npm run sim -- --source-names` で `$name` / `$col` にも応答する。数秒ごとに一部の値が変化する。

### 構成

```
src/
  shared/    画面とサーバで共有する型・設定の検証・センド解決ロジック (routing.ts)
  wing/      WING との通信 (読み取り専用)
    osc.ts        OSC エンコード / デコード
    node-dump.ts  `/ch/1 ,s *` のノードダンプ文字列のパーサ
    native.ts     ネイティブプロトコルのメーター要求 / メーターパケット
    client.ts     ポーリング・メーター購読・再接続をまとめたクライアント
    discovery.ts  "WING?" による LAN 検索
  server/    HTTP (画面配信) + WebSocket (状態配信) + 設定ファイル
  electron/  Electron のエントリ。server を起動してウィンドウで開くだけ
  web/       画面 (React)。メーターは React を通さず requestAnimationFrame で直接描画
sim/         開発用 WING シミュレータ
build/       アプリのアイコン (icon.svg が元。scripts/make-icon.mjs で ico / png を作る)
test/        ユニットテスト (仕様書の通信例をそのままテストデータにしている)
```

### WING から読んでいる値

すべて WING Remote Protocols (Patrick-Gilles Maillot, V3.0.5) の記載に基づく。

| 値                      | 取得方法                                                                                 |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| センド (ch/aux → bus)   | `/ch/N ,s *` のノードダンプ内 `send.B.{on,lvl,mode,pon}`                                 |
| センド (→ main)         | 同 `main.M.{on,lvl,pre}`                                                                 |
| センド (→ matrix)       | 同 `send.MXx.{on,lvl,mode,pon}` (bus/main は `{on,lvl,pre}`)                             |
| 名前 / 色               | ノードダンプの `name` / `col`。ch・aux は卓が対応していればソース連動名 `$name` / `$col` |
| ミュート / フェーダー   | ノードダンプの `mute` / `fdr` + 実効値 `$mute` / `$fdr` (ミュートグループ・DCA 込み)     |
| メーター                | TCP 2222 channel 3 で ch/aux/bus/main/mtx を要求、UDP で受信 (input L/R, output L/R)     |
| 取り込み (ボタン押下時) | 全ストリップの `name` を個別に読む。ch・aux は (対応していれば) `$name` も               |
| 経路の有無              | ノードダンプにある `send.*` / `main.*` だけを経路とみなす (FW で構成が違うため)          |

### 実機で未確認の点

nodecg 側 ([rtainjapan-layouts の `src/extension/wing.ts`](https://github.com/RTAinJapan/rtainjapan-layouts/blob/master/src/extension/wing.ts)) で「メーター要求の手順」と「`$mute` / `$fdr` の読み出し」を、
2026-12-05 の実機調査 (FW 2.0) でノードダンプの形式・経路の構成・名前なしストリップの `name` が空文字になること・複数種別をまとめたメーター要求を確認した (詳細は [docs/wing-protocol.md](docs/wing-protocol.md))。
以下は仕様書ベースで、実機ではまだ確認していない。

- メーターの "output" がポストフェーダー (ミュート後) の値であること
- `$mute` の値 2 の意味 (現状は 0 以外をミュートとして扱っている)
- 音があるときに BUS9〜16 のメーターと流入表示 (緑枠) が動くこと (無音時の受信までは確認済み)

挙動が違った場合は、`src/wing/client.ts` (取得) と `src/shared/routing.ts` (解釈) を直し、[docs/wing-protocol.md](docs/wing-protocol.md) の確認状況を更新する。実機で最初に確かめる手順は [docs/design.md](docs/design.md#実機で最初に確かめること)。
