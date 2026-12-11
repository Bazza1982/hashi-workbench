# HASHI3 与 Workbench 非生产验收标准

状态：现行验收政策，版本 1，2026-10-14。
功能归属：PAO 拥有 Run、停止、持久化与验收协调；Frontend Connector 与
Workbench 拥有传输、交互和页面呈现。工程位置：开发测试与发布治理，
不进入运行时或受保护 Core。

本文件是 HASHI3 与 Workbench 联合验收的唯一共享标准。
必过操作清单见 [非生产验收清单](acceptance/hashi3_workbench_non_production.json)。
HASHI 的测试分层、Core 保护、权限及运行代际仍由其现行
`docs/TESTING_POLICY.md`、`docs/HASHI_FRONTEND_LIVE_ACCEPTANCE.md`、
`ARCHITECTURE.md` 和 `AGENTS.md` 管理。本标准补足跨产品验收，不替代它们。

## 1. 本次错误与需要改变的判断

2026-10-14 的真实故障：停止已中断受测 Agent 的后台执行，Worker 空闲、队列为零，
但同一前台请求的持久化 Run 和活动接口仍报告 running，
Workbench 刷新后再次显示执行中。之后的心跳是另一个新请求。

复核的遗漏是：检查任务取消和资源清理，却没有沿着取消异常路径核对
Run 的最终保存、活动接口和刷新后的页面；局部检查被用作完整放行依据。
既有规范已经要求真实行为证据，落实和放行判断仍然失效。

必须改变的验收终点是：**用户操作 → 实际执行 → 权威状态保存 →
接口投影 → 页面呈现 → 刷新/重新进入 → 后续可用性**。
上述任一环节未验证，不能宣布该用户场景验收通过。
测试数量、绿色检查、空队列、停止回执和截图都不能单独证明整条链路。

本标准建立、问题修复和实机验收是不同事实。
已知停止缺陷在新的确定版本完成红/绿证明及 HASHI3 真实页面验收前，
仍属于发布阻断项。

## 2. 环境、授权与冻结版本

开始验收前必须保存一份脱敏的 candidate.json，至少包含：

| 字段组 | 必须记录并核对的事实 |
|---|---|
| 范围 | 任务、变更行为、测试者、复核者、现行清单版本与内容指纹 |
| HASHI | 已批准的 checkout、实际分支、完整提交及文件树、干净状态、instance_id=HASHI3 |
| Workbench | 已批准的 checkout、实际分支、完整提交及文件树、依赖锁文件、构建产物身份 |
| 实际加载 | 受测 Worker/相关共享 Function 的加载回执；浏览器实际取得的构建资产身份 |
| 目标 | 经既有认证确认的 HASHI3 连接、测试 Agent、Session、Run、request_id |
| 操作 | 本轮获准的真实操作、触发入口、清理范围、期限及观察时间窗 |
| 初始状态 | 两仓库状态、Core 源码与 PID、原有任务和测试资源清单 |

硬性前提：

1. 使用 HASHI3 和独立的 Workbench 测试入口、配置及浏览器资料。
   不在生产 Workbench 的共享连接选择上试验，不以 HASHI4 承担故障注入。
   仅靠目录名称、URL 标签或下拉框文字不能确认实际实例。
2. 新分支、额外工作树、切换施工位置、生产修改和重启必须遵循用户现行规则。
   一个 checkout 同时只允许一个写入者；发现未知变化先查明并保全。
3. 运行目录、端口、凭据和 Agent 来自批准配置，不复制生产密钥、数据库、
   会话、记忆或运行数据。测试只创建可识别、有限且可清理的测试资源。
4. 准备并提交确定候选版本后才开始正式 live run；两个仓库都没有未提交变化。
   源码提交、构建完成和实际加载分别证明。未加载候选版本就记 blocked。
5. 测试期间源码、清单、构建和目标身份保持冻结。发生变化即结束本轮；
   修复后建立新基线、重跑受影响行为，不能把不同候选证据拼成一次通过。
6. 本标准和工具不授予运行操作权限。未获准的生命周期或真实设备操作记
   blocked，仅暂停相关步骤；不通过重启、换实例或改规则消除失败。
