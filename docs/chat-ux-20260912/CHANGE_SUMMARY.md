# R1–R6 本地变更交付

2026-09-13 接续修正：按用户 9 月 12 日 22:29 AEST 的明确要求，删除会话列表的“未读数量暂时无法完整确认”提示。正未读只显示数字（超过 99 显示 `99+`），提示文字及无障碍标签不再显示“数量不完整”；零未读不显示标记或这类说明。内部回放信息、thinking/commentary 的版本计数、读取确认和本地存储保持原职责。三个上轮未提交测试已继续完成，未覆盖或丢弃。该修正仅涉及外部 Workbench 展示层。

下文为原始本地交付快照；后续采用与实测以 TEST_REPORT、LOCAL_ADOPTION 的最新条目为准。

本地实现与离线验证已经完成；生产采用和真实设备验收尚未完成。无 GitHub 推送、远端合并或生产重启。两个候选分支分别保留外部 Workbench 和 HASHI Functions（`24eb2dc6`）的清晰检查点；原工作区的其他修改未被纳入。

| 要求 | 本次结果 | 关键模块 |
|---|---|---|
| R1 | 手机/桌面共用设备时区日期分隔、完整日期提示；保留源顺序与时间含义；未知不补当前时间 | messageTimePolicy、chatMessageText、AgentPanel、messagePolicy |
| R2 | Markdown v10 / Telegram HTML 共用完整代码复制、横向滚动；失败可手动选取；代码和路径精确保留 | CodeBlock、telegramHtmlPolicy、chat-panel CSS |
| R3 | 过程块跨刷新、终态和菜单更新保留；同一答案显式身份升级；晚到草稿/旧请求不回退完成态 | transcriptStatePolicy、requestPresentationPolicy、chatRetentionPolicy、commandMenuPolicy |
| R4 | 空输入按住录音、松开发送、取消/中断；尾块完成才上传；失败保留且显式重试，同 key；严格目标与受理判定 | voiceRecorder/useVoiceRecorder、VoiceRecorder、voice_chat_proxy、shared voiceFormatPolicy；HASHI runtime_media/session/API |
| R5 | 当前 canonical Session 中恢复 Run、订阅活动；合法公开投影与显示开关接线；错误/无能力/等待 final 区分 | Controller、requestActivityPresentation；HASHI chat_transcript_projection、request_activity、runtime_pipeline、SessionStore |
| R6 | 思考与说明纳入；逻辑块/版本计数；前台/最新/真实渲染确认；刷新和多窗口合并；正文回收不丢账 | unreadPolicy、unreadStorage、useConversationUnread、ChatMode、ChatTranscript |

## 对既有行为的保护

保留 Dark、Bright、CLI 三主题和全部布局。会话最近排序继续来自原 recency owner；thinking、命令、阅读状态和轮询不会提升排序。动态菜单仍使用原 command owner、版本和连接绑定，复用现有 catalogue，不复制模型/effort/命令清单。附件、路径附件、拖放、置顶、Canvas、历史冻结窗口和返回最新动作仍走既有接口。

新文字覆盖 English、日本語、简体中文、繁體中文；冻结语言回退 English。消息与代码使用既有安全 Markdown/Telegram HTML 边界。普通 typing/心跳/上传回执没有可见输出块语义，不进入未读；真正命令结果使用本地 delivery receipt 身份。未读从不向 Telegram 或 HASHI 发送 read receipt。

## 数据、范围与容量

- JSONL 读取从一个授权 Session 快照同时派生路径、身份和 Run 发现，正常增量 seek；非法游标明确 reset，半写行不确认。旧记录的兼容 identity 使用 Session/context/file epoch/记录字节位置，不使用正文 hash 或时间作身份。
- final 与 provisional 仅在明确 request + replacement/logical-answer identity 相同时合并。独立 thinking/commentary 不被 final 覆盖。普通历史最多 200，显示窗口仍 80；活动正文的回收在未读观察提交之后。
- 已停止的活动保留最多 1,024 块、总计 16 Mi 个字符；单个活动块最多 8 Mi 个字符；事件 ID 兼容窗口 256，已验证 sequence 负责高水位去重。截断正文明确提示、不给“完整代码”复制假象，也不确认隐藏部分已读。
- 不持久化正文。IndexedDB `workbench-chat-unread-v1` 每个作用域只存最多 20,000 个身份/版本标记；兼容版本有界，达到容量保留缺口。作用域含 origin、账户（若提供）、连接 ID/端点摘要、Agent、canonical Session/context。
- browser recorder 只在本页保留必要 Blob，取消/中断释放 track。上传仍经既有代理与鉴权。Basic chat 没有 Safe Voice 确认交换，因此该模式要求确认时明确拒绝，不能静默绕过。
- 幂等使用既有 SessionStore，音频 hash 与转写来源进入既有请求内容；临时上传路径不会改变同一录音的身份。Session generation 在实际接受事务中检查。已部分受理的多文件请求不会谎报全部未受理。

