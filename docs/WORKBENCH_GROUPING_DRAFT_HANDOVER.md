# 分组代码草稿：本地验收交接

## 2026-09-19 本地验收与采用补记

- 用户授权后，功能分支已在独立 worktree 完成测试并合入 `main`；以下“草稿 / 不合并”描述保留为原始交接记录，不再代表当前采用状态。
- 名册编辑器已按 Frontend Connector 边界完成视觉收口：标题与保存区固定、内容区独立滚动，创建 / 筛选 / 批量移动分区，组与成员操作在手机上改为稳定触控布局；弹窗挂到 Workbench 顶层，避免被窄屏页面滚动裁切。
- Headless Chrome 已覆盖桌面、700px 窄窗、390px 手机、亮 / 暗主题、编辑、删除确认、并发冲突、聊天分组与折叠。浏览器验收同时检查横向溢出、触控高度、弹窗锚定、保存后聊天同步、搜索返回以及会话 / 草稿保持。
- 本轮验证结果：`test:roster` 41/41、`test:ui-policy` 500/500、`test:server` 507/507、`test:e2e:roster` 通过、生产构建通过；真实 Workbench 连接上的最终视觉巡检无页面错误，且未保存巡检草稿。
- 采用范围仅为 Workbench；没有修改或重启任何 HASHI 实例。
- 2026-09-19 用户视觉验收后收口入口：列队的“管理分组”移到“+ 智能体”旁；聊天模式不再重复显示该按钮。
- 入口收口已用 Headless Chrome 覆盖 1440px、700px、390px：桌面 / 窄窗 / 手机均无横向溢出，“+ 智能体”和“管理分组”同排，聊天模式无管理入口；`test:roster` 41/41、`test:ui-policy` 500/500、`test:server` 507/507、浏览器验收及生产构建通过。
- 2026-09-19 用户修正排序语义：分组顺序和成员归属固定；聊天组内恢复按用户消息、正式助手回复及草稿活动动态上浮。列队仍使用保存的成员顺序，聊天活动不会跨组；清除草稿后回落到真实消息顺序。

## 原始草稿交接记录（历史）

状态：已实现代码草稿；仅沙盒自动测试，不是生产验收或完整浏览器验证。

- 基线：`cfcd5978235b1fd794466f578223acd06099ef52`。
- 分支：`feature-roster-grouping-draft`；不合并、不覆盖 main。
- 依据：[分组实施计划](WORKBENCH_GROUPING_IMPLEMENTATION_PLAN.md)；本次用户已另行授权实现。
- 不实施人类聊天、Teams 等适配器、组织图、广播组、权限组或 HASHI runtime 改造。

## 已接入的行为

列队增加“管理分组”，提供独立草稿、创建/改名/删除组、组与成员上下移动、批量归组、保存/取消。归组选择独立于 workspace 面板选择；超过 9 个、停用、离线成员均可编排。删除组只移动成员到未分组；失效引用只有明确移除才删除。

聊天和列队接收 App 单次装配的同一个 `useRosterLayout`。有组时共享数组顺序；没有自定义组时，原 registry selector 与 chat recency 路径保持原语义。分组不写 recency，不更改当前会话或 WorkspaceGridMode 排序。

所有组标题可达。列队先对完整来源投影，再按每组 12 项展示更多。聊天保留原 row 内容与 handlers，增加组标题、展开/收起、隐藏/缺失计数及数值未读汇总。折叠偏好只保存在本设备；点击组标题不会确认已读。搜索结果的当前成员入口显示本地分组标签；历史搜索 API、只读历史和 session 边界不改。

## 新的本地状态 API

`GET /api/roster/v1/layout` 与 `PUT /api/roster/v1/layout`。

该路径挂在 `server/index.js` 的普通 64 MiB JSON parser 之前，单独限制 1 MiB，并沿用 `isLocalWorkbenchRequest` 访问规则。没有 HASHI upstream 调用。HTTP 隐私分类增加 `/api/roster/`，编排正文不进入通用内容日志。

来源由服务端当前 V2 connection.id + 规范化 remote origin 计算 SHA-256 scope。浏览器 headers 仅作为连接一致性提示，绝不是新认证。PUT 再验证 body scope 与全部成员来源；写入前复核配置。编排保存在现有 state-dir 下 `roster-layouts.json`，不纳入 git。

