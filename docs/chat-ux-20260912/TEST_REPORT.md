# R1–R6 实际测试报告

## 最新追加：2026-09-13 会话列表数字未读

本次仅改外部 Workbench 展示 owner。沿用上轮三个未提交的回归测试；HASHI Functions、Node 代理、存储 schema 与阅读确认规则未变。

- 红态：`node --max-old-space-size=512 --test --test-concurrency=1 src/features/chat-mode/unreadPolicy.test.js src/features/chat-mode/useConversationUnread.test.js src/features/chat-mode/unreadControllerIntegration.test.js`，18 项中 13 passed / 5 failed / 0 skipped，5.66 秒。实际 Controller 在零未读时仍渲染一个提示；策略、刷新与存储失败场景仍显示 `N+`。
- 绿态：同一命令加入 `src/features/chat-mode/unreadStorage.test.js`，24 passed / 0 failed / 0 skipped，5.69 秒。覆盖 thinking/commentary、流增长、读到最新、80 项显示窗口、刷新和多窗口事务合并。
- 完整前端：使用 `package.json` 的 `test:ui-policy` 原文件清单，仅加 `--max-old-space-size=512 --test-concurrency=1`，335 passed / 0 failed / 0 skipped，13.17 秒。实际参数保存在本地 `unread-ui-command-20260913.json`，没有删减收集范围。
- `npm run build` 通过（Node 内存上限 768 MiB）；既有大 chunk 提示保留。`node --max-old-space-size=512 scripts/chat_experience_smoke.mjs` 34 个真实 App 场景通过，三主题、手机和桌面均覆盖；接口为合成数据。新增的实际列表断言在旧构建遇到 `request_discovery_complete: false` 时发现 26 个多余提示，修正后为零；新消息显示 `1`，无障碍标签不再带数量缺口说明。
- `git diff --check` 与 HASHI Core 保护检查通过。没有修改服务端或 HASHI 行为，本次不重复它们上一轮已通过的测试。此证据不替代用户 iPhone、真实麦克风或生产语音采用。

失败尝试单独保留：首次直接断言 DOM 对象等于 null 的失败进程最终收到 SIGKILL，耗时约 1,564 秒，不计为有效功能反证；改为比较匹配元素数量后，同一 Controller 反例在 0.42 秒内明确失败。后续 Node 检查采用串行、内存上限及外部超时。首次浏览器样本缺少触发字段，40 秒到限终止，亦不计入红/绿结果；补齐实测字段后才取得上面的真实页面反证。没有以跳过或放宽行为断言通过测试。

运行采用结果见 LOCAL_ADOPTION 的最新条目；下文保留各轮历史证据。

测试日期：2026-09-12（AEST）。除明确列出的只读生产调查，均运行于隔离 worktree、临时数据、合成网络边界或无头浏览器。没有真实麦克风操作、模型 canary、生产重启或 GitHub 推送。

## 环境与测试层级

Workbench：Node 22.23.2 / npm 10.9.8，React 18.3、react-markdown 10.1；JSX 测试用真实 esbuild/React DOM/jsdom，IndexedDB 事务测试用 fake-indexeddb，整页浏览器用 Chromium。HASHI：项目 Python 3.12 环境、真实 aiohttp/SQLite/Functions owner；并行 pytest 使用不同 basetemp，避免共享临时目录互相清理。

原 Workbench baseline 为 UI 255 passed、服务端 373 passed。测试基线已经包含动态菜单；没有删除有效失败测试或降低断言来通过新行为。

## 最终命令与结果

| 命令 | 实际结果 | 证明范围 |
|---|---|---|
| `npm run test:ui-policy` | 331 passed，0 failed/skip，4.57 秒 | 全部已收集 UI 策略、真实组件、Controller 录音/未读集成 |
| `npm run test:server` | 378 passed，0 failed/skip | 原 Node/shared 回归，加真实 voice multipart/HMAC/目标绑定 |
| `npm run build` | 通过 | Kasumi workspace 与 Workbench Vite 构建；既有 >500kB chunk 提示，不是构建错误 |
| `node scripts/chat_experience_smoke.mjs` | 31 个场景通过 | 实际 App bundle，三主题、手机/桌面、排序、历史冻结/返回最新、附件/发送、置顶、连接切换等原行为；API 全部合成拦截 |
| `python3 -m pytest -q tests/test_chat_connector_projection.py tests/test_request_activity.py tests/test_api_voice_ingress.py tests/test_voice_admission_boundaries.py tests/test_workbench_upload.py tests/test_runtime_media.py tests/test_session_store.py tests/test_session_api.py tests/test_runtime_pipeline.py` | 199 passed，0 failed/skip，17.59 秒 | 受影响 Functions owner 及直接 API/SQLite/媒体/回调消费者 |
| `python3 -m pytest -q` | 637 passed，0 failed/skip，78.84 秒 | 仓库确定性 Core gate，含 kernel/minimal_core/runtime_handoff 隔离进程；非生产采用 |
| `git diff --check` | 通过 | 两个候选仓库 whitespace |
| `python3 scripts/check_protected_core_changes.py` | 通过 | 文件选择和收尾均检查；包括原 HASHI2 已有本地变化，未修改受保护 Core |

