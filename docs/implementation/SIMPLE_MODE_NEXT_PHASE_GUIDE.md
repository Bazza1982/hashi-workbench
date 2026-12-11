# 简洁模式与 HASHI 设置：下一阶段指南

> 状态：已批准的产品方向；本分支已完成菜单调整及首批 HASHI/FC 设置纵向切片。
> 适用范围：Workbench 简洁模式、Workbench v2 与 HASHI/FC 的设置边界。

本指南汇总前一阶段讨论，并区分“已决定”“本分支已接通”与“后续仍需实现”。菜单位置只是展示顺序，不会改变设置的 authority。

## 一、不可改变的原则

1. Workbench 是用户界面和多实例入口，不建立一套与 HASHI 并行的隐私、活动、权限或调度状态。
2. 所有 HASHI 设置都必须经 Frontend Connector（FC）及当前选定的 Remote 连接送到 HASHI；Workbench 不直接写入 agent.md、agents.json、隐私文件、Scheduler 文件或凭据。
3. 每次设置读写明确绑定 HASHI instance 与 Agent。切换目标时清除旧目标数据显示，避免跨实例/Agent 混淆。
4. HASHI 负责解释设置、鉴权、校验、确认、持久化和最终回执；Workbench 负责呈现、收集意图及显示结果。
5. typed envelope 携带目标与 operation。菜单分组、卡片顺序和页面名称不增加权限。
6. 只展示由目标 HASHI capability 声明且有真实 owner handler 的操作；未支持的功能应清楚显示不可用，不得以假的开关或本地影子值代替。

## 二、已批准的菜单方向

### 保留在简洁模式

- **浏览器**：保留打开浏览器入口，以及浏览器控制、开发者智能体控制和重置等相应菜单。暂不可用的控制仍可显示状态和原因，不因不可用而删除。
- **辅助功能**：保留字幕与通知设置。字幕哪些消息有资格显示仍应服从 HASHI/FC 的消息来源与 Primary Agent 语义；界面外观属于显示层。
- **远程连接**：保留现有 Remote、Telegram、WhatsApp 相关入口。Workbench Remote 是实例连接；Telegram/WhatsApp 是 Agent 的外部消息通道，不能混作一个设置对象。
- **个性化**：保留面向主要助手的设置入口；真正的 Agent persona 修改仍需 HASHI 字段级接口，未实现前不得直接写文件。
- **隐私**：作为独立设置区，按选择的 HASHI instance 与 Agent 显示实际状态。
- **活动与权限**：保留入口，但内容必须来自 HASHI 的 Scheduler、能力声明和既有权限约束，不在 Workbench 另造一套模型。
- **帮助与 Debug**：两者均保留。Debug 承载高级配置、诊断与恢复能力。

### 从简洁模式移出

- **AI 用量与费用**：简洁模式不再提供重复入口；不得因此删除 Workbench 其他区域仍使用的底层数据或服务。
- **小工具与插件**：简洁模式不再提供重复入口；底层 Workbench 功能仍由其所有者管理。

### 收纳到 Debug

**本地 AI**不再作为独立简洁模式菜单。语音转录、专业语音模型、离线助手、本地模型安装/校验/状态及相关高级交付设置收纳到 Debug。入口迁移，不表示删除能力；未有 Host/HASHI 支持的动作继续明确显示不可用。

## 三、HERV3 默认与高级设置

当前版本首次安装的默认方案：

- HERV3。
- Deepseek Flash 4.1。
- reasoning level 为 none。
- 默认目标是交互速度快。

帮助与 Debug 的说明应使用 HERV3 名称，不再用旧版本文案误导新用户。其他高级 provider/model、任务路由和 reasoning 选项保留在 Debug。显示默认值不等于 Workbench 已经写入运行时配置；真正更改仍需 HASHI 的 typed validate/apply 回执。

## 四、本分支已接通的 HASHI 设置能力

Workbench 可以利用现有连接列表选择任一已连接 HASHI instance。对每次读取和写入，目标 connection、instance ID 与 Agent 都明确绑定；请求经现有 Workbench Remote/HMAC 与 FC allowlist 转发，HASHI 再核对实际实例和 Agent。

### 隐私

隐私由 HASHI 既有 policy 和对应 Agent 的运行时/backend manager 管理，不是整个 Workbench 的本地副本，也不是菜单级全局开关。

- 页面读取并显示实际 backend、当前等级和该 backend 支持的等级。
- 只允许 HASHI 当前实现的 0/1/2 等级；具体可选范围取决于 backend。
- 写入携带用户读取到的 `expected_current_level`，防止过期状态覆盖新值。
- 降低保护需明确确认；首次启用 Level 2 需接受风险，并由 HASHI 验证隔离过滤器和 backend 兼容性。
- 不支持的等级保持不可选，持久化失败或状态冲突显示 HASHI 错误。

### 活动与权限

活动列表和操作直接使用 HASHI Scheduler，作业归目标 Agent 所有：