7. HASHI 和 Workbench 属于不同仓库，验收冻结的是一对版本。
   不要求两个仓库互相使用同一个提交编号。

## 3. 分层验收与放行条件

| 层 | 必须证明什么 | 哪些结果不足以替代 |
|---|---|---|
| 源码复核 | 用户行为与契约一致，正常及异常退出都有唯一收尾，保存失败和重复/晚到回调被处理 | 只看最近补丁或开发者结论 |
| 缺陷回归 | 同一行为测试在缺陷版本失败，在候选版本通过，断言最终状态、恢复和资源边界 | 新测试直接绿色、修改期望让错误通过 |
| 组件与消费方 | 真实生命周期、真实临时持久化存储、接口和页面状态策略一致 | mock 掉取消、持久化或结束通知，只断言调用次数 |
| 受影响回归 | 保留两边已有正确行为，运行所属模块及直接消费方；共享运行边界执行既有 Core gate | 未明确范围的“全部测试通过” |
| 非生产实机 | 真实 Workbench 操作连接确切 HASHI3，逐项记录清单结果 | 直接 API 调用、模拟组件或自动截图冒充真实交互 |
| 版本与独立复核 | 两版本及加载资产未变，证据匹配，失败已闭环，复核结论没有扩大 | 同名分支、功能等价、实现者自称独立复核 |

- 正式产品发布还执行 HASHI 现行 release-candidate offline product suite；
  文档和声明式清单变化只做匹配的静态/工具校验，不借此运行产品验收。
- 外部 Provider 可在确定性回归中替换成受控 fixture，但真实取消路径、
  SessionStore、状态读取与实际渲染必须经过产品实现。
  受影响的真实 Engine/Provider 路径仍需单独 canary，不能用其他 Engine 代替。
- 仅使用临时数据库重新打开即可证明落盘；不把调用写入函数当作落盘证据。
  live 验收用支持的只读接口或脱敏快照核对权威记录，不手改数据库。
- 依赖失败、缺少授权、无法确认实例、没有真实加载或证据不足均记 blocked。
  它们不得被计入 pass 或用另一个场景的证据抵消。

## 4. 必过操作清单

下列 12 项对应版本化 JSON。每一项都必须通过；
功能专项额外项在候选冻结前加入清单，不能验收中途降低要求。

| ID | 真实操作 | 必须满足的最终结果 |
|---|---|---|
| candidate_identity | 确认 HASHI3、两源码版本和实际加载；保存基线 | 目标、版本与加载回执一致，两个工作树干净 |
| deployment_page | 对实际部署 URL 运行 Workbench 部署门并检查真实页面 | 服务与 UI 为同一干净提交；目标认证正确；浏览器无渲染错误；聊天、窄屏、刷新及 LAN HTTP 兼容场景通过 |
| regression_evidence | 复核缺陷红/绿、所属模块和直接消费方结果 | 错误会被测试抓到；所测候选、命令和范围可复核 |
| normal_completion | 发起有限任务，等其自然结束、刷新，再发新请求 | final 只出现一次；权威记录 completed；页面空闲；新请求可用 |
| agent_stop_terminal | 在前台真实运行时通过 /stop 入口停止 | 同一 request_id 保存 stopped；执行已结束；接口和页面结束；刷新/重进仍结束 |
| cancel_scope | 两 Session 和另一个 Agent 同时有可识别测试请求，取消其中一项 | 单 Run 取消只影响目标；Agent-wide /stop 与单 Run 取消的范围分别正确 |
| stop_owned_work | 停止前台、脱离前台任务、受管进程及其待处理工作 | 原范围内任务结束、延迟清除、旧回调不复活；周期定义保持批准语义 |
| failure_terminal | 在受控非生产边界制造开始前错误及执行中错误 | 失败写入权威记录、页面结束且说明原因，下一请求可用，无未经批准重放 |
| refresh_reentry | 在运行/完成/失败/停止时刷新、切换 Session 并返回 | 状态与同一 Run 一致，历史不丢失、不串 Session、不复活旧转圈 |
| reconnect_ordering | 中断并恢复独立测试前端连接，核对延迟与乱序事件 | 最终状态优先；旧事件不能回退；final 不重复；未发送草稿保留 |
| frontend_usability | 桌面与窄屏操作状态、停止和错误入口 | 重要状态可见、可读、可操作；键盘可用，变更文字覆盖既有语言集 |
| cleanup_invariants | 清理本轮创建的资源并核对源与 Core | 测试进程/队列已收尾；原有任务数据保留；两版本与 Core 未被擅改 |
| release_review | 按两个确切版本独立复核以上证据 | 每个必过项已通过，无已知未解决问题；批准范围与报告吻合 |