上表命令在各自仓库根目录执行。完整基线、定向命令与后续小收口的结果在下文分组，不把重跑计数累计为“更多功能通过”。

## 反例与实际边界

| 范围 | 红证据 | 绿证据 |
|---|---|---|
| R1/R2 | 旧实际 JSX 组件 4 项失败（代码复制/日期）；真实 ts normalizer 返回 null；时间来源和回执身份新增 5 项失败 | 四语言时间来源、DST/跨日、未知时间与精确复制通过；最终相关消费者 86 passed |
| R3 快照/200 项压力 | 初始新增 R3 测试 4 failed；terminal/final 顺序扩展 1 failed；真实菜单更新压力 1 failed | 独立 thinking/commentary 保留；final 双顺序、旧请求、同一答案升级和菜单原位更新均通过 |
| R3 变异 | 隔离源码副本分别移除旧请求围栏、回放缺口、观察后回收、事件 ID 容量、final 防回退 | 五个变异全部被检测。最后一个原测试把 draft/final 放同一批掩盖了中间回退，已改为两次真实状态更新并确认失败 |
| R5 投影 | 原 API/活动新增 3 failed；后续授权/cursor/跨 Session 场景 9 failed、5 passed | projection+activity 24 passed；单次授权 Session 解析、required commentary、半写文件/非法游标通过 |
| R5 实际接线 | 隔离进程移除真实 setup_interactive_feedback 的 presentation_settings 接线，公开 thinking 断言失败 | 真实 callback→RequestActivityStore 五事件测试通过；开关关闭和 internal 不公开 raw_delta |
| R4 STT | 旧 Functions 3 failed（没转写、没 Safe Voice 拒绝、错误成了提示） | 真媒体 adapter + SessionStore 同录音同 key 不重复受理，变化音频同 key 冲突；媒体 owner 回归通过 |
| R4 协议/资源 | 六个隔离变异分别检测尾块丢失、权限迟到 track 泄漏、去掉范围围栏、到上限自动发、丢 key、缺受理身份 | 正常录音/取消/失败保留；真实 Node/Multer/HMAC 两跳转发字节与字段通过 |
| R4 交互与竞态 | 真实 React 重试曾误报 uncertain、忙碌重试曾丢 Blob；原 runtime_session/API 隔离测试也分别失败 | 修复后真实 AgentPanel/Controller 集成与 API 事务围栏通过；部分多文件受理回执不再声称全未受理 |
| R6 | 初始化 baseline 与多窗口合并错误、关闭时异步通知曾失败；去掉 thinking/commentary、确认未来版本、旧窗口覆盖阅读等七个变异均失败 | 24 个专属策略/存储/hook/真实 Controller 场景通过；前后台、回到最新、1030 条压力和截断正文验证 |
| R6 真实 DOM | 编译副本改为确认所有消息，80 项显示窗口外的 20 项被错误清零，测试失败 | 只捕获实际 visibleMessages 后通过；真正 RAF 确认不会读掉 bodyTruncated 隐藏部分 |

此外，文字/纯附件的本地真实 HTTP 延迟接受场景各自验证 final 先到不复活 typing；删除该围栏的临时编译变异导致两项失败。缺请求编号和多附件多请求订阅均由实际 Controller 验证。

八条不含正文的实际候选模块状态迁移已保存在 R3_TRACE.json，覆盖两种 terminal/final 到达顺序。

试运行中的配置问题已单独处理：原 pipeline 测试替身不接受新的 optional metadata 形参，使 11 个直接消费者失败；仅更新替身签名，真实 Handoff/SQLite 持久化用例继续覆盖产品边界，没有给产品添加宽泛 TypeError 兼容回退。原整页 smoke 的 POST fixture 没有 request/Session/终态关联；按实际新契约补全合成数据，保留原用户行为断言。

## 浏览器、格式与现场证据

独立 R1/R2 无头 Chromium 场景为 390/1440 宽度 × Dark/Bright/CLI，共 6 组通过。渲染的是实际 ChatTranscript 与仓库 CSS；两种代码入口分别验证横向滚到最右端、固定工具栏、垂直聊天滚动不变、文档不横向溢出，以及完整字符串复制。剪贴板为观察/拒绝 stub；不是用户真实浏览器粘贴。合成截图未包含用户数据。

