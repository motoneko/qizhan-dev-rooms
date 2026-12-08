# 栖站协作房间 · Qizhan Dev Rooms

将 issue 开发、独立双审和合入审查放进一个群聊。使用已经绑定的 agy 与 Codex 项目会话，支持 GitHub 和 GitCode 私有仓库。界面使用 [Animal Island UI](https://github.com/guokaigdg/animal-island-ui)，沿用栖站的导航、深色模式与手机布局。

## 工作流

- **Issue 开发**：agy 读 issue 与分析方案 → Codex 在加入房间的原会话、原项目目录开发 → Draft PR → agy / Codex 在两个新会话独立 review → agy 汇总 → Codex 确认 → 一致则修改、重新审查和检查 CI → 取消 Draft → 主持人通知。分歧生成裁决卡片，由你拍板，再从审查继续。不会自动合并 PR。
- **Optix PR 审查**：agy 分别检查非 Optix 功能变化、leader 额外负担、其他阻塞性影响 → Codex 复核 → 你决定结束、重新审查、发布检视意见或交给 Codex 修改。
- **inference 影响审查**：检查 inference 阻塞性影响和不必要的 leader 负担，之后同样复核、人工决定。

每个房间指定一个 agy 主持人和一个 Codex 执行人。独立审查不继承开发对话、不共享未完成的报告，使用相同提交的不同 worktree。PR 有新提交时，旧报告和旧决策失效。你可以随时发送补充指令、暂停、终止或继续；检视意见只在主持人合并去重、解决争议并由你确认代码定位预览后发布。原生提问和执行过程可在房间查看，命令详情按需加载。

## 使用

1. 在栖站打开 `/rooms/`，新建房间，填写仓库 HTTPS 地址。
2. 添加对应项目目录里的 agy 和 Codex 会话。选择器默认只显示在线设备上当前已打开的会话（包括等待指令的会话），需要历史会话时可切换到“近 30 天会话”。每项显示连接程序上报的“运行中 / 空闲”等状态；未上报时明确标记。连接程序须支持 `room-repository`（qizhan-codex-remote 0.5.0+）。设备需要在线、Git remote 匹配目标仓库、原生工具已登录。
3. 使用原遥控台的动态验证码解锁控制，选择任务类型并填写 issue/PR 编号，发送要求。
4. 在群聊跟踪过程和报告，在决策卡片选择后续动作。完成/争议通知保存在房间和站内通知中心。

后台任务在关闭页面后继续；原控制授权失效、设备断线或上游错误时会停在可恢复状态，不自行绕过控制锁。授权沿用遥控台的七天期限。当前提供站内通知，不发送邮件。Claude 控制台独立保留；上述工作流由 agy 与 Codex 执行。

## 本地开发与验证

需要 Node.js 24。服务没有 npm 运行时依赖，使用 Node 内置 SQLite。

```sh
npm ci
npm test
npm run build
npx playwright install --with-deps chromium
npm run test:browser
```

浏览器测试启动隔离的签名网关和模拟原生角色，覆盖建房间、懒加载、控制解锁、争议裁决、显式发布、隐私和手机布局。仓库 RPC 的凭证、目录范围和跨平台测试位于 [qizhan-codex-remote](https://github.com/motoneko/qizhan-codex-remote)。真实设备验收另行执行，不把模拟测试视为模型质量证明。

## 部署

这是栖站的私网模块，需要 [personal-ai-portal](https://github.com/motoneko/personal-ai-portal) 的认证网关和现有 Codex/agy relay，不能直接暴露服务端口。

1. 将 `.env.example` 复制为 `.env`，生成独立 `ROOMS_GATEWAY_KEY`。填写站点 origin、私网 relay 地址及已有 `CODEX_GATEWAY_KEY`。文件权限设为 `600`。
2. 门户的 `.rooms.env` 填写相同的 `ROOMS_GATEWAY_KEY`。门户启用 `compose.rooms.yml`；服务使用本仓 `compose.yml`，共享现有 Docker 私网，无主机公开端口。
3. 启动服务：`docker compose up -d --build`。门户部署/回滚必须保留既有 Obsidian 和 Claude overlay，再叠加 rooms overlay。不要删除持久化卷。

环境变量：`ROOMS_GATEWAY_KEY`（独立签名及数据库加密密钥）、`ROOMS_ORIGIN`、`CODEX_GATEWAY_KEY`、`CODEX_RELAY_URL`、可选 `ROOMS_DB` / `PORT` / `LISTEN`。密钥只存服务器，不进入前端或 Git。备份 SQLite 数据卷和私密密钥；更换加密密钥后已有后台授权无法解密，需要重新授权。

GitHub 使用本机 `gh auth token` 或 Git credential helper；GitCode 使用本机 Git credential helper（也支持本机 `GITCODE_TOKEN`）。凭证只在 agent 内存中用于固定官方 API，不回传 relay/门户，不访问私仓公开网页。GitCode Actions 返回未知或缺失结果时保持等待，不当成 CI 成功。

故障恢复：先恢复设备连接，点击“同步任务状态”核对原生记录；同步只读，不会重发任务或自动恢复暂停流程。需要继续执行时解锁并点击“授权并继续”。终止会先检查原生任务是否已结束，停止回执不明时保留暂停状态，等待同步确认。若角色没有交付有效结构化结果，用“补交报告”让它只补结果；不会重跑开发。若原生提交结果不明，服务先查历史的作业标记，不盲目重发。review 工作目录在授权项目根下的 `.qizhan-worktrees/`；完成后可在本机确认没有运行任务，再用 `git worktree remove` 清理。详见 [架构与边界](docs/ARCHITECTURE.md)。

## 许可

MIT，见 [LICENSE](LICENSE)。构建时生成前端依赖许可清单，随静态资源分发。项目不附带模型、账号凭证或私人仓库数据。

房间支持创建、搜索、查看、重命名、移到回收站和恢复。入口为标题右侧“房间管理”；未结束流程须先终止才能删除。回收站内保留全部消息、报告、原生会话、代码和 PR，只禁用新的房间操作。

开发会话：首次开发、确认与后续修改复用已加入房间的 Codex 会话（C0），不再新建 C1；首次开发在原项目目录创建任务分支，目录有未提交改动或会话正忙时暂停。独立 review 仍使用新的会话和 worktree。升级前已经绑定了开发会话的流程保留原位置，不中途迁移。

设备响应超时时，已提交的原生作业进入“结果待确认 · 自动同步中”，最多进行三次只读核对，不重复派发。仍无法确认时保留人工同步入口；点击同步会立即返回，结果由后台更新。已暂停流程不会因同步被自动继续。

审查提交：agy 首审 → Codex 复核 → agy 主持人合并去重并核对代码。主持人认为仍有争议时先出现裁决卡，不提供“提交审查”；裁决后重新复核。无未解决争议时显示合并后的行级意见预览。“提交审查”通过 agy 所在机器的 Git 凭证调用 GitHub/GitCode 的行级评论接口，逐条引用锁定提交的真实代码，不再把两份报告拼接到 PR 讨论区。填写补充要求会先重新整理，供你再次确认。无需提交的问题不会生成虚假的评论。

连接程序需更新至 0.5.4：审查 worktree 使用持久化的异步准备操作，状态为 queued/preparing/ready，最多允许两个准备任务排队，单次实际准备有 10 分钟上限。准备期间页面与其他 RPC 不被 Git checkout 阻塞；连接程序重启后不盲目重放未确认的准备操作，失败时可重试到一个新目录。旧目录与原生会话不删除。