## HASHI 最小扩展理由

只有改浏览器无法补出缺失的公开活动标记、canonical request 归属或真正 STT 路径。因此本轮按任务书批准范围修改 Functions 中的已有 owner：活动投影/回调、JSONL 投影、会话只读 Run 查询、转写适配、受理时 context 围栏。没有 Core、数据库 schema、model catalogue、认证机制或全实例生命周期变化。

## 交付状态与后续

| 事实 | 状态 |
|---|---|
| 源码实现、独立复核、定向验证 | 已完成，详见 TEST_REPORT |
| 本地隔离分支检查点 | 已完成；提交编号由本次交付回执和各仓库 git log 核对 |
| 原 main / GitHub | 未合入、未推送 |
| Functions 合格构建、shared/Worker 采用 | 本轮没有制作或发布生产候选代际 |
| Workbench 生产进程 | 保持现状；隔离构建与浏览器测试不代表该进程采用 |
| 实机验收 | 当前 Worker 转写依赖、真实麦克风、iPhone/Safari/PWA、真实终端送达待验 |

剩余交付负责人为月如；解除条件是用户参与设备验收并另行指定运行采用窗口。本轮明确禁止生产重启，因此不自行触发、不靠延时自动重试采用、不推送。采用与回滚步骤见 LOCAL_ADOPTION。
## 后续 FYI：HASHI1 / Arale 刷新顺序复核

21:23 AEST 用户报告触发实际运行核查。当前 Workbench 仍提供 `5bf22ee` 的旧页面，HASHI1 / Arale 未采用本次 Functions。旧页面遗漏 `ts` 导致问答排在命令前、预览停留在命令；活动接口缺公开显示字段，且页面没有未读数字组件。

独立复核发现候选 `e7f1ec2` 的全量刷新也会改变命令位置。本分支后续修复仅调整 Workbench 快照合并：按既有消息身份及本地发送确认位置保留命令和过程内容，不全局重排源记录；同时防止重复活动版本重新插入，以及明确不同会话/上下文被同文确认。三主题真实 App 的“命令→问答→全量刷新”流程纳入已有隔离浏览器检查。

授权、代码和运行状态分开：这是已有本地 R1–R6 范围内的补修；没有推送、合入运行主线或执行生产采用。当前负责人仍为月如，运行采用需遵守用户原“不要自动重启生产 HASHI”的要求。报告和采用说明已同步修正，不把本地测试通过当成用户实机已生效。

## 后续 FYI：零未读不显示标记

21:52 AEST 用户明确要求：没有未读时不出现未读红点，有未读时必须有意义明确的数字。已修复候选中把重放/存储/会话身份缺口显示成独立 `+` 的问题。现在只有已知未读正数才有 `N`/`N+` 标记；全部已读后立即消失，缺口使用四语言中性说明，不删除阅读元数据。真实 Controller→ChatMode→ChatTranscript、刷新恢复和存储失败的修前失败/修后通过证据见 TEST_REPORT。

本补修只有外部 Workbench 源码和离线验证，未修改 HASHI Core。用户本次已允许重启本地 Workbench 和对 Arale 执行 `/reboot min`，仍禁止重启 HASHI 整实例；具体运行采用由主控负责另记，不以本地补修提交表示已采用或实机通过。原未读/录音/排序实现和分支进展全部保留。


## 本轮采用检查点

Workbench：`dea51a3`修复零未读误标；`5142601`使聊天读取通过既有鉴权Worker通道采用，两者已进入本地主仓库和Node/Vite进程。HASHI共享Functions候选：`05a8e4bb`（含原 `24eb2dc6`）；HASHI1保留原分支、delivery_route和本地资源，集成为 `6c856c52`，阿拉蕾运行代际 `c799eabb`。只重启Workbench和单个阿拉蕾Worker。Core、shared、其他Worker及GitHub均未操作。文字接口/公开活动和测试答复Telegram送达已验证；用户浏览器、真实设备与语音仍单列。
