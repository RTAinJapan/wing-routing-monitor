# リリース手順

タグ `vX.Y.Z` を付けると、GitHub Actions (`.github/workflows/release.yml`) が次を自動で行う。

1. テスト (`npm test`) とビルド (Ubuntu)
2. Windows 用パッケージのビルド (Windows ランナー)。バージョンはタグから `package.json` に書き込む
3. GitHub Release を作成 (または既存のリリースに添付) して、以下を添付
   - `wing-routing-monitor-X.Y.Z-portable.exe`: そのまま起動できる 1 ファイル版
   - `wing-routing-monitor-X.Y.Z-win-x64.zip`: 展開して `WING Routing Monitor.exe` を起動する版

リリースノートは前回のタグ以降の PR から自動生成される (`--generate-notes`)。

## バージョンの付け方

- `X.Y.Z` (semver)。機能追加は Y、修正のみは Z を上げる
- `X.Y.Z-rc.1` のように `-` を含むものはプレリリース扱いになる
- **バージョンの正はタグ**。リポジトリ上の `package.json` は `0.0.0-dev` のままにしておき、バージョンを上げるだけのコミットは作らない
- 起動中のアプリのバージョンはウィンドウのタイトルバーに表示される (例: `WING Routing Monitor v0.0.0-dev`。ブラウザで開いたときはタブ名)

## 入口は 3 つ (どれでも結果は同じ)

| 誰が               | 方法                                                                                     |
| ------------------ | ---------------------------------------------------------------------------------------- |
| Claude             | `workflow_dispatch` を `gh api` で呼ぶ (タグもリリースもワークフローが作る) ← 基本はこれ |
| 人 (手元の git)    | `git tag v0.2.0 && git push origin v0.2.0`                                               |
| 人 / Claude (代替) | GitHub 上でリリースを公開する (Web UI、または REST API)。成果物は後から自動で添付される  |

## Claude がリリースするとき

リリースは公開操作なので、**バージョン番号と対象 (通常 `main` の最新) をユーザーに確認してから** 行う。

```sh
REPO=RTAinJapan/wing-routing-monitor

# 1. 直近のリリースと、それ以降の変更を確認してバージョン案を出す
gh api "repos/$REPO/releases?per_page=5" --jq '.[] | "\(.tag_name) \(.published_at)"'
gh api "repos/$REPO/compare/v0.1.0...main" --jq '.commits[] | .commit.message | split("\n")[0]'

# 2. リリースを開始 (version の v は有っても無くてもよい)
gh api -X POST "repos/$REPO/actions/workflows/release.yml/dispatches" \
  -f ref=main -f 'inputs[version]=0.2.0'

# 3. 実行状況 (Windows ビルドを含めて 10 分前後かかる。sleep で待ち続けずに時間をおいて確認する)
gh api "repos/$REPO/actions/workflows/release.yml/runs?event=workflow_dispatch&per_page=1" \
  --jq '.workflow_runs[0] | "\(.id) \(.status) \(.conclusion) \(.html_url)"'
gh api "repos/$REPO/actions/runs/<run id>/jobs" --jq '.jobs[] | "\(.name) \(.status) \(.conclusion)"'

# 4. 完成したリリースと添付ファイルを確認してユーザーに URL を伝える
gh api "repos/$REPO/releases/tags/v0.2.0" --jq '.html_url, (.assets[] | "\(.name) \(.size)")'
```

`workflow_dispatch` が 403 などで呼べない場合 (セッションのトークンに Actions の書き込み権限が無い場合) は、
リリースを直接作れば同じワークフローが成果物を添付する:

```sh
gh api -X POST "repos/$REPO/releases" \
  -f tag_name=v0.2.0 -f target_commitish=main -f name=v0.2.0 -F generate_release_notes=true
# プレリリースなら -F prerelease=true
```

この場合、成果物が付くまで (10 分前後) は添付ファイルの無いリリースが見えている。

### 失敗したとき

- テストやビルドの失敗: 原因を直して main に入れてから、**新しいバージョンで** リリースし直すのが基本
- 一時的な失敗 (ランナーやネットワーク): 失敗したジョブだけ再実行できる
  `gh api -X POST "repos/$REPO/actions/runs/<run id>/rerun-failed-jobs"`
- 同じバージョンで作り直したい場合は、リリースとタグを消してからやり直す。**削除はユーザーの了承を得てから**:
  ```sh
  gh api "repos/$REPO/releases/tags/v0.2.0" --jq .id          # リリース id
  gh api -X DELETE "repos/$REPO/releases/<release id>"
  gh api -X DELETE "repos/$REPO/git/refs/tags/v0.2.0"
  ```
- `workflow_dispatch` は既存のタグを指定すると止まる (上書き防止)

## 前提

- ワークフローは既定ブランチ (`main`) にあること (`workflow_dispatch` は既定ブランチのワークフローしか呼べない)
- リポジトリ設定の変更は不要。Settings → Actions → General → Workflow permissions は既定の
  「Read repository contents and packages permissions」のままでよい。この設定は `permissions` を書いていない
  ワークフローの既定値で、`release.yml` は `permissions: contents: write` を明示しているので、リリース作成に必要な権限はワークフロー側で得られる
  (同じ画面の「Allow GitHub Actions to create and approve pull requests」もリリースには不要)
- コード署名はしていない。初回起動時に Windows SmartScreen の警告が出たら「詳細情報 → 実行」で起動する

## リリースの仕組みを変更したとき

`release.yml` や `electron-builder.yml` を変える PR では、同じワークフローが **公開以外を dry-run** で実行する
(バージョン `0.0.0-pr.<PR番号>`、成果物は Actions の Artifacts に置かれ、リリースは作られない)。PR のチェックが通ることを確認してからマージする。

Actions の Artifacts は exe と zip を別々にしてある (どちらか一方だけ落とせるように)。

- CI (`ci.yml`): `windows-portable-exe` / `windows-zip`
- リリース (`release.yml`): `release-<version>-portable-exe` / `release-<version>-zip`。publish ジョブは `release-<version>-*` をまとめて落として添付する

GitHub の Artifact は 1 つずつ zip に包まれてダウンロードされる (exe 版も zip で落ちてくるので、展開して取り出す)。
