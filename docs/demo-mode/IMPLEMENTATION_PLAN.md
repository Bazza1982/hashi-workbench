# Workbench Shared Demo — Detailed Implementation Plan

日期：2026-09-20
分支：`feature/demo-mode-20260920`
Workbench 基线：`8bd45f215e6854297081a371d7a64e81544ebdf6`
状态：**实施设计，未修改或运行应用。**

协议唯一来源：匹配 HASHI Demo 分支的 Shared Demo Contract v2。后台施工包 H0-H7 见其 `docs/demo-mode/IMPLEMENTATION_PLAN.md`。本仓库负责浏览器与受限 web server，不复制后台业务规则/聊天数据库。测试见 [TESTING_PLAN](TESTING_PLAN.md)。

## 1. 成品边界

同一 repo 内新增一个真正独立的 Demo 生产入口，复用现有 Simple 的样式和纯展示组件。只展示当前访客的一个 Agent，允许新建/切换最多三个 Session，文字聊天、停止、语言、现有主题、结束体验和公开限制说明。

不是完整 App 的 CSS 隐藏，不是 `layout=simple` 安全开关，不是一个直接调用模型的新聊天网站。无账户、无Hub、无每用户VM/container、无独立Gateway仓库。一个匿名HttpOnly Cookie，没有localStorage身份令牌、设备指纹或密码系统。

不顺便重做主题体系、加入语音、文件、Canvas、编辑模型、Agent管理或商业多租户。保持正常 Workbench、Electron、offline设计和现有主题/多语言功能。

## 2. 现有代码中的实际耦合

| 已读取位置 | 基线事实 | 处理 |
|---|---|---|
| `src/main.jsx` | 静态导入App，启动connection-grace fetch、全局UI观测、service worker；已有force language/layout的demo/dev辅助变量 | 新生产入口不能先经过这些normal bootstrap；原force prefs不等于安全Demo |
| `src/App.jsx` | 一开始挂载完整useWorkbenchController，并含全功能导航/注册表 | Demo不挂载App，也不把hidden当卸载 |
| `src/features/simple-mode/SimpleLayout.jsx` | 将完整controller、commands、voice、sessions[agent.id]交给AgentPanel，可切回Chat | 不直接按原样套用；Demo用单独controller和Session状态 |
| `src/features/simple-mode/SimpleMode.jsx` | 现有bright/dark/cli三主题、语言列表、Agent选择、本地preferredAgent、切回Chat | 复用视觉/菜单基础，明确关掉Agent选择/退出及身份持久化 |
| `src/features/chat-panel/AgentPanel.jsx` | voice/command/附件/编辑身份/模型以及草稿同步等路径耦合 | 提取或复用纯消息/文本输入部分；能力关闭须阻止effect执行 |
| `server/index.js` | 装配Agent管理、连接发现、Canvas/Minato/文件等完整服务 | 不导入这个入口后再做denylist |
| `server/observed_index.js` | 给完整server安装观测 | 不作为Demo启动入口；新server明确无正文观测 |
| 根 `AGENTS.md` / `README.md` | normal需Remote/shared-token HMAC，不自建角色配对 | 实现时记录同VM Demo Connector的窄例外，normal保持 |

源文件复核以本页base SHA固定；不要因为文件中有demo注释就认定公开匿名模式已经存在。

## 3. 文件级工作地图

新增路径是建议，不代表当前已有代码。真正很小的helper可以合并，但安全入口、HTTP客户端和纯UI应保持职责清晰。

