# Workbench Roster：统一队友名册与通信接口概念设计

- 文档状态：概念设计 / 待本地 Agent 对照最新代码复核；不是已实现功能声明。
- 日期：2026-09-19。
- Workbench 审阅基线：`c63b86e61055cd6189806b642de27f1763e6ec03`（审阅时的 `main`）。
- 当前施工范围：仅 Agent 分组，详见 [分组实施计划](WORKBENCH_GROUPING_IMPLEMENTATION_PLAN.md)。
- 后续范围：人类队友、Workbench 间通信、外部聊天适配器；本轮只设计，不开发、不启用接口。

## 确认迁出后的归属收尾（2026-11-04）

只有通过既有 HMAC 验证的来源实例，提供绑定来源、Agent 生命周期及完成时间的
确认迁出事实，才自动结束该来源的分组归属。名单缺失、临时离线、失败、取消或
尚未完成的迁移均不能触发；旧记录证据不足时保留，不能猜测。

退休身份与分组变化在同一次原子保存中提交，增加布局 revision。精确移除该
生命周期及其旧名称引用，保留组 ID、名称、顺序与其他成员。旧编辑的版本冲突
以及把已迁出身份重新写回的提交都拒绝。同名新建的生命周期可显式重新分组；
Move 迁回保留原生命周期，须有当前配置与较晚的完整迁入回执吻合，才允许用户
重新分配，旧归属不会自动恢复。已消费的迁出包持久保存，旧事实重放不抹掉新的
显式分配；再次迁出的新回执仍会结束归属。目的地布局独立，不受来源收尾影响。

无消息内容的 `workbench.roster.changed` 事件通知客户端重新读取当前来源。
来源切换或保存失败不能报告收尾成功；不另建未读、权限或聊天数据的所有者。
本地分组存储损坏或无法读写时，记录 `roster.reconciliation_failed` 警告并保留原数据，
不使已认证且健康的 Agent 名册失效；分组 API 仍明确报告不可用，后续读取重试可信回执。
连接、认证凭据或已验证的来源身份变化仍拒绝旧响应，不能当作可忽略的本地错误。

## 1. 产品方向与本次边界

Workbench 不应永远把“可协作的对象”等同于“由 HASHI 运行的 Agent”。长期目标是一个统一工作台：用户能够组织 Agent，与 Agent 工作，也能够联系人类同事。人类与 Agent 都可以出现在队友名册中，未来还可以出现在组织图中。

本次先实现一个真正可用的能力：在列队模式管理分组，聊天列表使用同一套编排。为未来成员留下正确的数据边界，而不是现在建立完整企业通信系统。

**设计原则：身份、通信渠道、执行后端、显示分组彼此独立。**

- 人类不是 `model = human` 的 Agent；Teams 不是模型 backend。
- 一组成员不是一个群聊，也不是一个广播目标或权限组。
- 接受发送、实际送达、被阅读、收到答复、任务完成，是不同事实。
- 不通过这次设计引入新的模型运行时、自动决策或自主任务调度。
- 保留现有布局：主内容 / 聊天区域、可选右侧信息区、输入区域和底部状态区；分组改变组织方式，不重做布局。
- Simple 模式保持原有简洁入口，不增加组织管理界面。

本轮只提交本文件及配套实施计划。文中未来 API、类型及名称均为设计草案；仓库目前不存在这些人类通信功能。

## 2. 已核对的代码事实

以下路径以本文件顶部的 Workbench commit 为基线；实施前必须重新核对差异。

