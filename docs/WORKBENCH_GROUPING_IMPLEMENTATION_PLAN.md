# Workbench v2 分组实施计划：现在实现 Agent 分组，未来容纳人类队友

- 状态：历史施工设计；基础分组已实现，2026-11-02 成员身份补正见 3.3；合并、运行采用与用户实机验收分别记录。
- 日期：2026-09-19。
- 代码审阅基线：`c63b86e61055cd6189806b642de27f1763e6ec03`。
- 配套概念：[WORKBENCH_ROSTER_CONCEPT.md](WORKBENCH_ROSTER_CONCEPT.md)。
- 2026-09-19 的首次 GitHub 交付仅为两份文档；后续基础分组与本轮生命周期修复已有源码，人类聊天仍不在本期范围。

## 0. 给本地 Agent 的第一条指令

**先核对，不自动开工。** 先读根目录 `AGENTS.md` 和两份设计文档，再将本计划与本地工作区及最新 `origin/main` 对照，报告差异、风险及需要修正的方案。收到后续实施授权后，才执行下面的施工步骤。

不要覆盖本地未提交工作；不要为了运行测试重启用户正在使用的 Workbench / HASHI；不要操作真实 Agent、聊天历史、广播组或用户连接配置。

本计划只开发：列队分组、两个视图共享编排、服务端持久化、相应测试。以下全部不在本期：人类账号、外部聊天 adapter、Teams / QQ / Matrix 接通、Workbench peer、群聊、组织图、权限系统、跨 HASHI 实例聚合、运行时改造。

## 1. 已固定的产品行为

| 项目 | 实施规则 |
|---|---|
| 管理入口 | 列队 AgentRegistry 顶部工具栏在“+ 智能体”旁显示“管理分组”；创建 / 改名 / 删除、组排序、成员归组及组内排序均在此完成 |
| 编辑方式 | 使用独立编辑界面及独立 draft；保存 / 取消；保存成功后两个视图采用同一份 committed layout |
| 聊天入口 | 只展示分组、展开 / 收起、未读汇总；不显示管理入口，也不维护第二份组数据 |
| 层级与归属 | 单层组；每位成员最多一个自定义组；“未分组”是固定最后的派生区，不允许重命名 / 删除 |
| 顺序 | groups 数组固定分组顺序，member_ids 固定归属及列队管理顺序，不另设 rank；聊天中每个组内仍按真实消息 / 草稿活动动态排序，活动不能把成员移出原组或改变组顺序 |
| 无分组兼容 | `groups.length === 0` 时走原排序 / 分页路径；不新增总开关；删掉最后一组后恢复旧行为 |
| 新成员 | 保留现有位置；新发现成员追加到未分组的派生尾部；不每次轮询落盘 |
| 批量选择 | 编辑器的选择与原 selected / panelOrder 分离；允许超过 9 项和停用的 Agent |
| 删除组 | 其成员按原顺序追加至未分组；不发任何 Agent 删除 / 停用 / 重启 / 会话操作 |
| 数量展示 | 所有组标题都可达；每组可沿用 12 项的“显示更多”，不能全局先截 12 项再分组 |
| 搜索 / 筛选 | 不删除隐藏成员的关系；搜索时可临时展开匹配组，清除搜索恢复本地折叠偏好 |
| 未读 | 从现有 unreadByAgent 投影汇总，不建立第二套已读水位，不因分组点击确认已读 |
| 布局 | 不移动主聊天、可选右侧区、输入区和底部状态区；不改 Simple |
| 多设备 | 同一 Workbench 服务端 / state-dir 共享编排；不同安装之间不声称自动同步 |

查询非空或状态筛选生效时，编辑器禁止调整顺序，仍可将选中成员拖到目标组。成员和分组共用六点手柄，支持鼠标、触摸和键盘操作。聚焦手柄后按空格抓取或放下，上下键选择相邻行，左键从成员进入分组列表，右键返回成员，Esc 取消本次移动。

## 2. 最小架构

```text
现有 Agent snapshot（仍是运行数据权威）
                 |
     小型 member reference 投影
                 |
     rosterPolicy + 同一份 layout
           /                 \
    AgentRegistry           ChatMode
    管理及展示               展示
           \                 /
          useRosterLayout（App 中只装配一次）
                 |
      /api/roster/v1/layout（新、本地状态 API）
                 |
      RosterLayoutStore（一个本地 JSON store）
```

不用引入全局状态库、数据库、通用插件框架、事件总线或组织图库。Node store 和 router 可仿照 `chat_unread_store.js` 放在一个文件中。归组纯函数独立，以便测试；不要把逻辑散在两份 JSX 内。

