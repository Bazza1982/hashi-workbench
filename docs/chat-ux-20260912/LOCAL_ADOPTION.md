# 本地采用与回滚

最新状态：2026-09-13 07:36 AEST，Workbench 主仓库已快进到 `f356e8a`，实际运行的 Vite 已提供本次三个修正模块。零未读无标记、无“无法完整确认”提示；正未读只显示数字，超过 99 显示 `99+`。英、日、简中、繁中的未读提示文字及无障碍标签均按同一规则。

本次通过现有 Vite 文件更新采用；Vite PID 900910、Node PID 900924 保持。Node 启动时的 `sourceCommit` 标签仍是 `5142601`，它不是当前浏览器模块版本：已另外读取实际 HTTP 模块、核对数字规则和提示移除并保存摘要。现有连接选择为 HASHI1，本地配置摘要保持；没有重启 HASHI 或 Worker，没有改 Core、清空阅读记录或推送 GitHub。HASHI1/HASHI2 的健康接口正常，Core、共享进程及全部 Worker 的 PID/代际与本次采用前一致。

335 项前端检查、24 项定向检查及 34 个合成接口的真实 App 场景通过，构建通过。用户刷新现有 Workbench 页面即可取得修正。用户 iPhone 实际画面仍待反馈，语音及其他 Functions 的历史未验项保留。

以下为 2026-09-12 22:14 AEST 文字链路采用记录。用户当时明确允许 Workbench 采用和阿拉蕾 `/reboot min`，禁止 HASHI/Core/共享服务重启。

- Workbench 主仓库与实际 Node/Vite：`5142601`，包含 `dea51a3` 的零未读无标记修复和 Worker 会话读取通道。服务已启动；HTTP 源码核实正在提供按正未读数显示的组件。原连接选择保留（检查时为 HASHI3），没有替用户切换连接。
- HASHI1 当前运行源码分支 `repair/nightly-batch-20260911`：从 `a8590fda` 快进到 `6c856c52`；只集成本次 Functions 修复，保留原分支与本地文件，没有推送 GitHub。
- 阿拉蕾在 22:10:07 AEST 采用 `c799eabb`，PID 902273。精确 `/reboot min` receipt 为 succeeded/committed，目标仅 arale。
- HASHI1 Core PID 735、shared PID 630773、其余17 Worker、Core字节及 agents/secrets/tasks 配置摘要均与采用前一致。没有执行 HASHI restart、shared handoff 或 HASHI2 Worker 重启。
- 真实鉴权请求已返回新版 Session、message_ref、Run发现；一次明确标记的 HChat 验收请求完成，公开 thinking/commentary 经活动接口返回，最终答复有 Telegram delivered 事件。真实数据经当前前端规则确认 thinking 片段合并、消息未读计数及读完归零；这不是用户浏览器的画面验收。

## 现在如何验收

刷新现有 Workbench 页面，使用新消息确认 thinking/commentary、顺序和未读。没有未读时不显示红色未读标记或数量提示；有未读时显示数字，超过99显示 `99+`。历史加载诊断不进入会话列表。旧 Worker 已丢失的非持久 thinking 无法凭刷新重建。

仍未完成：用户实际浏览器/多窗口和 iPhone、真实麦克风。R4 转写环境与新版 multipart 共享接口采用另列；它们没有随着这次文字通道自动上线。HASHI1 其他 Worker 以及 HASHI2/HASHI3 本次 Functions 未采用，不据此声称三实例已经统一发布。

## 原候选与操作说明（历史计划，以下未采用描述已由上文更新）

## 先确认采用目标

候选 Workbench 工作区：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi2\workspaces\lin_yueru\workbench-chat-ux
```

候选 HASHI Functions 工作区：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi2\workspaces\lin_yueru\hashi-chat-connector
```

分支分别是 `feature/wb-chat-ux-20260912` 与 `feature/chat-connector-ux-20260912`。HASHI Functions 本地检查点为 `24eb2dc6`。在相应仓库运行 `git log -1 --oneline` 读取本次本地检查点。Worktrees 共享原仓库的 Git 对象库，不需要通过复制整个目录或覆盖原工作区来取得代码。

1. 先复核目标 main 当前提交和未提交内容。HASHI2 原工作区已有其他发布工作，不能直接覆盖、reset、自动 stash 或把候选目录整份复制过去。
2. 审核/合入这两个本地候选检查点时，保持各实例共享源代码一致，保留平台和本地配置差异。不要推送 GitHub，除非有新的明确指令。
3. 记录当前源版本、Workbench 启动目录/标签、shared Functions 与各 Worker 活动代际和恢复方案。启动环境里的 sourceCommit 可能只是启动标签，不足以证明 watch 子进程正在使用哪个版本。

## 需要采用的层