| 已有位置 | 已确认行为 | 对本设计的约束 |
|---|---|---|
| [`AGENTS.md`](../AGENTS.md)、[`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Workbench 负责呈现、用户编排与观察；HASHI 负责运行；通过现有 Remote shared-token HMAC 访问运行能力 | 不在 Workbench 增设 HASHI 专用角色、权限域或配对机制 |
| [`src/App.jsx`](../src/App.jsx) | 组合 AgentRegistry、ChatMode、WorkspaceGridMode、SimpleLayout；连接变化有渲染边界 | 名册状态可在共同上层装配，不能让两个视图分别保存组织关系 |
| [`agentRegistryPolicy.js`](../src/features/agent-registry/agentRegistryPolicy.js) | 列队按选中状态、运行状态、名称排序；默认展示 12 个 | 手工分组之后不能继续让旧排序覆盖用户编排；分页不能隐藏整个后续组 |
| [`conversationPolicy.js`](../src/features/chat-mode/conversationPolicy.js) | 对话列表按真实对话最近时间排序；消息筛选使用 user / assistant | 保留无分组旧路径；未来聊天作者身份不能只用 LLM role 表达 |
| [`runtimePolicy.js`](../src/features/workbench-runtime/runtimePolicy.js) | 选中面板与顺序解析默认最多 9 项 | 分组成员数量、归组选择与“打开面板”选择必须分开 |
| [`server/hashi_connections.js`](../server/hashi_connections.js) | 连接记录含 id、display_name、remote_url、enabled；有现有 state-dir 解析方式 | 不把显示名或任意 URL 当作身份认证；不假定所有手工 connection id 都是已验证的全局身份 |
| [`server/chat_unread_store.js`](../server/chat_unread_store.js) | 服务端保存未读元数据并提供同步；使用版本和原子 JSON 替换模式 | 可以参考本地状态存储风格，但分组不能套用未读水位的合并规则 |
| [`server/hashi_session_chat.js`](../server/hashi_session_chat.js) | 附件路径依赖 HASHI session、能力检查及幂等发送身份 | 原路径继续保留，不要求人类聊天伪造 HASHI session 或原子 run admission |

补充参考：HASHI 的 [AgentDirectory](https://github.com/Bazza1982/HASHI/blob/main/orchestrator/agent_directory.py) 已有 groups、`@active` 和广播排除成员的解析；[bridge_protocol.py](https://github.com/Bazza1982/HASHI/blob/main/orchestrator/bridge_protocol.py) 使用 `from_agent` / `to_agent` 及请求、回复语义。这些是相邻能力，不是本次要覆盖的 Workbench 名册或通用人类聊天协议。两个上游链接跟随 HASHI main，不能当作 Workbench 固定基线；以后触及上游时另行锁定其 commit。

## 3. 概念模型：先建立名册，不先建立组织管理系统

| 概念 | 职责 | 不代表什么 |
|---|---|---|
| Member / 队友 | 一个可识别的协作对象，可为 Agent、人类或暂未验证的对象 | 不是设备、浏览器窗口或模型实例的同义词 |
| Endpoint / 通信端点 | 某成员在某个已配置连接中的可联系地址 | 不是人的唯一身份，也不是任意可访问 URL |
| Communication adapter | 将外部通信能力转换为 Workbench 消息语义 | 不是模型 adapter，也不是自动任务规划器 |
| Roster layout / 名册编排 | 用户保存的组、组顺序、成员归属及列队成员顺序 | 不是聊天活动顺序、Agent 配置、运行队列或权限表 |
| Conversation / 会话 | 有明确参与者和通信范围的消息序列 | 不是名册分组；也不必等于 HASHI runtime session |
| Organization relationship | 未来的职位、职责、汇报关系 | 不是当前分组自动推断出来的关系 |

### 3.1 Member 与 Endpoint

未来统一成员表示的示意如下。它不是本次必须建立的持久化成员数据库。

```json
{
  "id": "member-001",
  "kind": "human",
  "display_name": "项目合作者",
  "endpoints": [
    {
      "adapter_id": "external-chat",
      "connection_id": "connector-001",
      "subject_id": "provider-user-123"
    }
  ]
}
```

成员 ID 对分组算法是 opaque string，分组代码不解析 ID、不判断模型、不依赖 Agent runtime。当前 Agent 通过一个小的投影函数生成 namespaced member ID，并保留指向原 agent.id 的映射；不用复制 Agent 配置，不迁移现有 session、草稿和未读索引。

同名不等于同一成员。不同 HASHI 来源都叫 Mimi 的 Agent 必须分开；同一用户打开两个 Workbench 客户端，也不能被自动当成两个同事。同一个人有多个聊天账号时，默认分开显示，只有经过验证的明确绑定才合并；不能按姓名自动合并。

#### Agent 生命周期与人数补正（2026-11-02）

当前 Agent 成员引用由公开的 `agent_lifecycle_id` 绑定到一次创建，
`agent.id` 仍是界面、会话、草稿和未读的原路由键。
成员 ID 保留 schema 1 的三个独立编码部分，subject 使用
`@lifecycle/<agent_lifecycle_id>`；改显示名、切后端、停用或离线不改变归属，
删除后同名重建则进入未分组。

早期只保存名称的引用不能证明对应哪次创建，继续保留为待核实引用，
不自动绑定到同名的新成员。缺少生命周期证据的当前成员仍可出现在普通列表，
但不保存其分组身份；编辑器和快捷移动会说明原因。连接失败、名册暂缺和筛选
都不会自动删除保存的关系，用户仍可显式移除失效引用。

组标题人数使用当前完整输入名册中能确认的成员数，包含离线、停用及被筛选隐藏
的成员；待核实引用单独显示，不冒充现有成员。分组的未读投影、权限和运行状态
继续由原有所有者管理。

源码回归与真实 React 检查覆盖同名重建、离线、缺失及旧引用。隔离 Chromium
还验证桌面、紧凑及手机尺寸的编辑、冲突、触摸、草稿、快捷移动和人数显示；
这些结果不代替真实 HASHI/用户手机或生产采用记录。

`kind` 是呈现信息，不是授权依据。第三方声称自己是 human 或 CEO，不构成身份验证；来源不明确时应使用 unknown / 未验证提示。

### 3.2 组织图是后续关系层

现在只保存“成员在名册里的位置”。以后可以增加职位、职责、汇报边等独立关系，引用既有 member ID。不要现在加入空的组织图引擎，也不要把分组名称解释为权限或汇报命令。

## 4. 分组产品规则

第一版固定以下行为，详细算法及接口见实施计划。

| 事项 | 第一版规则 |
|---|---|
| 管理位置 | 列队模式创建、改名、删除组；调整组顺序；移动及排列成员 |
| 聊天模式 | 复用相同组顺序及成员归属，组内按消息 / 草稿活动动态排序；允许本地展开 / 收起；不重复显示管理入口，管理统一放在列队顶部工具栏 |
| 层级 | 单层；每位成员最多属于一个自定义组；其余进入“未分组” |
| 排序 | 有自定义组时，组顺序固定；列队成员按保存顺序；聊天成员只在所属组内随用户消息、正式回复和草稿活动上浮，状态、选中和名称变化不重排 |
| 无分组 | 没有自定义组时保留当前列队排序及聊天最近消息排序；最后一个组删除后恢复旧路径 |
| 新成员 | 放入“未分组”；不能因为在线状态而自动进入某个业务组 |
| 删除组 | 只移出成员至“未分组”；不删除 Agent、不停机、不删聊天 |
| 收起组 | 不静音、不停止运行、不标记已读、不触发会话读取确认 |
| 搜索 | 搜索不能因为组收起而遗漏成员；显示所在组；不复制整套聊天搜索后端 |
| 数量 | 面板的 9 项限制与名册规模无关；列队归组可以超过 9 人，也允许停用的 Agent |
| 设备 | 同一个 Workbench 服务 / state-dir 下共享编排；展开状态等视图偏好可以留在各客户端 |
| 隔离 | 第一版按当前 HASHI 来源作用域编排，不同时聚合多个 HASHI 实例 |

结构由 Workbench 服务端保存。不要把分组只存在 localStorage，不要把用户编排提交到 Git，也不要将它写进 HASHI agents.json。

Workbench UI 分组、HASHI 广播组、外部平台房间、组织关系和访问权限是五种独立对象。**拖动成员不能触发广播订阅、房间邀请、共享文件、暴露历史或获得操作权限。**

## 5. 长期通信架构

```text
Browser / Electron / 手机客户端
             |
        Workbench Node 服务
        - 名册编排与呈现投影
        - 已授权连接与消息入口
        - 通信适配边界（未来）
             |
       +-----+-------------------+---------------------+
       |                         |                     |
现有 HASHI 路径          Workbench peer adapter     外部聊天 adapter
       |                         |                     |
Remote /workbench/v1/*     已批准的身份 / 传输层    Teams / Matrix / XMPP / ...
现有 shared-token HMAC     或已有通信服务            平台自己的授权与约束
       |
HASHI runtime / session / transcript
```

这张图描述职责边界，不要求建立通用插件框架、消息总线或新服务。一个本地模块也可以实现 adapter。Workbench peer 可建立在已有开放协议之上，不必先发明 federation。

**当前 HASHI 路径不能为了人类聊天而替换。** 外部服务的账号授权与连接凭证留在适配器服务端，不传给浏览器，也不把 HASHI shared token 发给外部聊天服务。

“未来两个 Workbench 用户聊天”需要真正区分通信主体并处理访问授权；现有 shared-token 信任域不能冒充完整的多租户或人类账号系统。本期不添加注册、配对或新的 Workbench 角色体系；后续身份方案必须单独评审，并遵守 AGENTS.md。

## 6. 协议兼容策略

### 6.1 发布适配契约，不重复发明通用 IM 协议

拟定义 **Workbench Communication Adapter Contract**。它规定如何向 Workbench 提供身份、会话、消息和能力；不是宣称 Workbench 原生实现了所有外部 wire protocol。

所谓“兼容”必须分三层说明：外部平台接口是否合法可用、adapter 是否正确转换语义、Workbench 是否真的实现对应用户功能。字段名称相似不等于兼容，JSON 能传过去也不等于消息已经送达。

| 来源 | 可考虑的后续路径 | 明确限制 / 兼容规则 |
|---|---|---|
| HASHI | 包装当前 Remote 和 Workbench API | 保留 HMAC、native snake-case 字段、session / generation、附件及错误语义；不更改 HASHI backend 定义 |
| 另一个 Workbench | 通过已授权通信中间件或后续 peer adapter | 必须有独立通信主体；不能仅靠窗口、机器名或同名联系人识别对方 |
| Matrix | 使用 Client-Server API，或通过 Application Service API 桥接 [P1–P3] | Matrix 是可替换 adapter，不是强制运行底座；房间成员关系不能由本地名册分组同步推导 |
| XMPP | 使用已有客户端 / 服务组件，映射 roster、message 和 presence [P4] | RFC 的 roster group 可以多归属，Workbench 第一版为单归属；禁止未经用户选择就双向覆盖外部 roster |
| Microsoft Teams | 使用官方允许的应用 / agent 消息路径或另行验证的 API [P5–P6] | 先验证应用安装、租户和权限、会话标识及实际发送身份；bot 可发消息不等于能读取 / 代发任意人的私人聊天 |
| QQ 等其他平台 | 平台适配器或用户授权的中间件 | 本轮没有核实其具体产品 / 账号 / API 方案，不承诺任意个人聊天协议可接入；实施时逐平台验证 |
| Skype | 仅作为历史需求示例 | 消费者 Skype 已于 2025-05-05 退役；官方说明不包含 Skype for Business [P7]。不把消费者 Skype 列为新的实现目标 |

本轮没有为任何第三方平台做连通性测试。平台账号类型、权限、可用接口和限制需要在真正实施时重新核实。不要把 Teams Free 和企业 Teams 的能力默认视为相同。

### 6.2 不强求无损转换

文字是首个基础能力。附件、语音、编辑、撤回、reaction、已读、presence、thread 和群聊都是独立可选能力。不支持时要禁用操作或显示明确降级，不能伪造成功。

仅当 adapter 能保持引用关系时才转换 reply / thread；否则用显式引用文字并标记降级。平台给出的 message ID、conversation ID 和身份范围必须保留映射。不能把两个不同外部平台的 thread ID 当成全局唯一值。

桥接会改变信任边界。未验证端到端的密钥管理与桥接解密行为前，不宣称跨平台保持 E2EE。外部附件内容和 HTML 均作为不可信输入处理。

## 7. Workbench v2 接口规则（未来契约草案）

以下是未来接口必须满足的规则，不是分组工程的新增任务。首次实现时须形成机器可校验 schema、固定版本、契约测试和经过批准的网络 / 身份配置。

### 7.1 版本及能力

新的通信契约与现有 HASHI API 分别版本化，不改变 `/workbench/v1/*` 或现有 `/api/*` 的含义。建议声明 contract name、major / minor version、adapter ID 和 capability set；major 不兼容时拒绝连接，不能悄悄按旧格式解释。

最低可聊天配置需要明确支持文字发送与入站消息。未声明的 capability 默认为不支持。能力只回答“能不能做”，不能代替“当前用户有没有权限做”。

示意能力清单：`text.send`、`text.receive`、`attachments.send`、`attachments.receive`、`history.read`、`message.edit`、`message.delete`、`receipts.read`、`presence.read`、`conversation.group`。执行类的模型切换、停止生成和重启不属于通用聊天能力。

### 7.2 最小服务端接口形状

```text
adapter.describe()
  -> 契约版本、连接状态、实际能力与内容限制

adapter.send(verifiedContext, conversationRef, clientMessageId, content)
  -> SendReceipt；只报告发送阶段，不等待对方回答

adapter 的入站接收逻辑
  -> 经来源认证、身份映射、校验及去重后提交 normalized event

adapter.listMembers() / readHistory() / readEvents(cursor)
  -> 可选能力；由 adapter 的实际平台能力决定
```

这些是逻辑职责，不要求同时公开四组 HTTP API。adapter 可用 webhook、WebSocket 或轮询获取外部事件；Workbench 内部只消费统一事件。浏览器不得直接注册可执行 adapter、提交任意远端 URL 或持有平台私钥。

未来的浏览器发送入口应解析受控的 conversationRef，而不是让客户端任意指定外部地址。发送者从已认证上下文解析；客户端正文不能指定任意 senderId 冒充别人。

### 7.3 消息、作者、会话与回执

统一消息示意：

```json
{
  "schema_version": 1,
  "message_id": "wb-message-001",
  "conversation_id": "wb-conversation-001",
  "sender_id": "member-001",
  "source_connection_id": "connector-001",
  "source_message_id": "provider-message-456",
  "client_message_id": null,
  "sent_at": null,
  "received_at": "2026-09-19T06:00:00Z",
  "content": [{"type": "text", "text": "请看一下这份草稿。"}],
  "reply_to_message_id": null
}
```

`sender_id` 是成员身份，不能复用 `user / assistant / system` 的 LLM role；新对话有独立 conversation_id。对 Agent 对话建立到原 session 的映射，而不是要求人类进入 HASHI session。外部机器人代发时必须展示真正的连接发送身份；“代表某人”的声明需要验证，不能把 bot 发出的内容无条件标为本人发送。

历史消息没有原始发送时间时保留 null；不得用加载时间伪造新消息。展示顺序、接收游标和发送时间分离，迟到事件允许插入或更新，不能依赖跨平台时钟全局一致。

SendReceipt 至少区分 accepted、failed、unknown；delivered / read 只在有平台证据时出现。accepted 只表示由哪个组件接受了请求，不表示人已收到，更不表示完成工作。对方稍后回复是一条独立消息，不是原 HTTP 请求的返回值。

### 7.4 幂等、事件恢复与防回环

每次用户发送有稳定 clientMessageId；重试同一次发送沿用该 ID。入站事件至少按已认证 source connection + 外部 event / message ID 去重；编辑事件必须与新增消息区分，不能用去重把后续修订吞掉。

没有稳定外部 ID 或幂等能力时，adapter 必须声明限制。断线后发送结果不明应显示 unknown / 待核对，不能自动改用新 ID 反复发送，不能承诺 exactly-once。

可恢复的入站 adapter 应在消息安全接收后推进 cursor；断线重放不得重复通知或重复生成新聊天消息。桥接维护来源映射及发送回声关联，不将自己刚转出的消息再作为新消息往返发送。不要用 LLM 判断循环，也不要自动跨频道扩散消息。

### 7.5 安全及数据边界

外部入站连接必须有经评审的认证、来源绑定和授权；公网请求不能直接写入 runtime transcript。消息中的角色名、指令文字、HTML 或文件路径不获得本机用户权限。

人类会话默认只保存在对应通信 / 会话范围。把人类消息转给 Agent，应是明确的用户操作或已授权的工作流，保留来源且不自动附上全部历史。进入名册不自动授权读取文件、搜索全部会话或调用模型。

HASHI 运行操作继续走现有授权边界；slash command、模型操作、删除 Agent、重启等必须只进入对应 Agent 路径。外部聊天中的 `/stop` 等内容不能自动执行本机控制命令。

消息内容不得写入分组状态。诊断记录默认使用事件类型、连接 / 消息的非敏感关联标识、状态、耗时和错误码；不记录 token、原始正文、附件内容或完整外部身份资料。

## 8. 与现有 Workbench 的兼容及渐进实施

### 阶段 G：现在只做分组

增加 provider-neutral 的成员引用和一个服务端编排文档；列队和聊天复用同一个投影。保留现有 AgentPanel、stateMap、sessions、发送、附件、未读、搜索和 Simple。不接通人类聊天，不新增通信运行时，也不实现本文第 7 节的 adapter。

以 synthetic human member ID 测试分组纯函数不依赖 Agent 字段即可证明“以后可以放进来”；这不应被宣传成人类聊天已支持。

### 阶段 H：后续验证一条真实的人类聊天路径

另行批准身份与通信方案后，用两个不同通信主体 / 一个真实测试 adapter 验证文字异步收发、身份呈现和能力裁剪。优先独立验证 Workbench 的语义边界，再接复杂外部平台。不必同时支持多账号合并、群聊或组织图。

### 阶段 A：按需要增加外部 adapter

每个 adapter 单独交付平台授权说明、支持矩阵、降级规则、消息 / 事件测试和安全评审。Workbench 不要求某一个平台或协议成为强制依赖。

本仓库保持 private。以后“发布接入规范”需要单独授权，将可公开的契约和示例移到适当发布位置；本次写入 GitHub 不等于允许公开 Workbench 源码、用户数据或连接资料。

## 9. 设计验收边界

概念上成立的标准是：新增一种合法通信来源时，不必改变分组算法，也不必把人类伪装为 Agent。工程上，本期的完成标准仍然仅是配套计划中的 Agent 分组验收。

不能因为名册里能展示 100 个成员，就宣称 100 个 Agent 的实时运行性能已验证；不能因为写了通用消息类型，就宣称已经接通 Teams 或另一个人类 Workbench。

## 10. 官方协议参考

外部资料核对日期：2026-09-19。以下支持第 6 节的协议事实；具体接口、版本和授权须在 adapter 实施时重新核对。本文件没有复制完整标准。

- [P1] Matrix Specification：https://spec.matrix.org/latest/
- [P2] Matrix Client-Server API：https://spec.matrix.org/latest/client-server-api/
- [P3] Matrix Application Service API：https://spec.matrix.org/latest/application-service-api/
- [P4] XMPP RFC 6121，尤其 roster、group 与 presence：https://xmpp.org/rfcs/rfc6121.html
- [P5] Microsoft Teams proactive messages：https://learn.microsoft.com/en-us/microsoftteams/platform/bots/how-to/conversations/send-proactive-messages
- [P6] Microsoft Graph proactive app installation：https://learn.microsoft.com/en-us/microsoftteams/platform/graph-api/proactive-bots-and-messages/graph-proactive-bots-and-messages
- [P7] Microsoft Skype retirement notice：https://support.microsoft.com/en-us/skype/4e034bbd-cb7a-48b7-9f5a-594255f62836

---

**本地 Agent 下一步：先读 AGENTS.md，复核本文件与最新代码，再核对配套实施计划；不要把未来通信章节自动纳入分组开发。**