单 Node 写者、同步 CAS、临时文件 fsync + rename、版本冲突 409、无变化不增版。坏文件/未知版本不覆盖。GET 不创建文件。网络失去 PUT 回应时只读回核对，不自动重复提交。

单 hook 在列队/聊天可见时每 15 秒、回到前台时刷新；隐藏页面或其他布局不轮询。来源切换丢弃迟到回应；旧 revision 不覆盖新 revision。首次加载失败不可写；已有快照失败明确显示 stale。编辑器保留自己的未保存草稿，遇冲突必须明确选择重新加载或重新采用最新 revision 后再保存。

## 本期明确的取舍 / 未完成验证

1. **排序先做按钮和键盘可达操作，没有加入拖拽手势。** 这是计划 G3 “先按钮，再可选拖拽”的草稿阶段。普通触屏滚动不被新增拖拽监听器劫持。后续需要拖拽时复用现有 dnd-kit，不能删掉按钮通道。
2. 仅有明确 V2 connection + endpoint 时保存分组。legacy direct 不写入 default 共享桶，保留旧聊天/列队能力。
3. endpoint 改变即新 scope，旧文件中的编排仍保留；不自动搬移或按显示名合并。
4. 同一个 Workbench 服务/state-dir 的客户端共享编排；**不同安装不自动同步**。同一 state-dir 不支持多个 Node 写进程。
5. 100/500 个 synthetic 成员仅用于纯投影测试，不代表真实大规模 Agent 运行测试。
6. 尚未执行 npm 完整 build、完整旧测试套件、React 浏览器渲染、iPhone/Safari/Windows Electron 实测。沙盒没有该仓库完整依赖与浏览器，本次没有运行真实 Workbench/HASHI。
7. 本次仅核心分组算法接受 synthetic human member ID；当前 API 仍限制本期 HASHI 来源。这不代表人类已经可聊天。

## 沙盒测试证据

环境：Node 22.16.0，Linux 临时工作目录。实际运行：

```sh
npm run test:roster
node --check server/index.js
```

`test:roster`：**40 passed / 0 failed**。包括 schema/限制/重复与来源检查、原子文件失败保留、版本冲突、无变化不落盘、真实 loopback HTTP 两客户端同时 PUT（一成功一409）、迟到来源回应、旧读取失败不覆盖保存成功状态、响应丢失 GET 核对、无组 legacy 兼容、跨 12/9 限制、500 成员投影、隐藏成员未读与 unknown、折叠锚点回退、四个活跃语言及冻结语言 fallback、HTTP 隐私分类、共享 hook 与源文件集成契约。

另用沙盒预装 TypeScript 对 JS/JSX 做语法解析和 JSX 转译。此检查不等于 Vite bundle、类型检查或真实 React 交互验收。

测试仅使用 synthetic identities、临时 JSON 文件、模拟 fetch 与 127.0.0.1 随机端口。未触及用户 tokens、agents.json、聊天、广播组或在线服务。

## 本地下一步

先保存已有未提交工作，使用独立 worktree，不重启正在服务用户的实例：

```sh
git fetch origin
git worktree add ../hashi-workbench-roster-test -b local-roster-review origin/feature-roster-grouping-draft
```

在新目录中检查当前 `AGENTS.md` 与本地/远端 main 差异，再使用现有依赖安装流程；不要无条件更新 lockfile。依次运行：

```sh
npm run test:roster
npm run test:ui-policy
npm run test:server
npm run build
```

先用独立测试 state-dir、合成连接及 mock API 做浏览器验收，然后再按 Barry 的本地授权进行真实连接验证。不要对现有分组/草稿/连接状态做 reset。对两窗口并发、过滤后排序禁用、组删除、超过12/9成员、暂停后恢复、主题/语言、搜索返回与正文滚动重点检查。修正留在功能/审阅分支，**不自动 merge main**。

旧测试中全局 recency/12项/选中优先的断言只对无分组路径保持有效。不要删除这些测试；新增 grouped case 或将全局 UI 假设限定 legacy。正文滚动、未读、草稿、Agent 删除和历史只读断言必须保留。

本地报告应列出：完整 build/旧suite结果、浏览器/真机结果、发现及修复、文件清单、最终commit、可合并建议，并明确仍未验证的事项。
