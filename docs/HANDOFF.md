# duel 开发交接与进度

更新时间：2026-12-06

本文档用于把当前 `duel` 的开发状态交给下一位 agent。项目目录是
`open-source/duel`。

## 一句话定位

`duel` 保留了可复现的终端 agent 竞技场，同时新增 coding-agent 比较工作流：
给两个 agent 同一个 Git commit、同一个任务和同一组检查，在本地独立 worktree
中运行，然后比较检查结果和代码 patch。

## 当前完成情况

### Coding-agent comparison

- `duel compare` 要求正好两个 agent 命令。
- 两个 agent 从同一个 Git commit 创建临时 worktree，并行运行。
- setup 在两个 worktree 中分别执行；两个 setup 都完成后才启动 agent。
- 两个 agent 都结束后才执行 checks。
- 至少需要一个 `--check`；setup 和 check 可以重复传入。
- 支持 `--task`、`--task-file` 和 `--config`。
- agent 命令支持 `{task}`、`{task_file}`、`{repo}` 占位符。
- wrapper 命令可读取 `DUEL_TASK_FILE`、`DUEL_REPO`、`DUEL_AGENT_NAME` 和
  `DUEL_BASE_COMMIT`。
- 支持 agent、setup、check 超时，且超时值限制在 Node.js timer 的安全范围内。
- 命令结束或超时时清理 POSIX process group 和 Windows process tree。
- 日志默认不写入报告；`--include-logs` 可捕获每个进程 stdout/stderr 各 16 KiB，
  `--no-logs` 可覆盖 manifest 设置。
- `--dry-run` 会验证任务、Git base、agent、setup、check 和输出路径，但不会创建
  worktree、执行命令或写报告。
- 报告记录检查完成后的最终 worktree，因此 formatter 或 generator 的修改也会被记录。
- 默认生成 `duel-compare.html` 和 `duel-compare.json`。
- 报告通过临时 sibling 文件替换；POSIX 默认权限为 `0600`；目标是 symlink 时替换
  symlink 本身，不写入其指向的文件。

### Task scaffolding

`duel init` 会从当前目录向上找到 Git 根目录，并创建：

```text
.duel/tasks/fix.md
.duel/tasks/compare.json
```

已有文件不会被覆盖。模板位于 `examples/compare/`。

### 原有竞技场功能

以下功能继续保留并已有测试覆盖：

- `clash/1`、`clash/2`、`rope/1`
- `run`、`eval`、`season`、`ladder`、`tournament`
- `stream`、`watch`、`film`、`gif`
- `--pickban`
- replay 保存、校验、adopt 和 ghost agent
- 内置 bot 以及示例 bot

## 关键文件

| 文件 | 用途 |
| --- | --- |
| `src/compare.js` | compare 配置、worktree、命令执行、报告和 patch 收集 |
| `src/init.js` | `duel init` 和 starter 文件创建 |
| `src/process-tree.js` | POSIX/Windows 子进程树清理 |
| `src/cli.js` | CLI 解析和各子命令入口 |
| `src/agent.js` | 竞技场 agent、draft agent、输出限制和进程清理 |
| `src/replay.js` | replay 保存、加载和完整性校验 |
| `schemas/compare-config.schema.json` | compare manifest schema |
| `schemas/compare-report.schema.json` | JSON 报告 schema，当前为 `duel.compare/1` |
| `test/compare.test.js` | compare、init、报告、超时、清理和 CLI 回归测试 |
| `test/draft.test.js` | draft 和竞技场 agent 进程清理测试 |
| `scripts/smoke-package.mjs` | 真实 npm tarball 安装和端到端 smoke test |
| `docs/BRAINSTORM.md` | 产品方向、范围边界和后续成熟度建议 |

## 已验证命令

```sh
npm test
npm run smoke:package
git diff --check
```

结果：

- `npm test`：87 个测试全部通过。
- `npm run smoke:package`：通过真实 npm tarball 安装、`duel init` 和 compare。
- `git diff --check`：通过。

## 当前 Git 状态

本次开发仍是工作区改动，尚未创建新的 commit。交接前应先查看：

```sh
git status --short
git diff --stat
git diff --check
```

当前主要存在以下修改或新增内容：

- `.github/`、README、CHANGELOG、CONTRIBUTING、SECURITY、package metadata
- `src/compare.js`、`src/init.js`、`src/process-tree.js`
- compare examples、schemas、package smoke script
- `test/compare.test.js` 以及 agent/draft 相关回归测试

不要在不了解这些未提交改动的情况下执行 `reset`、`clean` 或 `checkout`。

## 设计边界

- worktree 只隔离 Git 文件，不是安全沙箱。
- agent、setup 和 check 都以当前用户身份运行，可能访问网络、凭据和其他文件。
- `duel` 不做 LLM judge，不声称比较总体模型质量。
- 当前报告只记录进程状态、用户配置的 checks、改动文件和 patch。
- 当前不记录 token、费用或可靠的速度排名。
- 报告可能包含任务文本、命令、源码和可选日志，分享前必须人工检查。
- agent 命令字符串默认不写入报告；报告只保存 agent 名称。
- compare 报告 schema 当前是 `duel.compare/1`，改变现有字段前要同步更新 schema、
  测试和 changelog。

## 推荐的下一步

### 优先级一：提交前审查

1. 运行完整测试和 package smoke test。
2. 检查 Node.js 22、24、26 以及 Linux/macOS/Windows CI 结果。
3. 检查 npm tarball 内容，确认不包含测试、报告、凭据或本地产物。
4. 审阅 README、CHANGELOG、`package.json` 版本和 Node.js 支持范围是否一致。
5. 将当前完整工作区改动拆分或提交为清晰的 commit。

### 优先级二：真实工作流验证

用两个真实的 coding-agent CLI 在一个小型仓库上完成一次比较，重点观察：

- agent 是否确实修改了自己的 worktree；
- setup、agent、check 的阶段顺序是否符合预期；
- agent 生成 commit 时 patch 是否仍能被完整收集；
- formatter、生成文件和失败 check 是否正确出现在报告中；
- 命令中包含引号、等号、空格和换行时是否按预期工作。

### 优先级三：根据用户反馈再扩展

产品文档当前建议先验证重复使用，再考虑 CLI adapter/preset、GitHub Action、
可复用 task pack 和更丰富的报告对比视图。这些功能尚未实现，不应在缺少真实
使用反馈时提前扩大范围。

## 常用示例

初始化目标仓库：

```sh
duel init
```

预览计划：

```sh
duel compare \
  --config .duel/tasks/compare.json \
  --agent 'codex=codex exec --sandbox workspace-write {task}' \
  --agent 'claude=claude -p --permission-mode acceptEdits {task}' \
  --dry-run
```

执行比较：

```sh
duel compare \
  --config .duel/tasks/compare.json \
  --agent 'codex=codex exec --sandbox workspace-write {task}' \
  --agent 'claude=claude -p --permission-mode acceptEdits {task}'
```

需要排查 agent 输出时，在命令末尾增加 `--include-logs`。