| 层 | 需要的采用 | 未采用时的表现 |
|---|---|---|
| Workbench React | 构建候选前端并使用受控的现有部署流程；浏览器重新载入相应 bundle | R1/R2/R3/R6 和录音 UI 不会进入用户页面 |
| Workbench Node proxy | 采用包含 voice-context/voice multipart 的候选 Node 源；保留原鉴权/连接配置 | 新录音界面无法完成专用路由和目标校验 |
| HASHI shared Functions/API | 采用当前 Session 的 transcript/Run 发现、游标/身份投影和 multipart 受理语义 | 老 API 缺 canonical Session/request 字段，未读/进度只能显示有限能力 |
| HASHI Agent Worker Functions | 采用活动 presentation 投影、transcript 身份写入、本地 STT 适配和受理围栏 | 仅升级 API 不能给旧 Worker 的活动补上公开内容和新 final 关联 |
| 生产 Core | 本任务不需要修改 Core | 受保护 Core 检查保持通过 |

共享 Functions 替换是单独的运行维护操作，不是普通 Agent `/reboot` 的别名。此次用户明确禁止自动重启生产 HASHI；长期历史授权不能覆盖本轮禁止。HASHI2 的实例级中断禁令同样保持。本文不提供可直接误触的生产重启脚本。

针对本次 HASHI1 / Arale 观察，先验证采用后的 Workbench 排序、刷新与未读界面，再验证 HASHI1 shared API 和 Arale Worker 的公开活动投影与会话身份。三个层次分别留证，不能把某一层的刷新当成整条链已升级。语音转写依赖与真实麦克风验收单列；它们不是文字排序、未读和活动显示验证的前置条件。

需要运行采用时，由负责人按另行指定的实例/窗口检查所有 Agent、委派、队列、后台任务及未来 30 分钟计划任务，保留恢复信息，再使用当前架构允许的既有采用流程。不能为了腾窗口取消用户任务。本轮未创建重复唤醒或自动重试采用任务。

## 离线复核

在 Workbench 候选根目录，使用项目支持的 Node 22 环境与 lockfile：

```bash
npm ci
npm run test:ui-policy
npm run test:server
npm run build
node scripts/chat_experience_smoke.mjs
```

最后一个检查只启动本地独立 preview，以合成 HTTP 数据运行无头 Chromium，不连接 HASHI。需要已有 Playwright Chromium。开发时的临时依赖符号链接不是交付内容；新环境应以 lockfile 安装依赖。

在 HASHI 候选根目录和项目当前 Python 环境运行：

```bash
python3 scripts/check_protected_core_changes.py
python3 -m pytest -q tests/test_chat_connector_projection.py tests/test_request_activity.py tests/test_api_voice_ingress.py tests/test_voice_admission_boundaries.py tests/test_workbench_upload.py tests/test_runtime_media.py tests/test_session_store.py tests/test_session_api.py tests/test_runtime_pipeline.py
python3 -m pytest -q
```

最后一条是仓库配置的确定性 Core gate，包含隔离进程测试，不是全部测试 inventory，更不会重启生产实例。

## 实机验收的解除条件

当前 Python 3.12 Worker 环境缺 faster-whisper。先在受控环境确认既有语音依赖、解码器和本地转写模型可用；本轮未安装生产依赖或下载模型。旧 Python 3.10 的三格式解码通过只证明该环境兼容。

用户参与的短句可用“这是录音链路测试，请只回复收到”。要记录桌面实际浏览器与 iPhone Safari/PWA 的版本、MIME、时长、HTTP 受理身份、转写结果、Agent 响应和终端送达；不保存私人录音到 Git。逐项确认初次权限迟到、手势取消、Esc/中断、后台切换、上传尾块、拒绝/不确定重试，以及切换连接/Session 不误投递。

Safe Voice 要求确认时，当前 basic chat 会明确拒绝并保留录音供处置；不能关闭安全设置来把测试做绿。应走既有确认界面。未设计新的 Safe Voice 确认协议。

同时在真正浏览器同一 origin 开两个窗口验证 IndexedDB 与前后台可见性；分别检查三主题、长代码横滑/粘贴、跨日时区、所有通道未读和刷新后的数字恢复。当前无头/模拟设备测试不替代 iPhone 和真实麦克风。

## 回滚

原候选阶段保留隔离分支即可；本次实际采用前的源码、进程、配置摘要和日志已另外保全。

采用后若出现回归，先保留证据，再由负责本次窗口的操作人按记录的旧 Workbench 构建/启动配置和旧已合格 Functions 代际恢复。不要 reset 原工作区，不要删除连接配置、凭据、用户消息或 `.env`。本次没有数据库 schema 迁移。浏览器未读元数据使用独立命名空间，旧版本可忽略它，不需要清空 IndexedDB；清空会丢失用户的 Workbench 阅读标记。

本次没有触发回滚。若当前文字范围出现回归，先保全证据；使用已记录的旧 Workbench 检查点和阿拉蕾原合格代际执行同等目标范围的恢复，仍不得重启 HASHI 或改 Core。不要清理浏览器未读数据库、聊天记录或本地配置。

9 月 13 日的展示修正没有更换阿拉蕾代际。若需回退这一小改动，仅在 Workbench 对 `f356e8a` 创建反向提交并复核页面；不要 reset 工作区、回退 HASHI 或清理浏览器存储。
