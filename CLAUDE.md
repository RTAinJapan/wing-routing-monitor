# wing-routing-monitor

BEHRINGER WING の「出力先 × 入力」のセンド状況を一覧表示する Windows 用 Electron アプリ (RTA in Japan 用)。
配信レイアウト [rtainjapan-layouts](https://github.com/RTAinJapan/rtainjapan-layouts) (nodecg) とは独立。同じ WING に同時に繋いで使う。

## まず読むもの

- [README.md](README.md): 使い方・画面の見方・構成
- [docs/wing-protocol.md](docs/wing-protocol.md): **WING の通信仕様のまとめ**。どこまで実機で確かめたか (✅/📄/❓) も書いてある。WING 関連の作業はここから
- [docs/design.md](docs/design.md): 設計判断、データの流れ、変更の入口、検証方法
- [docs/release.md](docs/release.md): リリース手順。「リリースして」と言われたらこの手順に従う

## コマンド

```sh
npm install
npm test            # oxfmt --check + oxlint + 型チェック (tsc ×3, TypeScript 7) + ユニットテスト (node:test via tsx)
npm run format      # oxfmt で整形 (タブ / ダブルクォート / JSX はシングルクォート。設定は .oxfmtrc.json)
npm run lint        # oxlint (設定は .oxlintrc.json)
npm run build       # dist/node (tsc, CommonJS) + dist/web (vite)
npm run sim         # 開発用 WING シミュレータ
npm run dev         # 画面 http://localhost:5180/ + サーバ 17880 (設定は ./dev.config.json)
npm start           # ビルドして Electron 起動
npm run dist        # Windows パッケージ (release/)
```

Electron 本体が不要な作業 (テストだけ等) では `ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install` でよい。

## 守ること

- **WING には書き込まない**。読み取り専用であることがこのアプリの前提。書き込みを足すならユーザーに確認する
- **OSC イベント購読 (`/*S`) を既定で使わない**。WING の購読は卓全体で 1 クライアントだけで、他のツールと奪い合う
- メーター受信ポートの既定 14136 は rtainjapan-layouts (14135) と衝突させないための値。変えない
- WING の仕様で新しく分かったこと・実機で確かめたことは docs/wing-protocol.md に追記する (印も更新)
- コメント・ドキュメント・UI 文言は日本語
- プロトコル処理 (`src/wing/*`, `src/shared/routing.ts`) を変えたらユニットテストを足す。仕様書の通信例があればそれをテストデータにする
- 画面の変更はシミュレータ + Playwright のスクリーンショットで確認する (手順は docs/design.md)

## リリース

- `gh api` で `release.yml` の `workflow_dispatch` を呼ぶと、テスト → Windows ビルド → タグとリリース作成 → exe / zip 添付まで自動で行われる。コマンドは docs/release.md
- 公開操作なので、**バージョン番号と対象コミットはユーザーに確認してから** 実行する。リリースやタグの削除もユーザーの了承を得てから
- バージョンの正はタグ。`package.json` の version (`0.0.0-dev`) は上げない

## 関連

- rtainjapan-layouts の WING 連携 (マイク / ゲーム音で nameplate を光らせる): `src/extension/wing.ts`、ドキュメントは同リポジトリの `docs/wing.md`