| 文件/目录 | 类型 | 实施内容 | 测试组 |
|---|---|---|---|
| `demo.html`、`src/demo-main.jsx` | 新增 | 生产Demo独立入口，不经过normal main/App/global bootstrap | W-T01/02 |
| `vite.demo.config.js` | 新增 | 复用构建基础，单独dist-demo，所有secret只在server | W-T01 |
| `server/demo/index.js` | 新增 | 只静态产物+Demo routes+最小health，loopback默认 | W-T01/02 |
| `server/demo/routes.js` | 新增 | 精确方法/path、限体积/字段、Origin/CSRF、响应DTO | W-T02/03/06 |
| `server/demo/hashiClient.js` | 新增 | 固定后台origin、专用header、timeout、拒绝redirect、版本握手 | W-T02/06 |
| `server/demo/cookie.js` | 新增 | 一枚Cookie的读取、剩余期限、清除，不签发访客身份 | W-T03 |
| `server/demo/observability.js` | 新增 | allowlisted指标、安全错误，不采集内容/token | W-T07 |
| `src/features/demo-mode/DemoApp.jsx` | 新增 | Simple产品外壳、限制文案与生命周期界面 | W-T04/08 |
| `src/features/demo-mode/useDemoController.js` | 新增 | 当前lease/session的可丢弃投影、取消/过期/恢复 | W-T04/05 |
| `src/features/demo-mode/demoClient.js` | 新增 | /api/demo请求、同key重试、长轮询、AbortController | W-T04/05/06 |
| `src/features/demo-mode/demoText.js` | 新增 | 新文案en/ja/zh-CN/zh-TW；frozen locale英文fallback | W-T08 |
| `src/features/simple-mode/SimpleMode.jsx` 等纯展示部分 | 窄调整/提取 | 通过显式props限定菜单；normal默认不变 | W-T04/09 |
| `src/features/chat-panel/AgentPanel.jsx` 的纯renderer/composer部分 | 窄调整/提取 | 复用Markdown/消息/滚动逻辑，隔离normal副作用 | W-T04/07/09 |
| `package.json` | 实现时调整 | 追加build/start/test:demo命令，normal脚本不变 | W-T01/09 |
| `.env.demo.example`、`.gitignore` | 新增/调整 | 脱敏样例、忽略实际.env.demo和运行数据 | W-T01/07 |
| `contracts/demo_protocol.lock.json` | 拟新增 | 引用HASHI实际schema commit/version；不复制独立规范 | W-T06 |
| `AGENTS.md`、`README.md` | 实现时窄调整 | normal运输规则保持；明确用户批准的demo-only例外 | W-T09 |
| `server/demo/*.test.js`、Demo UI tests、独立e2e配置 | 拟新增 | 实际HTTP、浏览器、失败恢复和联调证据 | 全部 |

本次文档提交不预先改这些源文件和工程规则。实施不得增加public remote或改变repo visibility。

## 4. W0 — 固定契约和设计准备

先固定本仓库源码SHA与HASHI契约SHA，核对新main差异。记录协议版本、端点/DTO、待验证delta能力和errors，建立小型fake HASHI HTTP fixture用于并行开发。fake必须执行真实contract schema，不只是返回固定成功文本。

normal server、normal App及其bootstrap不作为Demo fixture。后续真正联调还需HASHI H1-H6，不能把fixture成功算产品可用。

在AGENTS/README记录运输规则窄例外：普通模式继续Remote HMAC；Demo-only模式使用HASHI管理的loopback服务凭证+匿名lease，不由Workbench发行身份、管理账户或推导权限。后台地址/凭证缺失、不是安全Demo profile、版本不兼容，都必须fail-closed，不能fallback到已保存的normal connection。

## 5. W1 — 构建与server真正分离

建议使用独立 `demo.html -> src/demo-main.jsx -> DemoApp`。保留 `src/main.jsx` 的正常行为；Demo只导入必要React、tokens、Simple/chat样式和纯UI组件。不要运行既有force-prefs、connection-grace全局fetch、normal telemetry或service worker。

建议未来脚本（必须实现文件后再添加，当前不能运行）：

```json
{
  "build:demo": "vite build --config vite.demo.config.js",
  "start:demo": "node --env-file-if-exists=.env.demo server/demo/index.js",
  "test:demo:server": "node --test server/demo/*.test.js",
  "test:demo:ui": "node --test src/features/demo-mode/*.test.js",
  "test:e2e:demo": "playwright test --config playwright.demo.config.js"
}
```

构建不要求打包Kasumi或全套offline工具；提取共用展示逻辑不能变成复制两个长期独立聊天renderer。server只服务dist-demo目录，不服务仓库根、.env、state、logs或source文件；未知 `/api/*` 明确404，不落入SPA index fallback。