将 hook 装配于 `src/App.jsx`，同时传入 AgentRegistry 和 ChatMode，避免向已经较大的 `useWorkbenchController.js` 增加组织管理职责。新 hook 不接管 Agent lifecycle、transcript、session 或消息发送。

## 3. 数据契约与来源隔离

### 3.1 编排文档

建议 wire shape 如下，示例中的 source-a / member ID 为说明用简写，不是真实连接资料。

```json
{
  "schema_version": 1,
  "scope_id": "source-a",
  "revision": 7,
  "groups": [
    {
      "id": "group-research",
      "name": "研究与写作",
      "member_ids": ["hashi:source-a:lulu", "hashi:source-a:mimi"]
    },
    {
      "id": "group-development",
      "name": "产品开发",
      "member_ids": ["hashi:source-a:nana"]
    }
  ],
  "ungrouped_member_ids": ["hashi:source-a:rain"]
}
```

规则：

- group.id 创建后稳定，不使用组名作为 ID；改名不影响归属或折叠状态。
- 同一 member ID 在整个 layout 中最多出现一次，包括未分组数组；重复引用拒绝保存，而不是悄悄去重后丢失用户意图。
- 数组顺序是唯一顺序源；不同时维护 group.order、member.rank、另一个 groupId 字段。
- 文档不包含 model、backend、workspace、session、token、正文、未读水位或运行状态。
- 缺失成员引用保留；短暂断线、过滤、未启用或一次空 snapshot 不能自动清空关系。
- 某成员确实被删除后，可在编辑器中显式移除失效引用；第一版不做后台自动垃圾回收。悬空引用不能生成伪 AgentPanel 或触发请求。
- 新发现且未记录的成员在投影时追加到未分组；只有用户保存时才将需要固定的位置写入文档。

持久化文件建议为 `${stateDir}/roster-layouts.json`，外层形状为 `{schema_version: 1, layouts: {scope_id: layout}}`。同一个 store 保存多个来源作用域，不能用一个全局 agent.id map 混合连接。

### 3.2 当前来源作用域的持久选择（2026-09-22 修订）

现有连接记录并不统一提供独立于地址的已认证全局主体 ID；`connection.id` 仍然不是跨部署的全球身份。但在同一个 Workbench 配置内，它是由服务端注册表管理的持久显示身份，而 `remote_url` 只是可能在 LAN、loopback 或自动发现地址之间变化的传输路由。列队编排因此以连接 ID 保持稳定，不再把可变地址写入持久作用域：

```text
scope_id = "roster-" + SHA256(JSON.stringify([
  "hashi-remote-v2",
  serverResolvedConnection.id
]))
```

该值由服务端依据现有连接注册表计算，不接受浏览器指定文件名、任意 URL 或任意 scope。scope hash 是 Workbench 内的隔离键，不是凭证、角色或新权限域；修改连接 ID 仍然会产生新作用域。

请求继续沿用现有 `X-Workbench-Connection-Id` 和 `X-Workbench-Connection-Scope` 的连接一致性约定；后者使用 endpoint 的 `fingerprintText`，只作为单次请求的路由变化栅栏，不参与持久作用域。它不是密码学认证，也不能与上述存储 scope 的 SHA-256 混淆。

服务端捕获请求的连接上下文，与客户端预期匹配后再读取 / 写入该 scope；不能在一次请求的中途重新读取“当前连接”而将数据写到别处。写入提交前再次检查连接 ID 与 endpoint fingerprint 仍匹配；GET / PUT 返回解析后的 scope_id。地址在请求中途改变时仍以 409 拒绝该次操作，但下一次请求会回到同一个持久编排。

为兼容已经保存的 v1 数据，第一次读取新作用域时，只检查“当前连接 ID + 当前规范化 endpoint”对应的精确旧作用域。若新作用域尚不存在而该旧记录存在，服务端会原子复制并把成员引用改写到 v2 作用域，同时保留旧记录用于回滚和审计。不会扫描其他地址、按显示名猜测或合并多个旧作用域；新作用域一旦存在便始终优先。

第一版持久化分组以有明确 V2 connection + endpoint 上下文为前提。纯 legacy direct 模式若无法提供同等级的来源识别，显示“该连接暂不支持保存分组”，保留原聊天 / 列队能力，不能偷偷放入 default 共享桶。保留 `BRIDGE_U_API` 直连路径；Workbench 自有配置统一使用 `HASHI_WORKBENCH_*`。实施者如发现最新代码已提供可靠 legacy 来源上下文，应先修订这项范围决定，而不是自行扩大工程。

### 3.3 成员引用是通用的，不迁移运行索引