每项 PASS 需要三类相互对应的事实：

- **运行事实**：实际动作、目标身份、request_id、受理与结束时间，
  必要时进程/任务状态；
- **权威记录**：重新读取的 durable Run、终态接口和有关保存状态；
- **页面事实**：真实页面截图/交互观察，包括刷新后或重进后的结果。

同一 request_id 必须贯穿证据；观察另一个 Agent 空闲不能证明目标已停止。
API 显示 running 而页面隐藏转圈，或 Worker 空闲而 Run 仍 running，均为失败。
截图能证明呈现，不能单独证明过程已终止或保存已完成。

部署页面项必须运行 Workbench 仓库的 `npm run verify:deployment`，并明确传入
实际访问 URL、完整候选提交和预期认证实例。该入口会核对构建身份、目标认证、
浏览器 `pageerror`/console error、聊天界面、390px 窄屏、刷新，以及移除
`crypto.randomUUID` 后的 LAN HTTP 兼容加载。服务/任务为 running、端口监听或
HTTP 200 只能作为前置事实；验收命令失败、未运行或目标不明时，本项记 blocked，
不得报告部署完成。

## 5. 停止与竞态专项

停止变更至少覆盖以下不同阶段，不能只停一个延迟任务：

1. 已受理未开始、等待执行额度、正在准备输入；
2. Provider 正在运行，前台执行任务与生成子任务同时被取消；
3. 已脱离前台但后台尚未结束；
4. 受管进程处于启动中或已运行，完整 job 集合超过单页；
5. 最终结果尚未提交、正在提交、已经提交；
6. 队列、延迟、心跳/cron/nudge 的现行批准范围；
7. 旧完成回调、重复停止、停止后合法的新请求；
8. 多 Session、不同 Agent、前端断连及停止后的重新读取。

必须断言：

- 成功确认停止时，同一 Run 已保存 stopped，终态接口可读，busy/活动槽释放；
  用户停止不会被误报成 Provider 故障。
- 取消前台任务的异常处理和 finally 清理仍完成必要的结束通知；
  cleanup 执行过不等于 Run 已终结。
- 最终结果已经提交时，按现行契约明确说明停止未获受理，
  不能同时宣称成功停止和完成成功。
- 旧回调不能产生新的成功 final、重开旧请求或擅自恢复一次性任务。
- 周期定义保留不等于被停止的请求恢复。新周期触发必须有新的 request_id；
  原停止请求始终保持终态。心跳无需等待漫长真实周期，采用获准的有界测试定义。
- 检查期间不通过直接修改数据库、强制清理历史或重新启动掩盖悬挂记录。

## 6. 期限、失败、证据与复核

- 冻结候选时为每项记录有限且具体的 deadline 和页面同步窗口，
  取自现有控制/交付契约与轮询周期；缺少时先由复核确定，记 blocked。
  记录从用户操作到受理、从受理到实际收尾、从终态到页面更新三个耗时。
- 超过窗口即记 fail，保留晚到结果，不能延长等待后改写成首次通过。
  既有产品 deadline 不能在验收后放宽以消除失败。
- 保存原始有限输出、测试命令和范围、结果数量、两版本、截图、接口快照、
  脱敏回执以及操作者观察；凭据、私有提示、记忆、真实会话正文不进入 Git。
  执行记录放在已有 ignored evidence/state 目录。
- 每一失败先记录现象、最早证据和可复现步骤。修复回 HASHI3，
  保留能在旧版失败的回归检查；建立新 run，不在旧 run 中修补源码。