Demo路由组只逐一挂载共同契约中的操作。不加载normal `server/index.js`/`observed_index.js`，不注册管理、文件、上传、MCP、Remote、Canvas、Minato、全局日志及发现路由。配置/health无任何Agent/model副作用。

## 6. W2 — 固定后台client、匿名Cookie和同源保护

拟采用server-only变量：`HASHI_DEMO_API_ORIGIN`、`HASHI_DEMO_SERVICE_TOKEN`、`HASHI_DEMO_PUBLIC_ORIGIN`及listen/port配置；这些属于未来实现名称，不能被误认作已有设置。所有secret禁止使用VITE_前缀，拒绝空值/样例值，环境文件不提交。

- API origin启动时验证为部署允许的loopback固定地址；不接受浏览器URL/host/path覆盖。不跟随upstream重定向，避免凭证发到另一origin。
- 每个内部请求重新构造demo service/visitor/CSRF头，删除浏览器伪造的内部身份与转发头。
- 只从唯一Cookie提取opaque visitor值；浏览器JSON/body/query不可指定owner或Agent路由。
- 服务key只用于Demo Connector，不读normal secrets/connection registry，不回退管理token。
- 真实IP仅从受信tunnel/proxy链解析，不能全局trust proxy=true或相信任意CF/X-Forwarded头。IP仅入口限流；全局费用/身份由HASHI兜底。
- 输入body上限32768 UTF-8字节，text上限4000 Unicode code points；JSON只接收契约字段，禁止对象型text/系统role/工具/provider/路径/自由metadata。
- write验证精确Origin+JSON+自定义client头；已有lease再验证CSRF，禁止跨源CORS。内部servicekey不代表请求来自合法浏览器。

Bootstrap由第一次真实发送触发，不在页面加载/恢复失败时自动领新身份。HASHI内部返回visitor_token后，server设置 `__Host-hashi-demo` Cookie并移除该字段，再返回公共JSON。恢复只采用剩余TTL，不每次刷新Max-Age=86400；DELETE/410后清Cookie，敏感页面响应no-store。

GET/me用于持Cookie恢复和取非持久CSRF，不建立新账户/Agent；缺Cookie显示初始空白体验，过期显示结束状态。CSRF只在controller内存；不再创建第二枚身份Cookie。

首次响应丢失或跨标签初次领取的孤儿租约按后台契约回收；不要用IP把它们强行合并。客户端同标签single-flight bootstrap减少双击/StrictMode重复，不能宣称网络exactly-once。

## 7. W3 — 固定Simple界面，不复用全功能controller

DemoApp不挂载App/useWorkbenchController/CommandMenuProvider。它只认识HASHI返回的单一公开Agent，不拉全局agent list、model catalogue、connection list、commands、transcript或系统拓扑。

SimpleMode当前会读写preferredAgent并提供Agent选择/退出Chat。因此采用明确的展示策略props或提取纯SimpleShell：

- normal默认保留现有选择和持久偏好。
- Demo不读写preferredAgent，不显示Agent切换/退出Simple；仅显示后端绑定的身份。
- 复用bright/dark/cli主题、现有间距、菜单与响应式行为；不重新设计layout。
- 新增本访客Session菜单与“新对话”，当前会话标题/限额来自投影，不把多个Sessions塞回 `sessions[agent.id]`。

AgentPanel不是无副作用renderer；仅设置 `commands=[]` 或隐藏“+”不能停止voice hook/草稿同步。优先提取其纯消息内容/列表/滚动和文本composer供两种wrapper复用，或为每个effect提供真正的capability/persistence输入并测试关闭后零行为。不要同时保留一套Demo复制renderer和一套normal renderer。

明确禁止：模型/effort选择、Agent身份编辑、slash菜单及调度、voice录音/播放调用、pin到Canvas、工具菜单、server drafts/unread/roster写入、分享上传、下载本地路径和电子桌面桥动作。Demo 只允许内存中的文件选择/拖放/粘贴，经专用 v2 stage/upload/commit 路由上传到 HASHI；浏览器不持久化字节或取得本地路径，附件不成为 Tool 权限。`/reboot`仍不走命令入口。

正常功能仍可留在normal模块；要求是Demo bundle不挂载对应runtime/effects、server不暴露能力，而非要求在构建文本中不存在某个字符串。

