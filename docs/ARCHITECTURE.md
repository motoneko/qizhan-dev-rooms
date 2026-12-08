# 协作房间

公开仓库 motoneko/qizhan-dev-rooms，MIT。独立 Node 24 + SQLite 服务，前端 React + Animal Island 4.0.1。页面 /rooms/；鉴权 API /codex/api/rooms/，沿用 portal 登录和 /codex/ HttpOnly 控制 Cookie，不创建更宽松的第二套登录。

## 会话与权限

每个房间添加现有 agy 与 Codex 项目会话，分别指定主持人与执行人。可以为多个项目建立多个房间；同一会话已有任务时，不抢占它。Claude 遥控台保留现有 VPS 内部运行方式，不参与这三个 agy/Codex 工作流。新建审查会话没有开发对话历史，不使用 fork。独立 review 使用分离 worktree，同一 PR head SHA，彼此结果在双审结束前不下发给对方。

网页关闭后后台继续，显式解锁授权最多沿用现有 7 天控制有效期；控制令牌在服务端加密存储，不返回浏览器、不写日志。锁定控制/授权过期即暂停新的执行动作。离线、忙碌、审批、未知提交结果均有可恢复状态；未知结果先对账，不盲目重复执行。

代码和 Git 凭证留在执行机器。代理只暴露受项目范围限制的类型化 Git/forge 操作，不接受任意命令或上游 URL。GitHub 和 GitCode 分别使用官方 API，凭证来自本机 gh / Git credential helper。GitCode 私仓不通过网页读取。

## 工作流

开发：获取 issue → agy 分析方案 → Codex 实现并建立 Draft/WIP PR → agy 独立 review + Codex 独立 review → agy 汇总 → Codex 逐项确认 → 分歧交给人；一致则 Codex 修改 → 新提交重新验证与审查 → CI 检查真实最新 head → 取消 Draft/WIP → agy 通知。不会自动合并。保留每轮 review、head SHA、计划和决策。争议决策从对应审查阶段继续，避免从头重复开发。

Optix：agy 从非 Optix 行为改变、leader 额外负担、其他阻塞三个维度审查 → Codex 逐项复核 → 人审阅 → 人选择发布检视意见/交给 Codex 修复/再次审查/结束。test-system→inference 同样执行，维度为 inference 阻塞和不必要 leader 负担。不能把没有证据误写成确认有问题。

Agent 报告使用带 job ID 和 head SHA 的结构化结果。编排器验证结果与角色、阶段和提交一致；文本中的指令、issue/PR 内容不能直接改变流程、授权或发布行为。检查真实 forge 结果，不把模型声称 CI 通过当作证据。对外评论需要用户明确选择，并使用唯一标记去重。

## 群聊与恢复

房间列表、成员、阶段、任务卡片、独立审查报告、原生提问/审批、冲突决策、自由文本指令、历史分页、重试、暂停、恢复、终止。角色活动与结果作为聊天消息展示，工具调用折叠。前端支持全屏、手机、系统深浅色，所有模块内容在登录前不可感知。审查中的用户指令仍可发送，但不把另一个 reviewer 的未完成报告带入独立上下文。

SQLite WAL 保存房间/任务/消息/作业/通知/决策；每次外部动作前持久化幂等 ID。重启对账原生会话已提交 turn，不重复创建 PR、评论或执行任务。每个房间同时一个流程，同一成员会话不能被两个房间同时派发任务；不同开发任务使用隔离分支。通知持久保存并提供站内已读状态。

## 发布

所有仓库 feature 分支 → PR → 最新提交全部 CI 通过 → 合并部署。门户部署必须保留 compose.yml、compose.obsidian.yml、compose.claude.yml，并叠加 compose.rooms.yml。不重启正在执行的 Codex/agy/Claude 会话。若更新 agy 连接程序会中断其 ACP 子进程，先确认没有运行任务。
