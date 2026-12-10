# BEHRINGER WING リモートプロトコル まとめ

WING と通信するアプリ (このリポジトリ、および [rtainjapan-layouts](https://github.com/RTAinJapan/rtainjapan-layouts) の `src/extension/wing.ts`) を開発するときのための覚え書き。
仕様書は長く (130 ページ超) 探しにくいので、RTA in Japan のツールで使う / 使いそうな部分を抜き出して、**実機で確かめたかどうか** を併記する。

## 出典

- **WING Remote Protocols** (Patrick-Gilles Maillot)。OSC・ネイティブ(バイナリ)・MIDI・wapi をまとめた非公式だが事実上の公式資料
  - V3.0.5-1 (FW 3.0.5 以降): <https://docs.rs/crate/libwing/latest/source/Wing-Remote-Protocols.pdf> (ダウンロードできることを確認済み。本書のページ番号はこの版)
  - V3.0.6-30: <https://cdn.mediavalet.com/aunsw/musictribe/M7u1XZvRGkWxJAVwCKE5BA/7qQ-l43rn0SEnqyb5ZcETg/Original/WING%20Remote%20Protocols_V3.0.6-30.pdf> (プロキシ環境によっては 0 バイトで返る)
  - 作者のページ: <https://sites.google.com/site/patrickmaillot/wing>
  - rtainjapan-layouts の `wing.ts` は V3.1.0-3 を参照して書かれている
- C 言語 API (wapi): <https://github.com/pmaillot/wapi>

仕様書の通信例では **`~` は NUL バイト (`\0`) を表す**。`/*S~` と書いてあればアドレスは `/*S` (+ NUL パディング)。

## 実機確認状況の凡例

| 印  | 意味                                                                                     |
| --- | ---------------------------------------------------------------------------------------- |
| ✅  | 実機 (WING, FW 2.x) で動作確認済み (rtainjapan-layouts `wing.ts`、2026-12-05 の実機調査) |
| 📄  | 仕様書に基づいて実装済みだが実機未確認 (シミュレータ・テストのみ)                        |
| ❓  | 仕様書の記述があいまい / 未確認                                                          |

実機で確認したらこの表の印を更新すること。

### 2026-12-05 の実機調査

- 対象: `/?` = `WING,192.168.10.107,RTAinJapanWing,ngc-full,S220900391BV2,2.0-0-g6617206f:release` (**FW 2.0**)。読み取りのみ (OSC UDP 2223)
- 生データは `test/fixtures/wing-fw2/` にある (ノードダンプ `ch1.dump` `bus9.dump` `main1.dump`、`/ch/1` の子一覧、全ストリップのセンド一覧 `sends.txt`)。ユニットテスト (`test/wing-fw2.test.ts`) とシミュレータの元データ
- 分かったことは以下の各節に ✅ で書き込んだ。要点:
  - FW 2.0 には `$name` / `$col` が無い (要求しても無応答)。名前は `name` で取れる
  - FW 2.0 では ch / aux → MATRIX のセンドが無く、bus → bus は BUS1〜8 宛てのみ
  - 名前を付けていないストリップの `name` は空文字

### 2026-12-05 PR 7 ビルドの実機確認

- 対象: `wing-routing-monitor-0.0.0-pr.7-portable.exe` (Windows)、同じ WING (FW 2.0-0-g6617206f)
- 取り込みは 74ms / 87ms で終わる (`$name` を要求しない判定が効いている) ✅
- `/bus/N/main/M/on` `/bus/N/main/M/lvl` の個別読み出しに応答する ✅。BUS1 `A (LEFT)` / BUS2 `B (RIGHT)` の MAIN 送りが `[1,2,3]`、他のバスは `[]` で実機のセンドと一致。入力は 49 本 (ch 39 + aux 8 + BUS1, BUS2)
- 経路なし (BUS1 → BUS1、BUS1/BUS2 → BUS9〜16) の判定、ch → HS (BUS9〜16) の PRE センド値が実機どおり。卓上の変更 (ch2 → HS A1 を -22.4 に) にも追従した ✅
- ch / aux / bus (BUS9〜16 含む) / main を 1 つのメーター要求にまとめて受信できる ✅。MAIN1〜3 のメーターが動くことを確認。BUS9〜16 は無音のときしか見ていない
- この卓では BUS1 / BUS2 のフェーダーが -∞ (`fdr=-oo`) で、BUS1 → MAIN の POST センドは設定だけで実際には流れていない
- 未確認: 旧プリセットの設定での警告バー、走者が話しているときの BUS9〜16 のメーターと流入表示、ミュートグループでの `$mute=2`

### 2026-12-10 v0.2.0 の実機照合

- 対象: v0.2.0 の画面と、同じ WING (FW 2.0) の画面写真を照合
- センド表 (CH1 の BUS SENDS、BUS1 の MAIN SENDS) はすべて一致 ✅
- チャンネル設定ビューのゲイン・トリム・フィルタ・ゲート・EQ・コンプ・ミュートは一致 ✅。`/io/in/<grp>/<n>/g` と `vph` は FW 2.0 で読める ✅
- 食い違い (修正済み):
  - 極性: 卓が POL を点灯させているのはソース側の `/io/in/<grp>/<n>/pol` で、チャンネルの `in.set.inv` は全部 0 だった。HS と MIC の全ソース (A1〜A6, B1〜B6) が `pol=1`、ほか (A8/B8、GAME の A9〜15/B9〜15、LCL、CRD、AUX) は 0
  - フェーダー: CH34 CROWD は `fdr` -1.2 / `$fdr` -18.8 (`tags=#D2`、DCA2 の `fdr` -17.6)。`$fdr` は DCA を足した値
  - ステレオソース: `/io/in/LCL/3/mode` = `ST` (A9 も `ST`)。卓は「LCL 3/4」「A 9/10」と表示する

---

## 1. 接続全般 (仕様書 p.14)

| ポート | プロトコル | 用途                                                                                         |
| ------ | ---------- | -------------------------------------------------------------------------------------------- |
| 2222   | UDP        | ディスカバリ。`WING?` (5 バイト) を送ると `WING,<ip>,<name>,<model>,<serial>,<fw>` が返る 📄 |
| 2222   | TCP        | ネイティブ(バイナリ)プロトコル。メーター要求もここ ✅                                        |
| 2223   | UDP        | OSC ✅                                                                                       |

- 接続 (TCP ポート) は **最大 16 クライアント**。超えると拒否される。UDP (OSC) は数に含まれない
- 受信側で **10 秒間無通信だと接続がタイムアウト**。10 秒未満の間隔で何か要求し続ける
- **OSC のイベント購読は同時に 1 つだけ**。最後に購読を要求したクライアントだけに届く (後述)

## 2. OSC (UDP 2223) (仕様書 p.17〜28)

### 基本

- OSC 1.0 準拠。**bundle は非対応** (単一メッセージのみ)。最大 UDP パケット 32KB
- 返信は送信元の IP / ポートへ。アドレスの先頭に `/%<port>` を付けると別ポートに返させられる (例: `/%10027/ch/1/mute`)
- 型タグ: `i` int32 / `f` float32 / `s` string / `b` blob (すべて big endian)
- チャンネル番号は **1 始まり** (`/ch/1/...`) ✅
- `/?` で卓情報: `WING,<ip>,<卓の名前>,<model>,<serial>,<firmware>` ✅ (実機: `WING,192.168.10.107,RTAinJapanWing,ngc-full,S220900391BV2,2.0-0-g6617206f:release`)

### 値の読み出し

引数なし (または型タグ `,` だけ) で送ると現在値が返る。**返ってくる形式は型による** ✅:

| 値の型        | 返信の型タグ | 引数                            | 例                                |
| ------------- | ------------ | ------------------------------- | --------------------------------- |
| float         | `,sff`       | 表示文字列, 正規化値 0..1, 実値 | `/ch/1/fdr ,sff "-oo" 0.0 -144.0` |
| int           | `,sfi`       | 表示文字列, 正規化値 0..1, 実値 | `/ch/1/mute ,sfi "1" 1.0 1`       |
| string / enum | `,s`         | 文字列                          | `/fx/1/mdl ,s "NONE"`             |

**比較には最後の数値 (実値) を使う**。dB 値は `-144` が -∞ (表示文字列は `-oo`)。

ノード (子を持つ階層) を引数なしで読むと、子の名前一覧が返る ✅: `/` → `,ssss… $stat cfg $syscfg io ch aux bus main mtx dca mgrp fx cards play rec $ctl`

- 実機 FW 2.0 の `/ch/1`: `in flt clink col name icon led mute fdr pan wid $solo $sololed solosafe mon proc ptap $presolo peq gate gatesc eq dyn dynxo dynsc preins main send postins tags $fdr $mute $muteovr` (**`$name` `$col` が無い**)
- ファームウェアによって有るパラメータが違うので、wing-routing-monitor は接続時に `/ch/1` の子一覧を読んで `$name` の有無を判定している

### ノードダンプ (p.22〜23) — 1 パケットでストリップ全体を読む ✅

ノードアドレスに文字列引数 1 つを付ける:

| 引数 | 返るもの                                                                                               |
| ---- | ------------------------------------------------------------------------------------------------------ |
| `*`  | そのノード以下の **全値** (スナップショットに保存される値のみ。`$` で始まる読み取り専用値は含まれない) |
| `?`  | パラメータの説明 (型・範囲)                                                                            |
| `#`  | 説明 + 値                                                                                              |

`/ch/1 ,s "*"` の応答 (約 2KB) の形式:

```
in.set.srcauto=0,altsrc=0,...,.conn.grp=LCL,in=1,...,..flt.lc=0,...,.clink=1,col=1,name=,mute=0,fdr=-oo,...,
.main.1.on=1,lvl=0.0,pre=0,.2.on=0,lvl=0.0,pre=0,...,..send.1.on=0,lvl=-oo,pon=0,mode=PRE,plink=0,pan=0,.2.on=0,...
```

- `,` 区切り。`a.b.c=v` は現在の階層 + `a/b/c` に値 `v`、以後の「現在の階層」は `…/a/b`
- 先頭の `.` 1 つにつき 1 階層上がる
- 値は `'1:3'` のようにクォートされることがある。`-oo` は -∞
- パーサ: このリポジトリの `src/wing/node-dump.ts` (仕様書の例と実機ダンプでテスト済み)
- **実機 ✅**: 形式は仕様書どおり。ch のダンプは約 2KB。生データは `test/fixtures/wing-fw2/*.dump`
  - ch: `in.set.…,.conn.grp=A,in=1,…,..flt.…,.clink=0,col=3,name='HS A1',…,mute=0,fdr=0.0,…,.main.1.on=0,lvl=0.0,pre=0,…,..send.1.on=1,lvl=0.0,pon=0,ind=0,mode=POST,plink=0,pan=0,wid=100,…,..postins.…,.tags=,`
  - bus: `in.set.inv=0,trim=0.0,bal=0.0,..col=3,name='HS A1',…,busmode=PRE,eq.…,.main.1.…,..send.1.on=0,lvl=-oo,pre=0,…,.MX1.…,..postins.…,.tags=,`
  - 空白を含む名前は `'…'` で囲まれる (`name='HS A1'`)。含まなければそのまま (`name=STREAM`)、名前なしは `name=`

大きすぎるノード (32KB 超) はエラーになる。ストリップ単位 (`/ch/N` など) なら問題ない。

### 値の書き込み

型タグ付きで送ると設定される (例: `/ch/2/fdr ,f -3.0`、`/ch/2/fdr ,s "-2"`)。enum は文字列でも index (int) でもよい。
**WING は UDP 書き込みにエコーを返さない** (確認したいなら読み直す)。ノード一括設定もできる:

```
/ ,s "/ch.1.fdr=-1,mute=0,.2.fdr=0,mute=1"   → /* ,s "OK"
/ch/1 ,s "fdr=4,mute=1"                       → /ch/1* ,s "OK"
```

エラー時は `/* ,s "NODE NOT FOUND" | "VALUE ERROR" | ...`。

> RTA in Japan のツールは現状 **すべて読み取り専用**。書き込みを実装するときは本番卓への誤操作リスクに注意。

### イベント購読 (p.28)

| 送るアドレス | 届くもの                                                        |
| ------------ | --------------------------------------------------------------- |
| `/*s`        | 変更があった値を `,sff` / `,sfi` の 3 引数形式で                |
| `/*S`        | 変更があった値をネイティブの 1 引数形式 (`,f` / `,i` / `,s`) で |
| `/*b`        | 変更をネイティブのバイナリ形式 (blob) で                        |

- **10 秒で切れる**ので 10 秒未満で再送して延長する
- **購読は卓全体で 1 つだけ。最後に要求したクライアントが奪う**。複数のツールが購読を使うと互いに奪い合って、どれかに届かなくなる
  - そのため wing-routing-monitor は既定で購読を使わずポーリングしている
- 先頭に `/%<port>` を付けると別ポートへ送らせられる (例: `/%23456/*S`)

## 3. よく使う OSC パス (p.29〜58)

`N` = ノード, `I` int, `F` float, `S` string。`[RO]` は読み取り専用 (`$` 付き)。

### ストリップの数

| 種別             | パス      | 数                                   |
| ---------------- | --------- | ------------------------------------ |
| チャンネル       | `/ch/N`   | 1..40                                |
| AUX 入力         | `/aux/N`  | 1..8                                 |
| バス             | `/bus/N`  | 1..16                                |
| メイン           | `/main/N` | 1..4                                 |
| マトリクス       | `/mtx/N`  | 1..8                                 |
| DCA              | `/dca/N`  | 1..16 (メーター要求の表では 1..8 ❓) |
| ミュートグループ | `/mgrp/N` | 1..8                                 |

### ストリップ共通 (ch を例に。aux / bus / main / mtx もほぼ同じ)

| パス                      | 型   | 内容                                                                                         |
| ------------------------- | ---- | -------------------------------------------------------------------------------------------- |
| `/ch/N/name`              | S    | 名前 (16 文字)。名前を付けていなければ空文字 ✅                                              |
| `/ch/N/$name`             | S    | [RO] ソース連動名 (ch / aux)。**FW 2.0 には無い** (無応答) ✅                                |
| `/ch/N/col`, `$col`       | I    | 色 1..12 (`$col` はソース連動。**FW 2.0 には無い** ✅)                                       |
| `/ch/N/mute`              | I    | ストリップ自身のミュートスイッチ 0/1                                                         |
| `/ch/N/$mute`             | I    | [RO] 実効ミュート 0..2 (ミュートグループ・DCA 込み) ✅。0/1 は実機で確認、2 の意味は ❓      |
| `/ch/N/$muteovr`          | I    | [RO] 子一覧にある (実機では 0)。意味は ❓                                                    |
| `/ch/N/fdr`               | F    | フェーダー dB (-144..10)                                                                     |
| `/ch/N/$fdr`              | F    | [RO] DCA を反映した実効フェーダー dB ✅ (実機: CROWD `fdr` -1.2 + DCA2 -17.6 = `$fdr` -18.8) |
| `/ch/N/tags`              | S    | タグ。`#D1`..`#D16` は DCA 割り当て用に予約                                                  |
| `/ch/N/in/conn/grp`, `in` | S, I | 入力パッチ (ソースのグループと番号。例 `LCL` / `1`)                                          |

- **実機 ✅**: 名前は `name` で取れる (例 `HS A1`, `MIC A5`, `GAME A1`)。FW 2.0 には `$name` が無いので、表示に使っているのは `name`
- **実機 ✅**: 名前を付けていないストリップ (ch37, bus7, bus8, main4, mtx1〜8) の `name` は空文字。wing-routing-monitor の取り込みは空文字を「名前なし」として除外している
  - DCA だけは `DCA.5` のような既定名を返す (DCA は取り込み対象外)。DCA は `$mute` `$fdr` `$muteovr` に応答しない
- バスには `busmode` (`PRE` / `POST`) がある ✅。PRE のバス (走者ヘッドセット用の BUS9〜16) へは、ch 側の `send/B/mode` も `PRE` だった
- **実機 ✅**: マイク・ゲーム音は ch → BUS1 `A (LEFT)` / BUS2 `B (RIGHT)` → MAIN1〜3 と **バスを経由して** メインに届く (ch → main の直接センドはほぼ使っていない)。
  そのため取り込みでは、bus の `/bus/N/main/M/on` と `/bus/N/main/M/lvl` も個別に読み、on=1 かつ lvl が -oo でない MAIN があるバスを入力の列に足す
  - ノードダンプの経路キー (`main.M.on` 等) が実機にあることは ✅。`/bus/N/main/M/on` のような経路パラメータの個別読み出しにも応答する ✅ (PR 7 ビルドで確認。値は `,sfi` / `,sff`)

### センド (誰がどこへ送っているか)

| 経路                         | パス                                      | フィールド                                                                                  |
| ---------------------------- | ----------------------------------------- | ------------------------------------------------------------------------------------------- |
| ch / aux → バス B            | `/ch/N/send/B/…`                          | `on` I, `lvl` F(dB), `mode` S (`PRE`/`POST`/`GRP`), `pon` I (pre always on), `plink`, `pan` |
| ch / aux → メイン M          | `/ch/N/main/M/…`                          | `on`, `lvl`, `pre` (ダンプでは main ごと。表には `/ch/N/main/pre` の記載もある ❓)          |
| ch / aux → マトリクス x      | `/ch/N/send/MXx/…`                        | `on`, `lvl`, `mode`, `pon`, `plink`, `pan` (**FW 2.0 には無い** ✅)                         |
| バス → バス B                | `/bus/N/send/B/…`                         | `on`, `lvl`, `pre` (自分自身へは不可。**FW 2.0 は BUS1〜8 宛てのみ** ✅)                    |
| バス → メイン M              | `/bus/N/main/M/…`                         | `on`, `lvl`, `pre`                                                                          |
| バス / メイン → マトリクス x | `/bus/N/send/MXx/…`, `/main/N/send/MXx/…` | `on`, `lvl`, `pre`                                                                          |

- 初期状態では ch のセンド 1〜8 が `PRE`、9〜10 が `GRP`、11〜16 が `POST` (仕様書のダンプ例より)
- **実機 FW 2.0 のノード構成 ✅** (子一覧とダンプより)。仕様書の表より経路が少ない:

  | ノード                      | 子                                                                                      |
  | --------------------------- | --------------------------------------------------------------------------------------- |
  | `/ch/N/send`, `/aux/N/send` | `1`〜`16` のみ。**`MX1`〜`MX8` が無い** (ch / aux → MATRIX は無い)                      |
  | `/bus/N/send`               | `1`〜`8`, `MX1`〜`MX8`。**bus → bus は BUS1〜8 宛てのみ** (`/bus/9/send/9/on` は無応答) |
  | `/ch/N/main`, `/bus/N/main` | `1`〜`4`                                                                                |
  | `/main/N/send`              | `MX1`〜`MX8`                                                                            |
  | `/ch/N/send/B`              | `on lvl pon ind mode plink pan wid` (`ind` `wid` は仕様書の表に無い)                    |
  | `/bus/N/send/B`             | `on lvl pre`                                                                            |

  wing-routing-monitor は決め打ちせず、**ノードダンプに `<経路>/on` が無ければ「経路なし」** とみなしている (`src/shared/routing.ts` の `resolveSend`)

- 「実際に送られる」は `on=1` かつ `lvl > -144`。さらにソースがミュート中なら (pre always on 以外は) 流れない
- **実機メモ ✅**: 配信用 Main への `/ch/N/main/M/{on,lvl}` は、運用中アクティブかどうかと無関係に一定だった (卓の運用ではフェーダーとミュートで出し入れしているため)。nodecg の「ゲーム音 on-air」判定は `$mute == 0 && $fdr > 閾値` を使っている

### 物理入出力 (I/O) (p.35〜)

- 入力 (ソース): `/io/in/<grp>/<n>/{name,col,mute,g(gain),vph(phantom),pol,mode(M/ST/M-S),…}`。チャンネル設定ビューで `g` `vph` `pol` `mode` を読んでいる
  - 実機 FW 2.0 の `/io/in/A/1` の子一覧 ✅: `mode g vph mute pol col name icon tags $ha rmt $ract $rdest rcvc $mute`
  - **`g` / `vph` を持つのは `LCL` と AES50 (`A` / `B` / `C`) だけ** ✅ (2026-12-10、各グループの `/io/in/<grp>/1` を引数なしで読んだ子一覧):

    | グループ                                              | 子一覧                                                                   | `g` / `vph` | `pol`    |
    | ----------------------------------------------------- | ------------------------------------------------------------------------ | ----------- | -------- |
    | `LCL` / `A` / `B` / `C`                               | `mode g vph mute pol col name icon tags $ha rmt $ract $rdest rcvc $mute` | あり        | あり     |
    | `AUX` / `SC` / `USB` / `CRD` / `MOD` / `PLAY` / `AES` | `mode mute pol col name icon tags $mute`                                 | 無し        | あり     |
    | `USR`                                                 | `mode mute pol col name icon tags $mute user`                            | 無し        | あり     |
    | `OSC`                                                 | `mode mute col name icon tags $mute osc`                                 | 無し        | **無し** |

  - `/io/in` の子: `LCL AUX A B C SC USB CRD MOD PLAY AES USR OSC $BUS $MAIN $MTX $SEND $MON`
  - **持っていない値を読んでも応答は返らない** (エラーも返らない) ✅。wing-routing-monitor はソースごとに子一覧を 1 回読んで持っている値を覚え、持っていない値はポーリングしない。画面のツールチップは「このソース (CRD 23) にはゲインがありません」
  - `g` ✅: `/io/in/A/1/g` → `,sff "43.0" 0.9484536 43.0`
  - `vph` ✅: `/io/in/A/1/vph` → `,sfi "0" 0 0`、`/io/in/LCL/3/vph` → `,sfi "1" 1 1`
  - `pol` ✅: `/io/in/A/1/pol` → `,sfi "1" 1 1`。**ソースの極性反転で、チャンネルの `in.set.inv` とは別** (卓のソースタイルでは「P」「POL」と表示)。実際の極性は `pol` XOR `inv`
  - `mode` ✅: `M` / `ST`。`/io/in/LCL/3/mode` → `,s "ST"`。`ST` のソースは n と n+1 の 2 本で 1 チャンネルになる (卓は「LCL 3/4」と表示)
    - ペアの右側 (偶数番号) も `mode` = `ST` で、`g` / `vph` / `pol` / `name` は左側と同じ値 ✅ (`/io/in/A/10/g` = 8.0 = A9、`/io/in/LCL/4/vph` = 1 = LCL3、`/io/in/A/10/name` = `GAME A1`)。左側だけ読めば足りる
    - 卓の表示: チャンネル側は「LCL 3/4」、ソース一覧のタイルは「A 9/L」「A 10/R」、ソースの設定画面に MONO / STEREO / MID/SIDE の切り替え
      どのソースかはチャンネルのダンプの `in.conn.grp` / `in.conn.in` (実機 ch1 は `A` / `1`) ✅。`<grp>` は `LCL`, `AUX`, `A`/`B`/`C` (AES50), `SC` (StageConnect), `USB`, `CRD`, `MOD`, `PLAY`, `AES`, `USR`, `OSC`
- 出力パッチ: `/io/out/<grp>/<n>/{grp,in}` — 物理出力 n に何を出すか。`grp` は入力グループに加えて `BUS`, `MAIN`, `MTX`, `SEND`, `MON` を取る
  - 「会場 PA の物理出力にどのバス/メインが出ているか」を確かめたいときはここを読む (未実装)
- チャンネル側の入力まわりの設定 (実機 FW 2.0 の ch1 ダンプで確認 ✅): `in.set.trim` (トリム dB)、`in.set.inv` (位相)、`flt.lc` `flt.lcf` `flt.hc` `flt.hcf` (ロー / ハイカット。周波数は `100.2` `8k01` のような表示文字列)、`gate.on` `gate.thr`、`eq.on` と各バンドのゲイン `eq.lg` `eq.1g`〜`eq.4g` `eq.hg`、`dyn.on` `dyn.thr` `dyn.ratio` `dyn.gain`、`preins.on` `preins.ins` `postins.on` `postins.ins`
- WING は「ソース (物理入力) → チャンネル」を分けて考える設計 (p.11)。名前・色・ミュート・メーターはソース側にもある

### その他

- `/$stat/...` 状態 (AES50 リンク状態、クロック、USB プレイヤー状態など)
- `/mgrp/N/{name,mute}` ミュートグループ (所属は各ストリップ側の設定 ❓)
- `/dca/N/{name,mute,fdr,…}` DCA

## 4. ネイティブ(バイナリ)プロトコル (TCP 2222) (p.82〜87)

### フレーミングとエスケープ

- 複数の論理チャネルを 1 本の TCP で多重化する。`0xdf 0xd<ChID>` で送信チャネルを切り替える
  - ChID 1 (`df d1`): Audio Engine & Control (パラメータの読み書き)
  - ChID 3 (`df d3`): **メーター要求** ✅ (仕様書の表では「channel 4 / ChID 3」、見出しは「Channel 3: Metering」と表記揺れがある。送るバイトは `df d3`)
- データ中に `0xdf` が現れ、その次のバイトが `0xd0`〜`0xde` の場合は、間に `0xde` を挟む (受信側は `df de` → `df` に戻す)。末尾が `0xdf` のときも `0xde` を付ける
  - 実装: `src/wing/native.ts` の `frame()` (仕様書のサンプル送信ルーチンと同じ規則、テストあり)

### メーター (ChID 3) ✅

```
ポート宣言 : df d3 | d3 <port 2B BE>                         (少なくとも 1 回)
要求      : df d3 | d4 <report id 4B> dc <type> <idx…> [<type> <idx…>…] de
延長      : df d3 | d4 <report id 4B>                         (5 秒で失効するので 3 秒ごと等)
受信 (UDP): <report id 4B> <int16 BE × n>                    → 要求した PC の IP の宣言ポートへ ~20Hz
```

仕様書の例 (そのままテストに入れてある):

```
dfd3d33737                 ポート 14135 を宣言
dfd3d400000002dca001de      report id 2 で ch2 を要求
dfd3d400000002              延長
```

- **インデックスは 0 始まり** (バイト値 n = ストリップ n+1) ✅
- 値は **1/256 dB** の符号付き 16bit ✅ (最小 -128 dB)
- 1 つの要求に複数の種別を並べられる (例: `dc a0 00 01 08 a6 04 de` = ch1,2,9 + fx5)。応答は要求順に並ぶ ✅ (ch / aux / bus 1〜16 / main を 1 要求にまとめて受信できることを 2026-12-05 に確認)
- report id はクライアントが決める。**メーター集合ごとに別の id を使う**。rtainjapan-layouts は `2`、wing-routing-monitor は `0x57524d31`
- メーター受信ポートは PC ごとに 1 つ。**同じ PC で 2 つのアプリを動かすなら別ポートにする** (rtainjapan-layouts 14135 / wing-routing-monitor 14136)

| type           | 対象                           | 1 本あたりの値                                                                                   |
| -------------- | ------------------------------ | ------------------------------------------------------------------------------------------------ |
| `0xa0`         | channel 1..40                  | 8 値: input L, input R, output L, output R, gate key, gate gain, dyn key, dyn gain               |
| `0xa1`         | aux 1..8                       | 同上                                                                                             |
| `0xa2`         | bus 1..16                      | 同上                                                                                             |
| `0xa3`         | main 1..4                      | 同上                                                                                             |
| `0xa4`         | matrix 1..8                    | 同上                                                                                             |
| `0xa5`         | dca 1..8 (OSC 側は 1..16 ❓)   | 4 値: pre fader L/R, post fader L/R                                                              |
| `0xa6`         | fx 1..16                       | input L/R, output L/R, state meters ×6 (ゲインリダクション dB = 値 × 6/2048)                     |
| `0xa7`         | source (入力デバイス) 1..16    | グループのレベル (例: ローカル入力なら 8 値)                                                     |
| `0xa8`         | output デバイス 1..11          | 同上                                                                                             |
| `0xa9`         | monitor (index なし)           | solo L/R, mon1 L/R, mon2 L/R                                                                     |
| `0xaa`         | rta (index なし)               | 120 値                                                                                           |
| `0xab`〜`0xaf` | channel/aux/bus/main/matrix V2 | input L/R, output L/R, gate key, gate gain, gate LED, dyn key, dyn gain, dyn state, automix gain |

- gate / dyn gain は 1/256 単位で、1.0 (256) が 20dB のゲインリダクション
- **output がポストフェーダー (ミュート後) かどうかは仕様書に明記がない** 📄 (wing-routing-monitor はそう仮定している)
- input はヘッドアンプ直後 (チャンネル処理前) と思われる ❓

### パラメータの読み書き (ChID 1)

トークン/データ形式のストリーム (Table 2)。ノード名・ノード index・ハッシュで木をたどり、`0xdc` でデータ要求、`0xdd` でノード定義要求。
OSC のアドレスの代わりにハッシュ (`/#f50f69f8` = ch1 mute) も使える。今のところ RTA in Japan のツールでは使っていない。
実装するなら wapi (C) のソースが参考になる。

## 5. 値の変換

- フェーダー dB ↔ 正規化位置 (X32 と同じカーブ。仕様書の値 0dB=0.75, -2dB=0.70, +3dB=0.825, +10dB=1.0 と一致):

  ```
  db < -60 : (db + 90) / 480
  db < -30 : (db + 70) / 160
  db < -10 : (db + 50) / 80
  それ以外  : (db + 30) / 40      (-144 = -∞ は 0)
  ```

- 色番号 1..12 の正確な RGB は仕様書に無い ❓ (wing-routing-monitor は近似色)

## 6. 落とし穴まとめ

1. 仕様書の `~` は NUL。`/*S~` をそのまま文字列として送ると別アドレスになり無視される
2. OSC 購読は 1 クライアントだけ。購読を使うツールを増やすと他が壊れる
3. OSC は 1 始まり、メーター要求のインデックスは 0 始まり
4. OSC の数値応答は 3 引数 (表示文字列, 正規化値, 実値)。購読 `/*S` のイベントは 1 引数
5. ノードダンプ (`*`) には `$` 付きの読み取り専用値 (`$mute`, `$fdr`, `$name`) が入らない。別途読む
6. メーターは 5 秒、接続・購読は 10 秒で切れる。延長を忘れない
7. メーター受信 UDP ポートを複数アプリで共有しない。Windows ファイアウォールで受信許可が要る
8. 大量の UDP を一度に投げると取りこぼす。少しずつ送る (wing-routing-monitor は 2ms ごとに 8 パケット。実機で 124 件の `name` 要求をこのレートで送って取りこぼしなし ✅)
9. ファームウェアで有るパラメータ・経路が違う。FW 2.0 には `$name` `$col`、ch → MATRIX のセンド、bus → BUS9〜16 のセンドが無い。無いアドレスを読んでも **エラーは返らず無応答** なので、応答待ちはタイムアウトで打ち切る (`$name` は接続時に `/ch/1` の子一覧で有無を調べる)
