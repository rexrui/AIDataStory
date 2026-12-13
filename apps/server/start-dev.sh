#!/usr/bin/env bash
# AIDataStory 本地预览。生产基线仍为 Node 24 LTS。
# 用法：在项目根目录执行  bash apps/server/start-dev.sh
set -euo pipefail

cd "$(dirname "$0")"

# 允许调用者指定 Node；保留 Workbuddy 的本地版本选择。
if [ -n "${ADS_NODE_BIN:-}" ]; then
  NODE="$ADS_NODE_BIN"
elif [ -x /usr/local/Cellar/node/25.5.0/bin/node ]; then
  NODE=/usr/local/Cellar/node/25.5.0/bin/node
  export PATH="$(dirname "$NODE"):$PATH"
elif [ -x "$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node" ]; then
  NODE=$HOME/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin/node
  export PATH="$(dirname "$NODE"):$PATH"
else
  NODE=node
fi

echo "使用 Node: $("$NODE" --version)"

# 1. 构建宣传首页（依赖工作区原型）
export ADS_MARKETING_DIR="${ADS_MARKETING_DIR:-.data/marketing}"
ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register "$NODE" ../marketing/build.mjs "$ADS_MARKETING_DIR"

# 2. 编译后端（如需）
"$NODE" node_modules/typescript/bin/tsc -p tsconfig.json

# 3. 启动后端
echo "启动本地预览：http://127.0.0.1:${PORT:-60937}"
exec "$NODE" dist/main.js
