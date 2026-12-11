# R1–R6 本地调查记录

2026-09-13 接续调查：上轮失败请求确实停在用户截图所示的未读提示修正。真实源码将 `request_discovery_complete: false` 等回放信息记录为内部 `incomplete`；会话列表随后在零未读时为每一行渲染黄色提示，并在正计数后添加 `+`。这解释了截图中多行同时出现同一句话，不代表逐个会话真的发生了新故障。用户于 9 月 12 日 22:29 AEST 要求删除此提示并采用数字未读，因此修正展示 owner，保留已有消息身份、未读记录和回放元数据。旧构建的真实 App 在匹配字段的合成接口下出现 26 个多余提示；同一断言在修正后验证。实际设备和完整历史回放能力仍分别记录。

调查日期：2026-09-12（AEST）。结论仅针对本次观察的本地分支、进程和接口；不是跨实例上线验收。功能负责人：Frontend Connector。工程范围：外部 Workbench 的 React/Node，以及已证明必要的 HASHI Functions 适配。未修改受保护 Core。

## 仓库与运行基线

原 Workbench 仓库：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi-workbench-v2
```

原 HASHI2 仓库：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi2
```

隔离 Workbench 开发仓库，分支 `feature/wb-chat-ux-20260912`：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi2\workspaces\lin_yueru\workbench-chat-ux
```

隔离 HASHI Functions 开发仓库，分支 `feature/chat-connector-ux-20260912`：

```text
\\wsl.localhost\Ubuntu-22.04\home\lily\projects\hashi2\workspaces\lin_yueru\hashi-chat-connector
```

| 项目 | 本次开工核对结果 |
|---|---|
| Workbench 原 main | `5bf22eef3721531a322b6a16e8e03a2d0bfe4276`；原工作区干净；已包含 `7fa6d89` 动态菜单和后续认证命令传输 |
| HASHI2 原 main | `7211ee40f43bddf51fe042b3474afdea8b3400d4`；开工时相对本地远端跟踪引用 ahead 3/behind 3；有其他未提交文档、发布、包和测试修改 |
| 隔离策略 | 两个新 worktree 从上述 HEAD 建立；不搬运、不覆盖原 HASHI2 的未提交工作；未 stash/reset/清理原工作区 |
| Workbench 实际进程 | Node watch 子进程的工作目录是原 Workbench 仓库；现有 Node API 为 `127.0.0.1:3004`；启动时上报 `sourceCommit=7fa6d89` |
| 版本判断 | 启动标签与磁盘 `5bf22ee` 不同；watch 进程可能已重载源文件，标签本身不能证明它仍执行旧源。不能把标签差异直接当故障根因 |
| 实际选中连接 | Workbench 配置选中 HASHI3，经过现有 Remote/认证代理；没有改连接、令牌、Access 或默认端口 |
| HASHI2 运行代际 | 只读健康接口报告 shared Functions `312553ac…`、Agent Worker `1622bc88…`；它们不是本次隔离候选构建 |
| HASHI1/HASHI3 | 只读接口可达；观察时 Zelda 有正在执行的任务，Lumi 当前空闲。未安排跨实例修改或中断 |
| 动态菜单 | 已读 COMMAND_MENUS_V1 和集成实现；实际 `GET /api/agents/agent1/commands` 返回 200、103 项；没有重新装配旧开发包或调用有副作用的菜单 |
| 前置基线 | Workbench UI 255 passed；Node/shared server 373 passed；初始 whitespace/Core guard 通过 |

开发前已读当前 AGENTS、架构、分层边界、Frontend Connector、UI 风格和测试政策。安装了保留现有自定义 hook 的轻量工程 hook。开始时读取总控 taskboard/state/dispatches/README 和成员有限增量执行日志；没有把历史未完成项重复派发。总控唯一任务为 `wb-chat-ux-20260912`。本轮三个本地分工分别实现时间/代码块、录音、未读，并交叉复核主控集成；没有向外部成员发送重复任务。

## 第一个实际断点

| 要求 | 实际证据 | 修复归属 |
|---|---|---|
| R1 时间 | live transcript 只有 role/text/source/ts；`ts` 为带 UTC offset、六位小数的 ISO。旧 normalizer 只读 timestamp，得到 null。JSONL 的 ts 是落盘记录时间，用户行往往在最终回复后一起落盘 | 客户端显式解析 ts；显示“记录”，不声称原始发送时刻。命令无源时间时标“收到”；project log 无时区仍未知 |
| R2 代码 | 安装的是 react-markdown v10；旧 inline/code 处理未提供可用的完整复制入口。真实组件旧实现的四项新测试全部失败 | 共用 CodeBlock，读取实际 pre/code 原文；保留惰性安全 HTML 解析与单次实体解码 |
| R3 丢输出 | 完成后全量快照只含最终正文；旧保留条件和 200 项裁剪丢掉已经展示的 activity。后续又实测菜单原位更新的 slice(-200) 同样会挤掉它们 | 共用消息保留规则；按 request/Session 分开执行终态与正文同步；仅显式同一答案身份可以升级 provisional |
| R4 语音 | 原基本媒体入口分类为 voice 后仍构造临时文件路径提示，没有调用本地 STT。Node 原路径没有传递录音专用幂等/Session 围栏 | 单文件 voice 专用代理，保留 HMAC 路由；Functions 调既有本地转写 owner，再走既有 SessionStore 入队 |
| R5 只有 typing | live activity 确有 queued/started/progress/commentary 和 sequence，但没有 presentation_enabled/presentation_channel，raw_delta 也未公开投影；前端明确要求这些字段，因此合法内容被全部挡住 | 在已有活动 store/pipeline 补公开投影；复用 runtime think/commentary/verbose 与 delivery_class，保留 internal 过滤 |
| R5 刷新恢复 | 旧客户端只订阅本页 POST 得到的 activeRequestId；live transcript 缺 canonical Session/request identity；Worker 显示的 session label 不是 canonical Session | 当前授权 Session 的 transcript 投影附稳定身份和最近 Run 列表；从真实归属发现恢复任务，绝不猜其他 Session 的请求 ID |
| R6 | 没有 Workbench 阅读账本；activity 会被其他窗口规则误丢 | 浏览器 IndexedDB 只存身份、版本、阅读元数据；所有合法可见 thinking/commentary/answer/control/verbose/command 纳入 |

HASHI3 当前观察到 think=false、commentary=true、verbose=true。因此“没有 thinking”单独看不能证明故障；commentary 已启用而投影字段缺失才是确认的链路问题。没有尝试获取提供商未公开的推理，也没有打开显示开关来制造通过结果。

## 脱敏复现与恢复边界

- 原 live JSONL 和 activity 只读取有限记录并核对字段、数量、身份关联；报告和 Git 不包含私人正文、真实令牌、完整 HAR 或录音。
- 合成请求 `req-test` 的实际纯函数路径覆盖 activity→terminal→snapshot 和 snapshot→activity 两种次序。修前独立 thinking/commentary 被删；修后同一 request 的 final 与过程内容共存。晚到旧请求不能结束新请求；同文同时间不能创建消息身份。
- 真 React Controller 通过真实轮询接收 thinking/commentary，后台和历史阅读保持未读，回到最新且前台真实呈现后确认。1,030 条分页活动经 1,024 正文上限回收后，已有 20 + 新 1,030 = 1,050 个已知未读仍完整保留。
- 修复中的 API 独立复核还复现了会话解析竞态、未认证 owner、非法字节游标、半写 JSONL、显式其他会话行，以及 required commentary 被普通开关遮蔽。定向红绿记录见 TEST_REPORT。
- 使用真实 `setup_interactive_feedback`→RequestActivityStore 回调验证 Functions 接线，切换运行时 think 设置后下一条事件立即按设置投影。删除这段实际接线的隔离变异会令测试失败。这证明候选代码接线，不等于生产 Worker 已采用。

## 已知能力限制

活动 store 每 request 有界、每 Worker 有界，Worker 更换会丢失非持久 activity。SessionStore 终态可恢复，但没有持久过程正文。客户端不会建立第二份 HASHI transcript；离线缺口、源截断、缓存回收、身份缺失和存储失败保留数量不完整的事实。已知有未读时显示 `N+`；已知未读为零时不显示未读标记，用中性文字提示未读数量暂时无法完整确认，不伪造精确零。后者依据用户 21:52 AEST 纠正，替代此前会显示独立 `+` 的设计。

新 shared API 可以给旧 JSONL 加路径范围内稳定 message_ref，但不能可靠恢复旧正文未记录的 request/run 身份；新 Worker 写入身份后，final 的匹配证据才完整。只升级浏览器不能补齐旧 Worker 语义。

现用 Python 3.12 Worker 环境未安装 faster-whisper。格式解码实验在旧 Python 3.10 环境通过，不能据此声称当前 Worker 已能转写。真实语音、原生浏览器多窗口/iPhone/权限和线上终端送达均未验收。采用要求见 LOCAL_ADOPTION。

## 21:23 用户实测后的复核：HASHI1 / Arale

本段是后续只读实况，不覆盖上文较早的 HASHI3 连接快照。

- Workbench 当前选中 `hashi1`。实际 `/api/config` 返回源提交 `5bf22eef3721531a322b6a16e8e03a2d0bfe4276`，Node/Vite 进程工作目录仍为原仓库。直接读取 Vite 正在提供的模块，确认 normalizer 只取 `timestamp`、合并器按缺失时间 `-1` 排序，ChatMode 没有未读数字组件。候选 `e7f1ec2` 未被采用；这个结论有实际服务源码佐证，不只依赖启动标签。
- HASHI1 shared Functions 为 `e5cf2494…`、PID 630773；Arale Worker 为 `924d5d2b…`、PID 796734，采用时间 19:25:26 AEST。当前 API 仍未返回候选新增的活动公开投影和 transcript 身份字段。
- 用户最后一轮在 21:19:30 AEST 入队，问答于 21:20:23 AEST 写入 transcript；只读接口返回双方正文。消息没有从服务端记录中丢失。这里的 transcript 时间是记录时间，不能冒充用户原始发送时间。
- 该 Run 的日志明确为 `think=True`。实际活动 API 返回 55 条事件，其中 49 条类型为 `thinking`；全部缺少 `presentation_enabled` / `presentation_channel`，也没有公开 `raw_delta`。旧前端按显示契约过滤，因此 `/think on` 已生效仍看不到内容。调查只记录事件元数据，不复制推理或私人正文。
- 旧前端丢弃 JSONL 的 `ts`，把这轮问答视为无时间，排在有本地时间的命令前；会话预览则继续选择 `/think on`。这解释了截图与用户描述的顺序、预览问题。

独立复核还推翻了“已有候选足以修好全部排序场景”的结论：`e7f1ec2` 已修好 ts 解析和增量合并，但成功全量快照先放 transcript，再把保留的本地命令追加到尾部，仍会使命令越过问答。已用实际 App 的无头 Chromium 流程复现：发送命令、收到 ts-only 问答、点击 Settings → Refresh 后，问答顺序断言失败。此前的测试没有覆盖这条具体操作链；不把它归为未采用造成的唯一问题。

后续修复范围仅为 Workbench 消息快照合并及其直接验证。生产采用仍独立开放；不能声称刷新旧页面或仅替换 Arale Worker 就能完成全部 R1–R6 交付。后续红绿结果记录在 TEST_REPORT。

## 21:52 用户纠正后的未读标记复核

候选 `63c63e4` 也有独立问题：`unreadSummary` 和 hook 的存储/作用域降级分支把“已知未读 0，但数量不完整”格式化成 `+`；ChatMode 又以 badge 是否非空判断未读，导致读完后仍显示标记和未读强调。缺口是持久元数据，刷新不能清除这种错误外观。这不是实际又收到一条消息。

补修归属为 Frontend Connector 的外部 Workbench 前端。格式化统一留在 unread owner；ChatMode 仅对正数显示数字标记。不完整的零计数改为中性状态文字，存储失败仍说明阅读状态仅在本页保留。thinking/commentary 继续按可见逻辑块计数，已读版本、跨窗口合并、元数据容量和隐私边界均保留。

仓库另有旁带状态文字的代理在线/离线圆点，来自 registry owner；本补修没有把该状态圆点改成未读状态，也未改三主题、布局或会话排序。此处只确认候选缺陷和离线修复；主控另行核实 HASHI1 的采用链路及当前授权操作，不能用本测试代替运行采用或用户终端验收。


## 21:52 steer 后：最小重启为何未采用

- 直接核实 HASHI1：阿拉蕾确于 21:44:53 AEST 更换为 PID 884570，但仍是
  `924d5d2b`。生成物溯源对应 `ba2bd789`；HASHI1 当前源码 `a8590fda`
  只有其后的文档变化。磁盘及生成物的 request_activity/runtime_pipeline
  字节相同，均没有候选公开活动投影；新 chat_transcript_projection 模块也不存在。
  这证明最小重启成功加载了 HASHI1 当时的源码，但聊天修复只在 HASHI2
  的隔离分支，尚未集成到 HASHI1。
- Workbench 原主仓库已经在前一段中断前采用 `63c63e4`，当前进程配置回读
  相同提交。保留该进度，不再次从旧版本重做。
- 旧候选的共享 transcript API 改动不能通过单 Agent 最小重启采用。
  本次沿已有鉴权 admin→Worker 通道增加只读聊天投影，复用唯一 Session/JSONL
  owner；不改 Core、共享入口或 Supervisor。新 Worker 可提供完整身份和请求发现，
  其他未升级 Worker 保留原有只读接口。权限拒绝不降级，连接变化丢弃晚到结果。
- 当前指令允许 Workbench 重启和必要的阿拉蕾最小重启，明确禁止重启 HASHI。
  不以此前长期运维授权扩大此次操作范围。


## 实际采用结论

22:10 AEST 单次阿拉蕾最小重启后，新生成物 `c799eabb` 明确来自HASHI1本地 `6c856c52`，本次修改的11个Functions模块以及完整376模块均与源码字节吻合。保留所有原local资源、Core字节与配置；Core PID735、shared PID630773、其余17 Worker无变化。新版鉴权会话读取及一条明确测试请求均已实测，Telegram终端delivered事件已核实。Workbench实际服务 `5142601`，页面重载即可使用新组件；当前用户连接选择保持不变。

因此这次“重启后仍旧代码”的直接原因是HASHI1源码未集成候选，不是最小重启失效；原候选的共享读取部署断点已用Worker现有通道补齐。没有改Core或通过整实例重启掩盖问题。详细结果和剩余设备/语音边界见TEST_REPORT及LOCAL_ADOPTION。