真实解码器实验生成 0.8 秒测试信号：WebM/Opus 与 Ogg/Opus 各得到 12,800 个 16kHz 样本，M4A/AAC 得到 13,003 个样本。实验使用旧 Python 3.10 环境的 faster-whisper/PyAV；当前生产 Worker Python 3.12 缺该依赖。没有做语音识别模型推理，不能声称“生产转写成功”。

只读生产调查核对了 Workbench→Remote 的实际连接、103 项命令目录、live transcript 的 ts 字段以及现有任务的 activity 缺失公开投影字段。没有给运行系统注入新的模型测试请求。源码接线修复的证据来自真实候选 Functions callback、API 路由和状态 owner；生产采用仍单列。

## 未验证事项

| 项目 | 状态与解除方式 |
|---|---|
| iPhone Safari/PWA、真实触屏/权限/键盘/Clipboard | 未验证；由用户参与指定设备上的短流程 |
| Windows Electron 原生麦克风/桌面集成 | 未验证；无桌面接管操作 |
| 真浏览器多窗口 IndexedDB/UI | 浏览器设备实机未验证；事务与跨窗口合并、Controller/可见性已有隔离证据 |
| 当前 Worker 完整 STT→模型→终端 | 未验证且依赖缺失；先按既有依赖/模型配置完成受控环境准备 |
| 候选 shared/Worker 代际采用 | 未执行；用户本轮禁止自动生产重启 |
| Workbench 生产采用、Cloudflare 入口 | 未执行；保留原配置与鉴权，另行指定采用窗口 |

没有把这些未验证项写成 pass，也没有把入队、提交、构建或截图当成终端送达。后续操作与回滚见 LOCAL_ADOPTION。

## 后续验证：HASHI1 / Arale 命令与问答的刷新顺序

用户 21:23 AEST 的实际观察触发这次补修。只读运行核查见 INVESTIGATION；测试仍全部使用合成正文和隔离状态。

- 红证据：旧 `5bf22ee` 的实际 normalizer/merge/preview 路径丢弃六位小数 `ts`，问答排到命令前，预览停在命令。候选 `e7f1ec2` 增量接收已正确，但新增三组快照行为测试最初全部失败；覆盖命令穿插、无身份/稳定身份、未知时间和时钟回退。重复活动版本与跨明确会话的乐观确认也分别核实了修前失败。
- 实际页面红证据：增强原 `scripts/chat_experience_smoke.mjs`，在已构建的修前候选 App 中输入 `/think on`、发送合成问题、接收 ts-only 问答，再点击 Settings → Refresh。增量顺序断言通过，刷新后的问题位于命令回复之前，顺序断言失败（进程 exit 1）。此前十个原 Dark 场景通过。
- 修复：围绕已知源消息与发送确认位置插回本地块，保持源顺序及本地命令/活动的相对次序；没有恢复全局时间排序。无身份且缺可信时间时不伪造精确位置或消息身份。

| 本次实际命令 | 结果 | 范围 |
|---|---|---|
| `npm run test:ui-policy` | 335 passed，0 failed/skip，7.59 秒 | 快照合并、预览、菜单、活动及实际 Controller/Unread 消费者在内的现有前端检查 |
| `npm run build` | 通过 | 新候选 App 构建；保留既有大 chunk 提示 |
| `node scripts/chat_experience_smoke.mjs` | 34 个场景通过，exit 0 | 原三主题/手机/桌面场景，加每种主题的命令→ts-only 问答→全量刷新；与红态相同的真实 App 流程 |
| `git diff --check` | 通过 | 本次候选变更 |
| `python3 scripts/check_protected_core_changes.py` | 通过 | HASHI 候选 Core 保护检查；本次无 HASHI 产品源码改动 |

上表为补修后的实际结果，不与前轮计数相加。Node proxy 与 HASHI Functions 没有新增修改，本次没有重跑其已通过的全部测试。三主题、布局、会话列表排序、动态菜单和阅读位置的原浏览器断言继续通过。生产版本、真实设备和实际运行采用仍未验收；浏览器脚本中的命令（包括原重启确认测试）全部由合成 HTTP 拦截，不调用生产 HASHI。

## 后续验证：零未读与不完整数量分开

针对 21:52 AEST 的用户纠正，在候选 `63c63e4` 上先增强既有测试：实际 Controller 接收 `request_discovery_complete: false` 的合成快照；没有新消息时不应显示 badge 或 `is-unread`，应保留中性说明。随后通过真实 activity polling 接收 thinking/commentary，验证 `1+`、`2+` 与前台呈现后清除；显示窗口外内容仍保持未读。hook 场景补上读完后的再次刷新、存储失败和缺少 canonical Session；没有以测试替身切换函数取代实际 owner。