## 8. W4 — Session状态、发送和恢复

建议controller状态：`initial / bootstrapping / ready / expired / unavailable`；每个Session视图另保留投影。lease状态仍以HASHI为权威，不在客户端预测重开权限。

消息缓存和回调隔离键：`lease_epoch + session_id`，请求再带本地generation。主题/语言可保存在独立UI偏好key；正文、草稿、cookie、token、Session历史不写localStorage/IndexedDB/sessionStorage或server。

首次发送：保存原文在内存 -> single-flight bootstrap ->收到Cookie/公开身份 ->在实际首个Session提交原文，生成一个稳定idempotency_key。网络断开后查原Run/快照或用同key恢复，不能新key重新生成、重复计费。失败不把message从内存静默删除。

切换Session：取消旧的长轮询，递增视图generation，读取新snapshot；旧session/epoch/generation的异步响应不得写入当前消息或“正在回复”。新Session真正调用后台create，不只是清空数组。同Agent多个Session共享每访客一个未结束Run限制，UI显示后台返回的busy而不是绕过。

停止：调用当前Session所属Run cancel，显示“正在停止”直到后台投影确认；HTTP200不是provider已停止计费证明。queued/starting状态也能停止。结束体验调用DELETE/me，立即清理内存与Cookie，并中止全部请求；不等后台purge结束才隐藏内容。

过期：任意操作410或事件到期，清空所有访客对话与草稿，取消请求，显示明确结束提示；不自动bootstrap并把旧输入发给新访客。用户再次主动开始/发送才申请新体验。多标签可用不含身份凭证/正文的BroadcastChannel通知清空；服务端截止始终最终兜底。

## 9. W5 — 增量、繁忙与错误

遵循 `long-poll-json-v1`：当前Session一个长轮询，wait<=20秒，response<=100条；上游timeout要比wait略长并有总界限，断开浏览器应abort对应upstream等待。不要用normal global fetch observer克隆读取无限响应来做日志。

按event_id/sequence去重；snapshot恢复cursor不丢中间消息。400/404/409/410/429/503按公共code本地化处理；错误体不得直接展示provider栈、路径或upstream原文。cursor过旧重新snapshot，不能无界拉取全部历史。

只有config.text_deltas=true且真实事件到来才显示增量。否则展示真实queued/starting/generating和最终答案，不分字播放完整答案冒充模型流。

瞬时重连使用有上限的backoff+jitter；遵循Retry-After。预算用尽显示当日限制，不几秒无限重试。首次200人同时发消息可能只有一部分接纳，UI必须能正确展示忙碌且保留未发送草稿，不声称全部同时工作。

Workbench不根据16/32/64GB标签增加Agent、改变G/W、重排模型任务或保存预算真相。它只呈现HASHI给本访客的公开状态和额度。约5秒的排队提示不能伪装成精确预计完成时间。

## 10. W6 — 隐私、内容安全和文案

Demo不上报聊天正文、输入按键、token、系统prompt或完整错误；默认不加载normal全量UI观测。新增观测只白名单 event type、时延、状态码、字节/数量和安全request id；内部header与bootstrap token响应禁止内容捕获。后台日志清理归HASHI，浏览器缓存/草稿归Workbench，不能互相假定对方清理。

Markdown使用现有安全renderer规则并实测：不执行raw HTML/script/事件属性；禁远程图片、embed和自动链接预取，禁file/local路径。仅允许安全http/https用户主动点击链接，noopener/noreferrer。模型返回HTML/代码也是不可信文字，不能执行。

新专用origin默认不注册service worker，动态API全部no-store，CDN也排除。使用单独hostname避免normal旧worker缓存干扰；不能为清Demo数据删除用户normal origin的存储。已有受影响旧Demo service worker需限定scope移除/更新，不全站盲清。

保留全部语言选项：en、ja、zh-CN、zh-TW、ko、de、fr、ru、ar。新文案先完整提供前四种，frozen locale采用明确English fallback，不覆盖其现有翻译；RTL、移动键盘和屏幕阅读器沿原策略验证。日文和中文保持礼貌，不做突然的口语降级。