- 显示 cron、heartbeat、nudge 作业。
- 创建作业固定使用 HASHI 支持的 `enqueue_prompt`；由 HASHI 验证 schedule、interval、任务类型及内容。
- Cron 按 Workbench 当前设备的 IANA 时区解释；界面显示该时区，并将其显式交给 HASHI 校验和保存。
- 单项暂停/恢复只更新该 Scheduler 作业的 enabled 状态。
- 删除须有显式用户确认，再由 HASHI 检查 Agent 所有权并删除。
- 可用 operation 来自目标实例的 capability。它不是对 Agent 任意行动的授权，也不建立独立的“响应式/主动式”总开关或 L1–L4 风险刻度。

权限设置直接使用 HASHI 现有的 Agent/backend `access_scope`：

- 显示并调整所选 Agent 当前 backend 的文件访问范围：`workspace`、`project` 或 `drive`。
- 读写都经 FC 的 `permissions.read` / `permissions.set_access_scope` typed operation；HASHI 校验目标、旧值并即时重建 backend 后持久化。
- 扩大文件访问范围必须再次明确确认；缩小范围不需要额外确认。
- 这只编辑 HASHI 已有的文件访问边界，不扩展工具/动作授权，也不改变 HASHI 的既有审批。Workbench 不添加独立风险等级。


### FC 契约

HASHI 的 `/api/v1/capabilities` 声明设置 capability、版本、目标字段和允许 operations。写操作使用版本化 `hashi.frontend-settings-operation` envelope，并显式包含 request ID、instance、Agent、operation 和 payload。Workbench 只有精确 allowlist 路由；HASHI 执行 owner 鉴权、目标校验、业务策略和持久化。接口与 operation 细节记录在 HASHI 前端设置契约中。

## 五、后续设计方向（不视为当前已实现）

### Primary Agent 与 onboarding

- Hashiko / 小能 / ハシコ 可以作为首次安装时的 onboarding 默认 Agent（内部 ID `hashiko`）；它是普通 Agent，不是独立 runtime 或权限主体。
- 简洁模式、桌面伴侣及语音目标可跟随当前 Primary Agent。
- 需要继续确定 Primary 的权威归属与变更协议。若会改变 HASHI 运行目标，必须由 HASHI 保存并通过 FC 修改；Workbench 的本地选择不能冒充权威绑定。
- 切换 Primary 不复制 persona、记忆或凭据。

### 个性化

最终应以字段级 typed patch 更新目标 Agent 的 persona 数据：先读当前 revision，校验字段与长度，原子保存，只改用户编辑的字段，并保留其余 persona、system 指令、记忆和未知字段。当前已接通的首批设置 API 不包含这一能力。

### 通道和远程

- Workbench Remote：选定目标 HASHI instance 的连接。
- Telegram/WhatsApp：由目标 Agent 的通道 owner 管理；秘密只允许安全写入/删除，不从读取、错误或日志返回原文。
- WhatsApp 是否已按 Agent 隔离、是否需要补 FC 能力，仍需以当前 owner 实现核对，不得由 UI 假设。

### 字幕与消息来源

Workbench 可保存字号、位置、主题等本地显示偏好；哪些消息进入字幕属于 HASHI/FC 的来源和 Primary Agent 过滤语义。Workbench 不应通过本地日志猜测 Agent/Session 归属。桌面覆盖层消息订阅仍需单独确认接口与运行时状态。

### 模型路由与本地 AI

HERV3 provider/model/reasoning 应由 HASHI 提供读取、validate、apply 和回执。模型文件的安装、完整性验证和运行时状态由拥有 Host/runtime 的一方管理；Workbench 负责入口和结果呈现。默认说明不是运行时配置 API。

## 六、开工与验收清单

本分支改动范围限于 HASHI3 与 Workbench v2 的 feature-settings 分支，不涉及生产实例，不自动提交或推送。

验收应至少确认：

1. 普通菜单保留浏览器及其相关控制、帮助、辅助功能、远程连接、个性化、隐私、活动与权限；用量/费用和插件入口不再出现在简洁菜单。
2. Debug 可见且包含 HERV3 默认说明、HERV3 高级设置和本地 AI；本地 AI 在简洁菜单中无独立入口。
3. 新设置页可选目标 HASHI connection 与目标 Agent；操作只通过 FC 发出 typed request。
4. 目标 instance/Agent 不匹配、未授权操作、无效 payload 和过期隐私值均拒绝或明确冲突，不会写到别的目标。
5. 隐私降低、Level 2 风险接受和 Scheduler 删除均有明确确认；Scheduler 仍遵循 HASHI 的所有者与校验规则。
6. 界面新增文案只加入 English、简体中文、繁体中文和日文；冻结语言仍可选择，缺失文案回退 English，不改冻结语言目录。
7. 运行 HASHI3 与 Workbench 的聚焦测试、构建及 locale policy 验证；检查目标分支和工作区，确保没有修改生产实例。

## 七、范围外的历史讨论结论

用量分析、工具/插件、个人资料其他字段、通道凭据、Primary 绑定、HERV3 实际运行时路由、桌面字幕订阅、本地 AI 安装验证仍分别属于 Workbench/HASHI/Host 的后续功能所有者。完成本次菜单与首批设置联接，不等于这些能力都已经实现。