红态命令：`node --test src/features/chat-mode/unreadPolicy.test.js src/features/chat-mode/useConversationUnread.test.js src/features/chat-mode/unreadControllerIntegration.test.js`。18 项中 14 passed、4 failed、0 skipped：策略、真实 Controller/ChatMode、刷新恢复、存储失败分别在已知 count=0 时仍得到 `+`，不是预期空 badge。

修复后 focused 命令：`node --test src/features/chat-mode/unreadPolicy.test.js src/features/chat-mode/unreadStorage.test.js src/features/chat-mode/useConversationUnread.test.js src/features/chat-mode/unreadControllerIntegration.test.js`。24 passed、0 failed/skipped，约 4.16 秒。包含真实 React 读后确认、thinking/commentary、后台与历史窗口、元数据恢复/跨窗口事务、存储故障和正文回收边界。由于测试现在从已有缺口开始，正文回收阶段等待真实终态和实际保留量，不再要求后续缺口覆盖先前的缺口原因。

这批结果只覆盖未读标记补修的候选模块。构建、整页三主题检查与 HASHI1/Workbench 运行采用由主控汇总另记；本分工没有运行服务重启、向生产请求模型回复或控制用户桌面。


## 追加验证：只替换 Agent 的聊天读取通道

真实隔离 Node server + HTTP + HMAC 回归在修前返回旧 transcript，
`session_id` 缺失，断言失败；修后通过同一个真实 HTTP 路由取得 Worker
投影中的 Session、message_ref、最近请求和增量游标。该流程同时验证
旧 Worker 降级读取、权限拒绝不降级、非法游标不上游、旧能力缓存、
新 Worker 代际立即重探，以及连接变化后拒绝晚到结果。

`node --test server/chat_projection_proxy.test.js server/command_ui_proxy.test.js server/hashi_connections.test.js`：18 passed，0 failed/skip。
该证据尚不代表生产 Worker 采用；后续单独记录。


## 本轮最终验证与实际采用（22:14 AEST）

| 验证 | 实际结果 | 证明范围 |
|---|---|---|
| `npm run test:ui-policy` | 335 passed，0 failed/skip | 新零未读规则与现有UI消费者 |
| `npm run test:server` | 379 passed，0 failed/skip | 新真实HTTP/HMAC Worker读取通道及现有服务端 |
| `npm run build` | 通过 | 新Workbench构建 |
| `node scripts/chat_experience_smoke.mjs` | 34场景通过 | 三主题、排序、刷新、滚动等实际App；合成API |
| HASHI1集成后的原9个受影响模块 | 206 passed，0 failed/skip，20.51秒 | 保留原delivery_route并加入本次聊天/语音边界 |
| `python3 -m pytest -q tests/test_chat_projection_transport.py tests/test_chat_connector_projection.py tests/test_command_interaction_transport.py tests/test_session_api.py tests/test_slash_command_audit.py` | 101 passed，0 failed/skip，19.89秒 | 新Worker读取与直接消费者 |
| `python3 -m pytest -q`（独立basetemp） | 667 passed，0 failed/skip，76.09秒 | HASHI1当前分支的确定性Core兼容性检查 |
| 真实解释器隔离Functions资格探针 | 通过，376模块 | 与运行中的Core/依赖指纹一致；无模型激活 |
| 两次独立复核 | 通过 | 未读、Node鉴权/连接围栏；Worker接线/会话归属/原delivery_route保全 |

资格探针与实际采用代际的摘要不同，已查明：生产目录含223项既有ignored资源和1项既有可执行位差异，隔离Git worktree没有它们。所有376个Python模块字节、两边共有的资源字节均一致。实际采用 `c799eabb` 的manifest逐一匹配生产源码，溯源提交为 `6c856c52`；没有复制或改写这些本地资源。

实际操作前立即确认HASHI1全部18个Agent无正在生成、排队、迁移、活跃Run或后台任务；没有delayed message，未来30分钟无启用计划任务到期。只提交一次 `arale /reboot min`，receipt为succeeded/committed、targets=[arale]。Core、shared和其余17个Worker未改变。

唯一HChat测试 `wb-chat-20260912`：实际Run完成；32活动事件中26个公开thinking片段被当前前端合并成1个thinking消息块，commentary及最终问答身份有效。实际鉴权数据经过当前未读owner得到4条可见未读消息；确认该批消息后为0且badge为空，历史不完整提示不会制造红点。这里使用隔离内存阅读账本，没有修改用户浏览器的阅读状态。

SessionStore的精确 `assistant.delivery.outcome` 为 `delivered` / `telegram`（22:12:06 AEST）；不以入队或模型完成代替送达证据。用户自己的浏览器画面、真实设备和语音仍未验。Core guard（工作区及本次基线）和whitespace检查通过，无GitHub推送。