需要的text keys至少包括：welcome、newConversation、sessionLimit、queued、starting、generating、stopping、busy、dailyLimit、expired、startAgain、endDemo、retentionNotice、noSensitiveData、unavailable。限制数字从后端config插入，不硬编码两个不同期限。

拟文案基线（实现时按实际策略插值）：

| locale | retention/safety notice |
|---|---|
| en | This is a temporary demo. Conversations are retained in this demo service for up to 24 hours and may be cleared after 30 minutes of inactivity. Please do not share sensitive or confidential information. External model services are used. |
| zh-CN | 这是临时演示。对话在本演示服务中最长保留24小时，闲置30分钟后可能提前清除。请勿提交敏感或机密资料。本演示会调用外部模型服务。 |
| zh-TW | 這是臨時示範。對話在本示範服務中最長保留24小時，閒置30分鐘後可能提前清除。請勿提交敏感或機密資料。本示範會使用外部模型服務。 |
| ja | 一時的なデモです。このデモサービス内の会話は最大24時間保存され、30分間ご利用がない場合は、それ以前に削除されることがあります。機密情報やセンシティブな情報は入力しないでください。外部のモデルサービスを利用します。 |

idle=0时删除相应提前清理句。不要宣称外部模型副本、SSD取证残留也在24小时全部消失；不声称免Cookie或识别真实个人。

## 11. W7 — 联调、部署与回滚

正常模式不变的前提下，部署专用production build/server；不用Vite dev server开放公网。Demo server固定连接同VM后台，缺少/不兼容Demo capabilities拒绝ready；只能显示服务不可用，不启用normal connection/grace fallback。

先本地真实HTTP/双浏览器联调，再在独立VM验证HTTPS Cookie、精确Origin、代理真实IP、no-store及长轮询缓冲/超时。Cloudflare/反向代理只映射Workbench Demo入口，不映射HASHI原始接口、Remote或admin；不需要Access注册/登录墙，也不自动修改现有Tunnel路由。

server与HASHI的资源、config、secret、logs和数据目录均隔离于日常部署。不复制日常secrets.json，不打开repo visibility，不新增public remote。全部运行参数示例化，端口与域名由部署者指定。

放量顺序：离线fixtures -> 两端真实localHTTP -> 独立VM少量真实模型canary -> 目标容量。模型调用/公网/服务启停均需后续明确授权，文档不是执行许可。

回滚关闭Demo公开路由和server接纳，与HASHI撤销lease并处理在途任务；再回退匹配版本。普通Workbench、Electron、Hub和日常HASHI不跟随重置。

## 12. 并行施工和完成条件

| Workbench工作包 | 可并行的后台阶段 | 完成条件 |
|---|---|---|
| W0 契约/入口审查 | H0 | 固定引用、依赖图、normal边界 |
| W1 专用build/server | H1 | normal入口未加载、敏感路由不可达 |
| W2 Cookie/client/security | H1-H2 | 同源、有限凭证、无身份自建 |
| W3 Simple/纯展示 | H2-H4 | 布局复用，零禁用副作用 |
| W4 Session/发送/恢复 | H2-H3 | 同key幂等、跨Session/epoch隔离 |
| W5 events/errors | H5 | 实际协议、诚实delta能力、有限重连 |
| W6 privacy/i18n | H4-H6 | 无内容持久化、四语完整、其余fallback |
| W7 end-to-end/release | H1-H6完成 | 实际双端证据、目标负载与正常回归 |

## 13. 原断言如何调整

保留normal完整功能、草稿同步、主题/Agent选择、语言、Remote HMAC、offline Canvas/Minato/Kasumi和兼容launcher测试。把“任何入口都加载完整controller”“任何模式都注册normal worker/草稿”“任何模式都必须Remote”的断言限定为normal，并新增Demo行为证明；不得为Demo删除正常保护。

不增加仅检查源码含 `demo` 字样的断言。测试真正的网络请求、storage写入、DOM交互、side effects和后台授权。重用滚动修复的行为测试，避免typing动画再把手机上滑拉回底部。

## 14. 本次状态

本页只有计划。本次没有运行npm install/build/test、没有新建运行.env、没有实际调用模型、没有改Cloudflare或启动任何应用。后续报告必须区分fixtures、真实HASHI联调、实机和公网验证。