建议新增 `makeRosterMemberId(adapterId, sourceId, subjectId)`：每个部分独立进行 URI 编码，再用固定分隔符组合；不要直接用不转义的字符串拼接，避免包含冒号等字符时碰撞。UI / server 使用同一 shared helper。

```js
// 结构示意；完整实现需补上长度、类型和空值校验。
const memberId = [adapterId, sourceId, subjectId]
  .map(part => encodeURIComponent(part))
  .join(':');
```

当前仅投影 `adapterId = 'hashi'` 的记录，维护 `memberId -> originalAgent` 的临时映射；现有 `stateMap[agent.id]`、`sessions[agent.id]`、草稿和未读都保持原键。

2026-11-02 补正：Agent 的 subject 使用公开创建身份
`@lifecycle/<agent_lifecycle_id>`，不能只用可复用的 Agent 名称。
schema 1 的三段编码与服务端 CAS 均保留。旧的名称引用不作猜测迁移，
缺少证据的当前身份不写入分组，原布局保留为待核实关系。
完整行为与旧数据处理见
[名册概念中的生命周期补正](WORKBENCH_ROSTER_CONCEPT.md#agent-生命周期与人数补正2026-11-02)。
控制面板通过「智能体」统一进入名册、详情和单个智能体管理。「分组」在面板内打开编辑器。
分组显示和全局排序都能按当前分组名搜索成员。关闭管理抽屉后保留正在查看的智能体。
「已启用」沿用原状态条件。「在聊天列表中显示停用的智能体」独立于目录状态筛选，两个控件各占一行。
名册的快速调整保留单次保存。分组编辑器允许多选、撤销上一次拖动，只有点击保存才提交草稿。
两种入口均使用原有身份和版本校验。聊天仍复用同一布局。
鼠标和触摸放下时仅命中指针下实际可见的目标，滚动区域裁掉的行不能接收拖放。键盘仍按原有顺序移动。
用户离开分组编辑器后，保存回执不再改变当前页面或清空设置草稿。离线只读时，名册列表、详情与管理中的勾选均禁用。
用 `tests/control_panel_entries_browser.test.mjs` 检查桌面、手机底栏、命令预览和运行时参数布局。
用 `tests/memory_portability_browser.test.mjs` 检查系统设置中的记忆导入导出。

分组核心只处理 memberId，不判断 kind。未来 human adapter 提供成员 ID 后，同一分组结构可使用它；未来多个 endpoint 归并为一个人时，通过受控的身份映射完成，不要求分组理解平台账号。

shared 编排校验器可以测试 synthetic human ID；但当前 API 的来源校验仍只接受本期已支持的来源。不能把“纯函数接受人类 ID”描述为“人类已能接入聊天”。

### 3.4 有界校验

建议初始可配置常量：每 scope 128 组、4096 个成员引用、group 名 80 个 Unicode code points、单 ID 512 字符、请求正文 1 MiB。它们是编排输入 / 内存保护，不是 Agent 运行数量或 9 面板限制；本地 Agent 应用实际 fixture 验证界限足够。

校验 schema major、整数 revision、数组及元素类型、ID 非空 / 长度、唯一性、组名去除首尾空白后非空、来源范围以及正文大小。组名作为文本渲染，不使用 HTML。危险对象键通过 Map 或无原型对象处理。未知高版本文件应报不兼容并只读，不能覆盖为空 v1。

## 4. 本地 API 与持久化

这是本次新增的 Workbench 本地状态接口，不是 HASHI Remote API，也不是未来人类通信 API。

### 4.1 两个操作足够

```text
GET /api/roster/v1/layout
  请求：明确当前连接及 endpoint fingerprint
  返回：当前 scope 的完整编排；不存在时返回 revision=0 的空编排，不写文件

PUT /api/roster/v1/layout
  请求：相同连接上下文 + schema_version + scope_id + expected_revision
        + groups + ungrouped_member_ids
  返回：提交后的完整编排及新 revision
```

PUT 的 body 使用 `expected_revision`，不信任客户端提供一个“新的 revision”。只允许编排字段，不允许修改来源地址、Agent 配置、运行状态或其他 scope。GET 不产生保存，页面刷新不产生 PUT。

状态码建议：400 无效文档；409 revision / connection / scope 冲突；413 超限；503 存储不可用 / 分组能力未就绪。错误返回稳定 error_code，UI 使用翻译文案；保留具体来源错误码，不能全部转换成“无分组”。响应使用 `Cache-Control: no-store`。

### 4.2 并发、保存和失败

单个 Workbench Node 进程是本期支持的写入者。store 的读取最新文件、校验 expected_revision、比较文档、写入及发布必须在同一串行临界区内；不能跨 await 交错覆盖。同 revision 的两个设备同时写，至多一个成功，另一个得到 409。

原子替换参考现有 store 模式：同目录临时文件、完整写入、刷新文件内容、rename 到正式文件、成功后才发布内存状态。真实坏 JSON / I/O 错误必须保留原文件并报错；只有 ENOENT 才代表未初始化。无变化的 PUT 不递增 revision、不重复写盘。

**CAS 加 rename 不等于跨进程锁。** 不允许两个 Node 进程共享同一个写入 state-dir，并宣称此方案安全；本地部署预检必须确认单写者，测试服务必须独立目录。以后需要多进程时再采用经过验证的锁或事务存储，不在本次自行发明锁服务。

遇到网络超时或 rename 后回执失败，客户端不能假定一定没保存；先重新 GET 核对最新 revision 和内容，不自动用新操作反复覆盖。冲突保留编辑草稿，显示服务端版本已变化，要求用户重新加载 / 重新应用；不自动 last-write-wins，不引入 CRDT。

名称、成员和顺序以成功保存的 committed layout 为准。编辑器可以预览 draft，但不能在保存失败后将未保存编排伪装成跨设备已同步状态。

### 4.3 HASHI 共享分组及一次性同步

选择 HASHI 来源后，所有工作台均按实例保存的成员身份读取分组。旧文档只存名称时，
该成员被显示为待核实引用。管理员可移除旧引用并显式分配当前 Agent。
保存共享分组时，使用当前实例文档保留未移除的历史身份，名称冲突或无法保留的引用
会使保存失败。同名新 Agent 的默认未分组位置由界面投影产生，无需占用第二个同名记录。

同步预览对比目标与实际待写入的分组文档，未能转换的成员单独列出。
零变更时不写目标。执行后按目标返回的文档计算实际结果。预览仍绑定连接、方向、
两端的 revision 和待写入内容。

## 5. 共享前端状态与投影

### 5.1 一个 hook、一份 committed layout

`useRosterLayout` 负责 load、save、状态、连接隔离和低频刷新，不负责聊天。建议状态为 idle / loading / ready / saving / stale / error；维护 last-good snapshot 与 scope generation。

App 根据当前连接和现有 agents 构造成员引用，然后将相同 roster 状态传给两个视图。必须保持 ChatMode 原来的连接 key 和保活方式；不要用 layout revision 或 groupId 作为 ChatMode / AgentPanel 的 React key。

跨设备同步采用简单策略：首次进入、重新获得焦点、显式刷新时 GET；列队 / 聊天可见时每 15 秒一个轻量 GET，文档隐藏或 Simple / 其他页面活动时暂停。只装配一个定时器，不按组、按成员或按每次 transcript 更新创建轮询。

响应只能应用于请求捕获的 scope 和 generation；同 scope 只接受不低于当前已知 revision 的快照。A 连接的迟到 GET / PUT、旧刷新或旧保存回应不能覆盖 B，也不能把 revision 8 回退成 7。scope 切换使旧请求失效；编辑草稿只能留在原作用域或被明确取消，不能带到新来源提交。

无网络时可展示 last-good 编排并标记 stale。首次读取失败可退回原平铺列表，但必须同时显示“分组暂不可用”，禁用保存；不得把一次读失败解释成用户删除了全部组。

### 5.2 纯投影算法

建议统一 `projectRosterSections(layout, members, visibility)`，让 registry / chat 各自的数据先以 memberId 建索引，再使用相同的成员位置投影。

1. 无自定义组：返回明确的 legacy 分支，调用原 selector；不要修改 `conversationRows()` 的默认语义。
2. 有组：依 groups 和各 member_ids 生成固定组与成员归属；列队按保存顺序显示，聊天仅在各组内部按已有会话活动顺序显示；保留缺失引用的元数据，不为其生成运行对象。
3. 未分组：先按已保存的 ungrouped_member_ids，再追加未出现的现有成员；追加部分使用稳定 subject ID 次序，避免随 snapshot 或显示名变化抖动。
4. 展示筛选只决定 visibility，不重写 membership。各视图共享完整组顺序和成员归属；列队保留已保存成员相对位置，聊天保留其 recent-first 行在所属组内的相对位置。
5. 组汇总从完整成员集合计算，再单独给出当前可见数；不能只累计每组前 12 行。

编辑器打开时，将当前派生出的未分组顺序纳入 draft。编辑期间到达的新成员不覆盖草稿；显示新增提示，其默认未分组位置仍可推导，保存时不丢弃原有关系。

显示分组内暂缺成员时，用不可聊天的“来源暂不可用”占位或缺失数量提示；不要因为 agent map 没有它就从持久化文档删除。已知停用 Agent 和来源未找到是不同状态。

### 5.3 原分页和排序的处理

原 `AGENT_REGISTRY_PAGE_SIZE = 12` 保留用于 legacy 路径，也可作为每组首屏的数量。新增 grouped selector 不得先调用原 `selectRegistryAgents(...expanded=false)` 得到 12 项再分组。

有组路径需使用全部 registry 数据完成分组，再做每组分页。所有标题都应显示，包括空组；编辑器必须能触及超过 12 / 9 的成员。归组不能被 `selected` 或 `panelOrder` 截断。

`conversationRows()` 继续生产 preview、timestamp、draft 和 recent-first 排序；分组投影只按固定组顺序分区，不能再用 member_ids 覆盖每个组内的 recent-first 顺序，也不能伪造消息显示时间。草稿用独立的活动时间参与有效排序，清除草稿后回落到真实消息时间。没有分组时原行为完全保留。

## 6. UI、搜索、未读与滚动

### 6.1 列队编辑器

在 AgentRegistry 中挂载 `RosterEditor`，独立维护选中的 member IDs，不复用原面板 checkbox handler。提供创建组、改名、删除、成员移动、组 / 成员上下移动及保存 / 取消。批量移动后保留所选成员原相对顺序，并追加到目标组末尾；单项移动可指定插入位置。

可复用仓库已安装的 `@dnd-kit/core` 和 sortable。仅明确拖拽 handle 启动拖动，不将整个 Agent 卡片设为滚动拦截区；提供激活阈值和键盘方式。触屏普通滑动必须滚动列表，不能触发拖拽、点击管理或选择成员。组删除确认文案明确“仅删除分组，成员移至未分组”。

移动成员后不修改已打开的面板集合、WorkspaceGridMode 排序或当前会话。离线 / 停用 Agent 仍可归组；只有其现有运行操作继续遵循原限制。 HASHI 连接中断时，本地分组编辑和已确认身份的成员归组仍可用；身份不明的成员不伪造成已确认身份。

### 6.2 聊天分组与未读

ChatMode 复用原 row 渲染和 handlers，在外层增加标题及 section。展开状态以 `scope + view + group.id` 为键保存在客户端；storage 拒绝时用内存降级。不同设备的折叠偏好不参与共享 PUT。

分组只固定 section 及成员归属：用户新消息、正式助手回复和草稿编辑都只在所属组内上浮；组标题及组间顺序不动。瞬时工具活动、打开会话、状态或名称刷新仍不得推动排序。列队管理视图继续使用保存的 member_ids 顺序。

组未读由现有 numeric count 累加，不能把 `99+` 之类 badge 字符串转数字。已有 unknown、storageError、syncError 状态要在汇总中保留提示；缺少未读证据不伪装成精确 0。默认汇总包括组内被状态筛选隐藏的已知成员，并在存在隐藏成员时提示其数量，避免“有未读但找不到成员”。

折叠 / 展开、删除组、改变归属、显示更多均不得调用 `captureRendered` / `acknowledgeRendered`。只有原聊天正文的真实可见渲染继续触发原读取确认。

### 6.3 搜索

列队原有搜索应覆盖所有组；组名匹配时显示该组中满足现有状态筛选的成员，成员名匹配时显示其所属组。清除搜索恢复用户折叠偏好。

聊天保留现有 `useChatSearch` / SearchPanel / 历史导航。不扩展 HASHI 搜索协议，不因折叠改变后端搜索范围。给联系人类结果提供本地 groupLabel 映射，并在用户明确打开当前成员会话时临时展开所在组；历史结果的只读 / session / generation 边界保持不变。

本期不新增服务端“按组全文搜索”；如果需要按组过滤历史，那是后续明确功能。

### 6.4 防滚动回归

现有 `captureListAnchor` / `restoreListAnchor` 使用 `[data-agent-id]`。增加组标题后必须验证其行为，不能假定包一层 section 就完全无影响。

可为分组列表增加稳定 `data-roster-item-id`（成员 / 标题不同命名空间），通过可选参数或独立小 helper 支持标题锚点，同时保留旧 agent selector 默认行为。锚定成员被折叠时优先锚到它的组标题；不要直接跳到列表顶或最活跃成员。

正文滚动与名单滚动是两个系统。分组 revision 不得触发正文 jump-to-latest，不因新消息 / typing dots 自动展开组，不改变 `useConversationScroll` 中的 frozen reading window 语义。拖拽产生的自动滚动仅在真实拖拽期间发生。

## 7. 文件级施工地图

“新增”是建议文件，不代表当前已经存在。实施前如最新主干已加入同等模块，优先复用并修订计划，不重复造功能。

| 文件 | 动作 | 原因与具体职责 |
|---|---|---|
| `shared/roster_layout_contract.js` | 新增 | schema / limits、scope 输入契约、member ID helper、编排校验；无 React / runtime 依赖 |
| `server/roster_layout_store.js` | 新增 | RosterLayoutStore 与 createRosterLayoutRouter；GET / PUT、CAS、原子保存、错误码；注入来源解析函数 |
| `server/index.js` | 小范围修改 | 挂载本地 roster router；提供现有注册表上下文及日志；放在正确 JSON body-limit / local access 边界，不送入 HASHI proxy |
| `src/features/roster/rosterPolicy.js` | 新增 | 组 / 成员操作、投影、筛选、未读汇总；纯函数和稳定顺序 |
| `src/features/roster/useRosterLayout.js` | 新增 | 服务端载入 / 保存、generation fence、定时刷新及失败状态；不要增加每 Agent 请求 |
| `src/features/roster/RosterEditor.jsx` | 新增 | 列队内的管理界面、draft、独立多选、按钮及 drag handle |
| `src/features/roster/rosterText.js` | 新增 | en / ja / zh-CN / zh-TW 新文案；其他现有语言使用 English fallback，不删除旧翻译 |
| `src/App.jsx` | 修改 | 单次装配 roster hook、member 映射；向两个视图传相同状态和管理导航；保留现有 ChatMode key |
| `src/features/agent-registry/AgentRegistry.jsx` | 修改 | 接入管理入口、按组展示及每组分页；不破坏创建 / 删除 / 停用 / 身份编辑现有功能 |
| `src/features/agent-registry/agentRegistryPolicy.js` | 小范围修改或保留 | 提取可复用筛选条件；legacy selectRegistryAgents 语义保持；不要让已选中排序覆盖 grouped 路径 |
| `src/features/chat-mode/ChatMode.jsx` | 修改 | 分组 section、折叠及未读显示、管理入口；复用原 row 内容 / handlers / 会话保活 |
| `src/features/chat-search/SearchPanel.jsx` | 如需要，小范围修改 | 仅消费本地 groupLabel 映射及展示，不更改搜索请求 / 会话模型 |
| `src/features/chat-panel/conversationScrollPolicy.js`、`useConversationScroll.js` | 有测试支撑的窄修改 | 为名单标题 / 成员提供可选锚点支持；不能顺手重写正文滚动逻辑 |
| `src/design-system/patterns/agent-registry.css`、`chat-mode.css` | 修改 | 组标题、空组、编辑状态、拖拽 handle、折叠；使用现有 design tokens |
| `src/design-system/patterns/mobile-workbench.css` / `adaptive-workbench.css` | 仅必要时 | 处理实际移动端溢出与触摸交互；不重排整体导航 |
| `package.json` | 修改 | 显式将新增测试纳入 test:ui-policy / 测试入口；不新增依赖除非证明现有 dnd-kit 不足 |
| `docs/CHAT_RECENCY.md`、本计划 | 实现之后更新 | 记录“组固定、组内按消息 / 草稿活动排序”的边界、测试证据和限制 |

预计不需要修改：`server/hashi_connections.js` 的认证 / 连接模型、`server/hashi_session_chat.js`、`useWorkbenchController.js` 的执行循环、AgentPanel 的运行控制、HASHI 仓库、Canvas / Minato / Kasumi / Simple 实现。真的需要触及其中某项时，先说明原因和新增回归面，不扩大为全面重构。

`src/main.jsx` 已加载上述 pattern CSS；优先修改现有样式文件，不手改 generated tokens / components 文件。

## 8. 安全、可观察性和性能范围

新增接口留在现有 Workbench 本地访问边界，遵守现有 host / origin / 代理规则；不能为方便手机或未来第三方接入而修改监听地址、开放匿名公网写入或增加新 HASHI role / pairing。浏览器提交的 scope / fingerprint 本身不构成身份认证。

分组不允许跨 scope 写入，不允许提交任意路径，不可接受任意远端 URL。未知 member 引用只作为无执行能力的显示元数据；保存来源检查须拒绝将别的连接成员带入本 scope。具体成员存在性检查要区分“完整权威 snapshot”与“暂不可用”，不能用当前分页或不完整列表清理存档。

复用 `debugLog` / `emitDebugUiEvent`，建议事件：roster.load_started / completed / failed、save_started / completed / failed、revision_conflict、scope_changed、stale_response_ignored、group_reordered、member_moved。记录 scope 摘要、revision、组 / 成员数量、耗时、错误码和关联 ID；默认不记录组名、原始成员账号、endpoint、正文或整个 layout。

100 / 500 个 synthetic 成员应能验证编排投影和交互；不要由此宣称真实 HASHI 多 Agent 的运行性能已通过。组折叠不停止后台执行，也不要求增加每组 / 每成员的 metadata 请求。先测量再决定是否需要虚拟列表，第一版不预先引入。

## 9. 分阶段施工顺序（需另行实施授权）

### G0：基线复核与隔离

确认本地 main 与审阅基线差异、现有未提交改动、根及子目录规则。查找是否已经有 roster / grouping 功能，验证上表路径和接口。检查实际 state-dir、单 Node 写者、legacy / native 连接方式及所有测试的隔离条件。

输出复核报告后，再经授权从最新 main 创建独立功能分支。不要直接把文档示例当生产代码复制。

### G1：数据契约与纯策略

先写 shared validator、member ref 和 rosterPolicy 测试。覆盖纯归组、排序、删除组、未分组、缺失引用、重复 / 超限输入及 synthetic human 引用。此时不改现有运行流程。

### G2：本地存储 / API

完成独立临时目录下的 store、GET / PUT、source fence 和 revision 冲突测试；再挂载 server/index.js。证明请求未触发任何 HASHI upstream 操作。确认坏文件不会被恢复为空白覆盖。

### G3：共享状态与列队 UI

装配一个 hook；接入编辑器、全部组标题、每组分页和独立归组多选。先确保按钮 / 键盘操作完整，再加入可选拖拽。验证旧 panel selection 和 WorkspaceGridMode 不受影响。

### G4：聊天、搜索与滚动

接入相同布局投影、未读汇总、折叠、管理导航和搜索标签。优先跑旧 recency / unread / draft / scroll / search 回归，然后运行分组的真实浏览器测试。

### G5：双客户端与交付

在同一个临时 Workbench 服务下运行两个独立 browser context，证明跨设备可见、冲突拒绝和来源隔离。执行桌面 / 触屏 / 键盘验证，记录实际测试输出与未完成项；之后才能考虑合并。

## 10. 测试矩阵

### 10.1 新增自动测试

| 测试位置（建议） | 必须验证 |
|---|---|
| `shared/roster_layout_contract.test.js` | schema / revision / limits；Unicode 名称；ID 编码碰撞；重复归属；跨来源 / 危险键；未来 human ID 对纯校验器有效 |
| `server/roster_layout_store.test.js` | 空状态 GET 不写；保存及重启恢复；no-op；同 revision 两写一成一败；坏 JSON / 写入失败不丢原状态；不同 scope 隔离；unknown major 禁写 |
| 同文件 router 集成测试 | 400 / 409 / 413 / 503；缺少 / 错误连接上下文；A→B 期间迟到写入；返回作用域；本地边界；无 HASHI 请求 |
| `src/features/roster/rosterPolicy.test.js` | 完整成员 >12 / >9；组 / 成员归属及列队顺序；移动与删除组；未分组补齐；聊天 recency 仅在组内重排；输入不变；失效引用不被误删 |
| `src/features/roster/useRosterLayout.test.js` | 只一次装配；旧 GET / PUT 丢弃；revision 不回退；跨连接草稿隔离；读失败不能写空；409 保留 draft；定时器清理；隐藏页暂停 |
| `src/features/roster/rosterReact.test.js` | 两个视图共享 committed layout；保存 / 取消；独立多选；active AgentPanel 不因归组重挂载；键盘 / 按钮流程；新文案 fallback |
| 现有 scroll / unread / search 测试 | 组标题锚点；收起当前锚成员；typing dots 不拉回；未读汇总不触发 acknowledge；搜索打开折叠成员；历史只读边界不变 |

测试需包含保存超时但已落盘、读取最新版本后发现状态其实已保存的情形；不能把重试当作无条件第二次 PUT。

### 10.2 必须保留的旧断言

基线 `conversationPolicy.test.js` 中这些测试仍然有效：

- `recent conversations sort by original message time, without mutating registry order`：继续覆盖 legacy / 默认 conversationRows；不是应删除的旧规则。
- `outgoing messages promote a chat, transient assistant commentary does not`：继续覆盖最近时间计算；grouped 显示同样在所属组内晋位，不能跨组，也不能伪造 / 停止 recency。
- inactive visibility、草稿、加载失败、真实消息时间、transient activity 排除：全部保留。

同样保留 runtimePolicy 的 9 面板限制、AgentRegistry 删除确认 / 连接 fence、未读按真实可见正文确认、frozen reading window 和 search session / generation 测试。

### 10.3 需要收窄而非粗暴删除的断言

若 UI / smoke 测试断言“所有 ChatMode 永远平铺并按全局 recency 排序”，拆成 legacy 全局排序与 grouped 组内排序两种 fixture。若测试依赖 `rows.map` 的具体源码写法或单一 12 项 DOM 结构，改为行为断言，说明被替代的契约。

`docs/CHAT_RECENCY.md` 关于消息 recency cache 不跨设备的描述仍然正确；新的跨设备能力是 roster layout，不是消息 recency。服务端同步草稿的 `updated_at` 可恢复该草稿活动，但不代表整套消息 recency cache 已升级。

不能批量删掉 scroll、mobile、search、unread、语言或 Simple 测试来使构建通过。既有失败与本次回归分开记录，不能把未通过写成完成。

### 10.4 浏览器 / 双设备脚本

新增 `scripts/roster_grouping_smoke.mjs`（建议）或等效现有测试入口。使用临时 state-dir 和 stub HASHI；浏览器允许访问临时 Workbench origin，拦截 / 拒绝未经批准的其余网络。测试不能直接调用生产 `/reboot`、Agent 删除或控制接口。

至少覆盖：

1. 100 个成员创建 4 组、批量移动 20 个、组 / 列队成员顺序重排、保存、刷新、另一个 browser context 得到相同编排。
2. 两端从相同 revision 编辑，第一端保存成功，第二端冲突且不覆盖第一端。
3. 新用户消息、正式助手回复和草稿只在所属组内动态上浮；typing、身份名称更新、停用、短暂全空 snapshot 不改排序；所有活动都不打乱已保存组结构，缺失引用保留。
4. 两个来源存在同名同 ID Agent，互不归错组；A 的延迟响应在 B 界面无效；地址改变不自动继承旧编排。
5. 滚动中来新消息时组不跳动、名单锚点稳定；折叠组不让正文回到底部；触屏上下滑动不被 drag handle 之外的区域拦截。
6. 搜索命中折叠组内成员、清除搜索恢复折叠、归组不丢输入草稿 / 附件、不确认未读。
7. 保存失败、坏文件、localStorage 拒绝、服务重启、浏览器 reload、删最后一组恢复 legacy。
8. Simple、Canvas、Minato、Kasumi 和原面板选择行为没有因为 roster 入口被重置。

jsdom 不能证明真实触摸与滚动；浏览器模拟触屏也不能代替 iPhone 实机。至少记录 Windows 桌面与 iPhone Safari / 已安装 web app 的手工测试结果，未测平台必须列为未验证。

### 10.5 运行入口

以当前 package.json 的 Node 22 / npm workspace 为基线，先在隔离 checkout 中安装锁定依赖。更新 package.json 时确保新增测试确实进入现有脚本，不只是新增了无人执行的 test 文件。

```text
npm ci
npm run test:server
npm run test:ui-policy
npm run test:search
npm run build
node scripts/roster_grouping_smoke.mjs
```

最后一项是计划新增脚本，当前不存在。第一次复核不得声称已运行。对 scripts 下现有 smoke，实施者先检查其服务启动和 API mock 策略再执行。

测试环境显式设置 `HASHI_WORKBENCH_STATE_DIR` 为全新的系统临时目录；真实状态目录、连接种子及 tokens 不得流入集成测试。需要启动 server/index.js 时，还要检查其他默认状态路径并全部定向临时位置。测试失败不以删除用户 state 作为修复。

## 11. 验收与回滚

合并前必须证明：列队和聊天共享固定组及归属，列队保留手工成员顺序，聊天按消息 / 草稿活动在组内动态排序；大于 9 / 12 的成员可管理；未读、草稿、搜索、正文滚动、原运行控制正常；双客户端冲突不静默覆盖；断线和来源切换不清空编排；人类仅为未来可容纳的数据形状。

功能回滚通过回退功能提交恢复旧 UI；保留独立 roster-layouts.json，不修改 HASHI 配置、transcript、session 或旧偏好。旧版本应忽略新文件。不要用 `git reset --hard` 覆盖用户工作，不删除原 state-dir，不把回滚写成清空所有 localStorage。

本地复核报告至少列出：实际 HEAD、与本基线不同的相关文件、需调整的设计、真实测试结果 / 未测项、是否触及生产状态、代码提交清单。未获得实施授权时，到复核报告为止。

## 12. 本计划最重要的范围约束

**交付一个可用的分组功能，不顺手重造 Workbench。**

本期的人类兼容只体现在通用 member 引用、独立的组织编排和不依赖 Agent 字段的纯函数。不要开发空壳 Teams 设置、假在线人类联系人、人类 Agent runtime、通用消息接收端口或新的账号系统。它们属于配套概念文档中的后续工程，不属于这份施工计划。
