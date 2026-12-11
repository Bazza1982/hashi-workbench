# Workbench Shared Demo — Detailed Testing Plan

日期：2026-09-20
分支：`feature/demo-mode-20260920`
基线：`8bd45f215e6854297081a371d7a64e81544ebdf6`
状态：**设计中的测试，尚未实现或运行。**

参考：[实施计划](IMPLEMENTATION_PLAN.md)、[固定HASHI契约](https://github.com/Bazza1982/HASHI/blob/c0c3c6232c79ca578cc5901c2b0a152dfc6f1fa9/docs/demo-mode/CONTRACT.md)、[HASHI测试计划](https://github.com/Bazza1982/HASHI/blob/c0c3c6232c79ca578cc5901c2b0a152dfc6f1fa9/docs/demo-mode/TESTING_PLAN.md)。

## 1. 范围与证据原则

本次docs-only提交只检查文档、链接、版本/参数与Git diff。后续测试分开报告：pure policy、真实server HTTP、实际浏览器、fake HASHI契约、真实HASHI联调、实机/公开canary。mock回复、截图和HTTP200均不能单独证明租户隔离或真实runtime。

每个重要测试说明red原因：移除owner/epoch检查、忘记禁止normal route、取消草稿保护等临时mutation应使它失败。不要提交mutation，也不要只断言源文件含某个字符串。所有测试使用临时目录/实例，不读日常.env、secrets、connection registry或个人对话。

## 2. 建议测试结构

以下路径尚待实现：

```text
server/demo/config.test.js
server/demo/routes.test.js
server/demo/hashiClient.test.js
server/demo/cookie.test.js
server/demo/observability.test.js
src/features/demo-mode/demoPolicy.test.js
src/features/demo-mode/demoClient.test.js
src/features/demo-mode/demoText.test.js
playwright.demo.config.js
tests/demo-e2e/entry.spec.js
tests/demo-e2e/conversations.spec.js
tests/demo-e2e/isolation.spec.js
tests/demo-e2e/privacy.spec.js
tests/demo-e2e/mobile.spec.js
```

Node tests用于实际server与纯JS策略；React/JSX互动经真实Vite构建的Playwright页面验证，不假定Node能直接运行未转译JSX。新目录不会自动被现有 `server/*.test.js` 等glob覆盖，必须显式加入相应Demo脚本/CI。不要改normal测试默认语义来掩盖未收集。

## 3. 具体测试矩阵

### W-T01 — 独立build、入口与副作用

- production demo build只走demo.html/src/demo-main/DemoApp；运行页面证明没有挂载normal App/controller。
- 抓取初始网络：仅静态资源、公共config和持已有Cookie时me；不能访问normal agents/connections/backends/commands/transcripts/roster/drafts。
- 初次开页、刷新、React StrictMode、机器人GET和health均不bootstrap，不创建模型调用/Agent。
- Demo server实际启动后不装配normal server及其discovery/file/Canvas服务；用请求和dependency side-effect探针证明，不检查代码字符串代替。
- server固定服务dist-demo；尝试/.env、/state、/logs、源文件、路径穿越、encoded traversal不能取到内容。
- build产物不包含环境secret、service token、日常连接URL。未知/api路径不是返回SPA index的假200。
- normal build/入口脚本仍可用，不依赖Demo变量。

### W-T02 — 路由allowlist和固定后台client

通过实际HTTP监听器，不直接调用已绕开middleware的handler。

| 尝试 | 必须得到的结果 |
|---|---|
| 请求normal /api/agents、admin、v1、MCP、files、upload、Canvas、Minato、connections等 | 404/明确拒绝，后台零调用 |
| 伪造service/visitor/owner/agent/header、CF/forwarded头 | 不取得权限，不改变受信身份 |
| body/query指定upstream URL、path、model、tool或workspace | schema拒绝 |
| 正确Demo路径但错误method/encoding/内容类型 | 无越权转发 |
| backend返回redirect到另一host | client拒绝，凭证不跟随 |
| backend未配置/版本错误/normal profile/危险capability | unavailable，不fallback到normal连接 |
| 断开浏览器长轮询 | upstream AbortController及时取消 |

对server-only变量和listen配置做真实parser测试：空secret/样例secret、不安全origin拒绝ready。不要使用 `trust proxy=true` 为伪造真实IP测试放行。

### W-T03 — Cookie、bootstrap、Origin、CSRF

- 一个应用身份Cookie：`__Host-hashi-demo`，Secure/HttpOnly/Path=/、无Domain、SameSite=Lax；生产使用HTTPS测试。不是要求CDN所有第三方Cookie都不存在。
- HASHI内部visitor_token只被server取来Set-Cookie；公共JSON、console、network error、日志均无原token。
- 恢复不重新发满24小时TTL；测试剩余有效期和Cookie删除。
- bootstrap仅在首次实际发送时single-flight；双击/重试不调用两次已经有有效Cookie的领取。
- 缺/错Origin、CSRF、自定义client头、cross-origin form/JSON都无模型副作用；GET/me不续租。
- XSS不能通过document.cookie读身份；这不替代XSS防护，另见W-T07。
- 401/410不按IP恢复，不自动领新身份后重发旧输入。
- 丢失首次Set-Cookie/双标签初领不宣称exactly-once；验证server上限/孤儿回收，而非按IP合并。

### W-T04 — Simple UI和禁用功能的实际行为

使用真实浏览器交互与网络/存储spies：

- 只呈现HASHI返回的单一Agent；菜单保留三种现有Simple主题和语言，不能选择其他Agent/切normal layout。
- 修改normal localStorage layout/selectedAgent、URL参数、快捷键、DOM伪造按钮，不能加载normal能力或越权API。
- command输入、voice权限、模型选择、身份编辑、Canvas pin、共享上传、desktop bridge都无请求/副作用。附件选择/粘贴/拖放只可调用专用 Demo v2 attachment 路由；验证数量/大小、预览移除、attachment-only Run、失败重试、跨访客拒绝和发送/结束后的 object URL 释放。
- `commands=[]`或隐藏“+”不是完成证明；测试无getUserMedia、草稿sync、MCP、后台command请求。
- 文字输入保留复制、中文/日文IME、换行、键盘/触屏发送；组字期间Enter不误发送。
- Unicode code points与UTF-8总字节限制和后台一致，覆盖emoji/代理对、CJK和超长文本；模型零调用于拒绝输入。
- 切主题/语言不丢当前内存草稿，不改变lease/Session；只持久化不含对话的UI偏好。

### W-T05 — Session、Run、晚到回调

- 同一Agent新建两个真实Session，状态按lease_epoch+session_id区分；新建调用真实API，不是清空UI数组。
- A/B Session各放独特marker，交替snapshot/events不会串到当前视图；页面恢复只取自己未过期数据。
- 人工延迟A的poll，切B后再释放A响应；A不能覆盖B消息、typing、错误或结束状态，即使abort已经晚了。
- 同key同payload重试复用Run；网络断连后不换key重复调用模型；同key不同payload显示409。
- 后台对全访客一个未结束Run限制，切Session不绕过；UI根据实际409/429展示busy。
- cancel queued/starting/generating各状态；200返回但仍stopping不能伪装完成。
- expiry timer/410/DELETE：中止全部fetch、清message maps与drafts，禁止迟到回调复活；用户新动作才开新体验。
- 同一profile多标签共享Cookie；结束通知只广播无正文控制信号；不把不同浏览器contexts错误当共享身份。

### W-T06 — 协议、增量和错误恢复

- 使用固定schema commit与真实server响应验证DTO；契约版本未知/缺失fail-closed。
- 每个当前Session只开一个long poll（多标签仍遵守后端连接上限），wait<=20秒、page<=100、缓冲有界。
- sequence重复去重，snapshot/events交界不漏；旧cursor只恢复本Session，不能无界回放历史。
- text_deltas=false时不伪造逐字stream；true时处理真实delta/final，状态不冒充内部推理。
- 200/201/202/400/401/403/404/409/410/413/429/503逐类验证呈现。未知错误使用通用安全文案，不显示provider原文/栈/路径。
- Retry-After、backoff、jitter与次数上限生效；日预算耗尽不几秒重试；停止/卸载取消timer。
- API所有动态响应及错误no-store。只允许版本化静态文件被缓存。

### W-T07 — 存储、日志与内容安全

- 在prompt/response/token/csrf里注入独特测试marker，检查localStorage、sessionStorage、IndexedDB、CacheStorage、server草稿目录和日志：正文及凭证不持久化。
- UI偏好允许保留主题/语言，不能夹带agent/session/owner或草稿。清理Demo不删normal其他origin数据。
- 使用实际logger sinks测试error、timeout、bootstrap、body parse fail；默认不记录按键、全文、request headers、prompt、upstream response。
- 无normalservice worker注册；专用origin不受旧normalworker控制；对已有Demo缓存升级限定scope，不全站盲删。
- Markdown脚本/raw HTML/onerror/javascriptURL/fileURL/iframe/远程图片不能执行或自动发请求。只允许安全外链由用户点击，使用noopener/noreferrer。
- 在后台事件detail/error插入private markers，public UI/JSON不透传；schema白名单不是日志侧泄漏的替代检查。

### W-T08 — 四语、fallback、可访问性与移动

- 所有新增keys在en/ja/zh-CN/zh-TW有非空值；其余ko/de/fr/ru/ar使用明确fallback，不覆盖原翻译。
- 24h/idle值来自backend；idle=0时没有提前清理句。不存在保证外部模型副本也已删除的文案。
- 日文/中文尊重现有礼貌表达；状态无假精确完成时间，无虚假的模型思考过程。
- bright/dark/cli三种现有主题，桌面/手机窄屏，iPhone Safari目标实机canary另记。
- IME、移动软键盘、长回答、向上翻看历史时typing/new events不强制拉回底部；沿用既有scroll行为测试。
- 键盘菜单/Escape/focus、屏幕阅读器状态、RTL和100%-200%缩放，控制不遮挡输入。
- 不以截图相似度单独验收安全或功能；视觉截图只是补充证据。

### W-T09 — 正常模式回归和工程规则

必须保持normal Remote/shared-token HMAC、连接发现/选择、正常Agent管理/commands/voice/附件、草稿同步、roster/unread、现有Simple退出/Agent选择、offline Canvas/Minato/Kasumi和Electron/兼容launcher。

提取renderer或共享props后分别跑normal和demo真实行为。把仅适用于normal的断言加scope，不删掉它们让Demo通过。根AGENTS/README的运输规则更新仅记录用户批准的Demo例外，不能扩大到所有Workbench连接。

旧源码字符串/复制文档文案/fixture自我测试，应由对应网络、状态或用户行为测试替换；不能靠降低断言强度掩盖副作用。

## 4. 双仓库集成场景

以实际Workbench server +实际HASHI Demo Connector运行，fake model可以安排时延但不能替代PAO/Session/Worker。

| 场景 | 前台检查 | 后台对应 |
|---|---|---|
| 同IP两个独立browser contexts | Cookie/Agent/Session不同，互不可见 | H-T02 |
| 交换sid/rid/cursor/header | 统一错误且UI无B数据 | H-T02/03 |
| 一人两Session、Worker停启 | 原会话连续且不混入另一个 | H-T04/05 |
| 相同消息网络重试 | 单Run，UI无重复，费用无重复预留 | H-T04/09 |
| 到期时正生成/长轮询 | 清UI、迟到答案不回来 | H-T06/08 |
| prompt诱导tool/slash | 无浏览器/文件/运行副作用 | H-T07 |
| 清Cookie/重启/日预算用尽 | 正确限制，不无限自动重试 | H-T09 |
| 手动结束/后端清理失败 | 即刻不可见，后台pending真实记录 | H-T08 |

两个mock互相对接不算通过；证据必须包含后台原生session/run/engine binding和真实WorkerPID的脱敏关联。

## 5. 200在线与负载验证

默认200有效lease与最多3流/lease不等于可接纳600名访客。需要单独测试正常客户端一个活跃Session连接，以及恶意重复流达到上限后被拒绝。

| 测试 | 方法 | 验收重点 |
|---|---|---|
| idle-online | 200客户端保持/重连至少30分钟 | Node heap/handles有界，零空闲模型调用，不全开Worker |
| target steady | 200人平均每180秒发送，fake provider均值10秒，32GB profile | 实测端到端/排队时延，后台W32/G24不超限 |
| burst | 200人同时首次发送 | 正确接纳/排队/拒绝与Retry-After，不能承诺全成功 |
| slow clients | 慢读/切后台/中途断开 | 取消upstream、有限缓冲，其他人不受无限积压影响 |
| churn/soak | 入场/离场/过期/丢Cookie，至少60分钟 | 内存/磁盘/匿名槽位不持续泄漏 |
| backend faults | 429/503、DB慢、Worker失败、cleanup pending | UI不崩溃、不fallback、不暴露内部错误 |

记录双方SHA、协议、VM内存、W/G/Q、真实或fake provider、样本量、p50/p95/p99、error/reject率、Node event-loop延迟、heap、sockets/FD、请求中止时间、upstream次数和缓存量。区分模型服务时长和排队，不把fake10秒当真实速度。

后台拟SLO见HASHI测试计划；页面应在健康局域入口下快速显示静态界面和安全状态，具体首屏/交互SLO先在目标浏览器测基线再冻结。不能为达到“200在线”而关闭限流、授权或预算。

16GB只验证small W12/G8，32GB验证standard W32/G24，64GB为large W64/G48；三个profile都仍200槽位。此前100/300/600轻度在线是估算，不作为页面营销数字或实测结果。

## 6. 未来命令及发布gate

实现对应脚本后才运行：

```bash
git diff --check
npm run test:demo:server
npm run test:demo:ui
npm run build:demo
npm run test:e2e:demo
npm run test:server
npm run test:ui-policy
npm run build
```

按触及范围追加现有Kasumi/集成测试；不要无脑运行外部依赖live测试。正常repo依赖使用受支持Node版本和lockfile，不能为Demo顺便升级全部依赖。不存在的脚本/测试报告为未实现，而非skip后声称全部通过。

| Gate | 最小证据 | 当前 |
|---|---|---|
| W-G0 | docs-only diff，canonical契约引用，参数一致 | 文档交付时核验 |
| W-G1 | W-T01-03，专用入口/HTTP/Cookie安全 | 未执行 |
| W-G2 | W-T04-08，真实浏览器/隐私/多语 | 未执行 |
| W-G3 | W-T09 normal回归 | 未执行 |
| W-G4 | 上述真实双仓库场景 | 未执行 |
| W-G5 | 专用VM的200客户端与资源证据 | 未执行 |
| W-G6 | 经单独授权的HTTPS/Tunnel/少量真实模型canary | 未执行 |

公开前测试精确Origin、SecureCookie、可信代理链、no-store、长轮询timeout；只公开Demo入口，不能映射normal/HASHI admin端口。Cloudflare路由、真实模型费用、进程启停与实例操作都不在本次文档任务授权内。

## 7. 交付记录模板

```text
case/gate and date:
Workbench SHA / HASHI SHA / protocol schema SHA:
browser / OS / VM resources / capacity profile:
exact command / fake or real runtime components:
red reason + result / green result:
passed / failed / skipped / untested:
network/storage/log observations:
latency samples/percentiles, heap, workers, queue, spend:
normal regression results:
remaining blockers / live authorization reference:
```

不要提交真实Cookie、正文、模型凭证、私人截图或日常路径。fixtures安全通过不等于真实runtime通过；200页面连接成功不等于200并发生成；文档提交不等于任何gate已完成。