- 独立复核者重新核对最危险的取消/失败/保存路径和同一请求的证据，
  不只复述实现者的结果。安排其他 Agent 必须遵循本轮授权；
  未完成独立复核就将 release_review 记 blocked。
- 未测试、blocked、skip、未知和缺证据都不能成为必过项 pass。
  通过比例只能表示已完成项数量，不能替代全部必过项通过。

## 7. 现有工具的执行方法与实际约束

复用 HASHI 的 `scripts/hashi_live_acceptance.py`，不创建第二套状态记录器。
在已确认 HASHI3 的根目录，用其批准的独立开发 Python 环境执行。
`$WorkbenchCheckout`、`$TestWorkbenchUrl`、`$TestAgent` 是操作者根据
本轮批准配置设置的 PowerShell 变量；不得指向生产或包含凭据。

```powershell
.\.venv\Scripts\python.exe .\scripts\hashi_live_acceptance.py --suite "$WorkbenchCheckout\docs\acceptance\hashi3_workbench_non_production.json" validate
.\.venv\Scripts\python.exe .\scripts\hashi_live_acceptance.py --suite "$WorkbenchCheckout\docs\acceptance\hashi3_workbench_non_production.json" start --instance-id HASHI3 --agent $TestAgent --client-label Workbench --client-url $TestWorkbenchUrl
.\.venv\Scripts\python.exe .\scripts\hashi_live_acceptance.py --suite "$WorkbenchCheckout\docs\acceptance\hashi3_workbench_non_production.json" guide --item agent_stop_terminal
```

保存 start 输出的 run 目录为 `$AcceptanceRun`。逐项使用
`guide --item <ID>`、`record --run $AcceptanceRun --item <ID> --status <结果>`，
附上 JSON 定义要求的文件类型与观察。对比 Core/源码需用已有
`snapshot` 与 `compare --expect-core-pid same`，不手写“比较通过”。

```powershell
.\.venv\Scripts\python.exe .\scripts\hashi_live_acceptance.py finish --run $AcceptanceRun
```

实际已经具备的工具约束：

- record 拒绝依赖未通过、证据数量不足或失败的 comparison 被标为 pass；
- finish 对任何必过项未通过、HASHI 提交/工作树或 Core 指纹变化返回非零；
- 运行清单被冻结、证据文件被复制并计算指纹，保留状态与报告。

工具约束的边界必须说明：

- 工具检查证据类型、数量和比较结果，**不自动证明截图/回执内容真实**，
  也不自动验证 Workbench checkout/构建变化；这些由对应必过项和独立复核补足。
- start 的 instance-id 是输入参数；它不能替代经认证的实际目标确认。
- 这是必须执行的验收门槛，**尚未接入所有 PR、发布脚本或 Agent 工具的
  不可绕过拦截**。未接入的发布入口仍须先审查本清单的完成证据；
  不能把本文件、AGENTS 提醒或一次 validate 成功称为“硬拦截已全面启用”。
- 本轮只制定并校验标准，不触发真实产品操作，不代表现存停止缺陷已修复。

## 8. 发布与结果汇报

放行采用 AND：正确版本 + 所属回归 + 必过实机场景 + 最终不变量 +
独立复核全部成立。任一条件为 false 或 unknown 即不放行。
仅生产部署后正常不能追认之前非生产验收通过。

报告逐项区分：本地已提交、GitHub 已收到、非生产实际加载、
离线检查、非生产实机、生产源码同步、生产服务/页面加载、用户实测。
“用户实测通过”只由用户实际观察提供，自动化和操作者检查不能代替。

生产只完整采用同一已验证版本，保留实例私有配置和运行数据；
禁止挑选提交、复制补丁、生产独立开发提交、硬重置或强推。
发布完成时核对同一仓库的 HASHI3、HASHI4 与 GitHub main 完整一致；
Workbench 在自己的仓库内核对。新分支/工作树和生命周期操作的授权
仍按用户规则处理，平台要求不自动构成授权。

当前结论记录为：“标准版本 1 已建立；工具/清单校验结果另附；
产品验收与发布状态按实际证据记录。”不得写成“所有功能验收通过”。
