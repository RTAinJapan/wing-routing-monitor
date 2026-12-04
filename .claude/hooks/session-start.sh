#!/bin/bash
# Claude Code (クラウド) のセッション開始時に依存パッケージを入れる。
# テスト・型チェック・Prettier が動けばよいので Electron 本体はダウンロードしない (CI と同じ)。
set -euo pipefail

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ]; then
	exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-.}"

# package.json / package-lock.json / このスクリプトが前回の成功時から変わったときだけ入れ直す
hashes=node_modules/.session-start.sha256
if ! sha256sum --check --status "$hashes" 2>/dev/null; then
	# 失敗したら次回やり直すよう、先に古いハッシュを消す
	rm -f "$hashes"

	ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install --no-audit --no-fund

	sha256sum .claude/hooks/session-start.sh package.json package-lock.json >"$hashes" 2>/dev/null || rm -f "$hashes"
fi

# 以降のコマンド (npm install のやり直しなど) でも Electron 本体を取りに行かない
if [ -n "${CLAUDE_ENV_FILE:-}" ]; then
	echo 'export ELECTRON_SKIP_BINARY_DOWNLOAD=1' >>"$CLAUDE_ENV_FILE"
fi
