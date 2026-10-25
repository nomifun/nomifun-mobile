# Mobile 与 Desktop 协议对接说明

当前审查基准为 2026 年 10 月 25 日的 nomifun-desktop v0.8.15，提交 `e18ad1c68`；Mobile 基于远端 v0.1.3（`c2f5048`）。审查对照 Rust 路由、严格请求 DTO、响应投影、事件生产代码和 Desktop renderer 的实际调用，覆盖连接与认证、WebSocket、会话、项目与文件、模型、定时任务、需求、伙伴、客服和 voice v1。

## 本次兼容性修复

| 范围 | 旧 Mobile 的问题 | 当前处理 |
| --- | --- | --- |
| 普通消息 | 使用直接 Turn admission，而新版普通输入先接受到 canonical 输入队列 | 使用 `POST /api/agent-sessions/:id/messages`，保留原幂等键和接受回执；接受不等于 Turn 已启动或已完成 |
| 会话暂停 | `turn.paused` 将输入永久锁在忙碌状态 | 重取权威 runtime，遵循服务端 `is_processing` 和 `can_send_message` |
| 消息历史 | 从可见首条消息推导下一页，遗漏过滤前的边界 | 使用服务端 `next_cursor`，继续读取全空的过滤窗口并检测重复游标 |
| 全局搜索 | 请求从 page=1 开始，跳过第一批结果 | 按服务端零基页码从 page=0 开始 |
| 定时任务 | 创建仍发送已退役的 `prompt` 和 `agent_type`，会被严格 DTO 拒绝 | 发送 `message`；展示和搜索使用 `agent_selection`、`model`、`agent_label` 与 `configuration_error` |
| 伙伴记忆 | 更新和删除未提供必填的 `expected_revision` | 携带用户所见 revision，409 保留草稿、刷新列表并显示 Modal 内联冲突提示 |
| 伙伴形象 | 仍提供服务端已退役的 `ink`，保存后被静默改回默认形象 | 创建选项使用当前 `mochi/bolt`，支持展示 `custom` |
| 模型输入限制 | 全量编辑和启停会清空 `input_constraints`；视觉选择忽略图片禁用 | 完整往返保存，提供跟随协议/允许/禁用三态，协议发现保留用户限制 |
| 默认 ASR | `auto_send` 与当前 `autoSend` 字段不符，编辑丢失偏好 | 使用 `autoSend` 保留明确的 true/false |
| 完成通知 | 取消、暂停、无回复、不可确认及 cron skipped 被当作成功 | 回复通知依据 `turn_outcome`，任务通知依据 `ok/error`；没有完成证据时不发成功通知 |
| 通知订阅 | 异步初始化未完成时退出，旧初始化仍会注册，重连后通知重复 | 初始化按代际失效，退出后不能恢复旧订阅，初始化失败可重试 |

连接协议版本仍为 2，身份与数据代际校验、认证续期、WebSocket 心跳及重连协议保持一致。voice 生成类型与 Desktop 独立 JSON schema 的内容一致（Windows 换行差异不作为协议变化）。需求、客服、项目与文件的现有请求字段已逐项检查；新增 Desktop 管理功能不在 Mobile 现有功能兼容范围内。

## 模型管理差异及处理

| 范围 | 当前核心服务契约 | Mobile 处理 |
| --- | --- | --- |
| 模型数据 | `provider → models → capabilities`；保存模型为完整替换 | 创建、编辑、启停均保留别名、描述、排序和全部能力配置；响应中的健康信息和时间戳不会进入写请求 |
| 模型用途 | 新增 `music_generation` | 添加音乐用途、协议清单、能力编辑和中英文文案 |
| 用户可编辑特征 | 仅 `vision_input`、`web_search`、`audio_input`、`video_input`，且仅允许 Chat 声明 | 删除已退役的技术特征输入；非 Chat 写入空 traits |
| 运行时技术能力 | 工具调用、推理、流式输出的负面检测结果归 `health.unsupported_technical_capabilities` | 显示检测结果；需要技术能力的选择器按该事实过滤，缺失负面证据时保持乐观支持 |
| 输入能力选择 | 由已配置的 Chat adapter 决定输入编码能力 | 与 Desktop 的选择器规则一致，不根据模型名称猜测，也不因为缺少目录 traits 隐藏支持的 adapter |
| 模型别名 | `display_name` 与调用用的 `model` 分开 | 编辑及管理、默认模型、会话、伙伴、客服展示别名；所有命令继续发送模型 ID |
| 上下文及输出 | `context_limit`、`output_limit`、`compaction_threshold_pct`；上下文口径可为 input only 或 combined | 正整数校验；Chat 压缩阈值校验 50–95，缺省由服务端处理；完整保留上下文口径元数据 |
| 模型目录 | `tasks_source`、`output_limit`、`token_limit_sources`、`catalog_source` | 采用明确声明的用途与限制，展示限制及来源；不将推测的用途当作已确认能力 |
| 官方默认配置 | `/api/model-protocols` 按精确 model 返回 `model_defaults` | 每个模型独立请求；新模型可采用建议；已保存值、用户修改及明确清空不会被重新填入 |
| 自动值来源 | 文档、目录、用户输入的所有权不同 | 切换模型释放原模型自动值，切换协议释放协议专用自动参数；后到的供应商目录可替换仍由文档拥有的限制 |
| 协议发现 | 核心服务返回候选状态、证据和实际验证的完整 capability | 改为显式触发；展示可能计费提示；应用服务端返回配置后仍需保存；连接、模型、参数或账号变化使旧结果失效 |
| 连接探测 | `probe-connection` 仅代表端点可达性 | 保留为供应商连接诊断，明确提示其验证范围；移除以端点可达性自动认定模型协议可用的逻辑 |
| 模型网关 | 独立控制面及原子连接更新 | 支持运营方核对、目录选择导入、账户查询、同步和连接修改；禁用服务端不支持的普通连接编辑入口 |
| 网关数值 | 财务、配额及速率使用十进制字符串，支持完整 int64 范围 | 保持字符串，使用整数运算显示，区分缺失值和零 |
| 凭据 | 只写；修改时缺省表示保留；跨源网关修改要求新 key | 凭据只放请求正文；改变目标先清空旧输入、重取运营方；由核心服务校验和执行连接迁移 |
| 多端配置变化 | `providers.changed` | 刷新供应商、模型、连接及默认项；会话、客服等共用同一供应商缓存 |

Mobile 只负责表单、请求和状态展示。网关导入、同步合并、协议转换、Agent 验证、工具重放、模型调用和上下文压缩策略仍由核心服务执行。

## 关键接口

| 操作 | HTTP 接口 |
| --- | --- |
| 精确模型协议清单 | `GET /api/model-protocols?preset=…&task=…&model=…` |
| 新供应商草稿的协议发现 | `POST /api/providers/discover-model-protocols` |
| 已保存供应商的协议发现 | `POST /api/providers/:provider_id/discover-model-protocols` |
| 完整保存模型 | `PUT /api/provider-models` |
| 模型实际健康检查 | `POST /api/agents/provider-health-check` |
| 网关运营方及目录预览 | `POST /api/providers/model-gateway/meta`、`catalog` |
| 网关原子创建 | `POST /api/providers/model-gateway/create` |
| 已保存网关运营方及账户 | `GET /api/providers/:provider_id/model-gateway/meta`、`account` |
| 网关目录同步 | `POST /api/providers/:provider_id/model-gateway/sync` |
| 网关连接原子修改 | `PUT /api/providers/:provider_id/model-gateway/connection` |

API 请求地址继续遵守 H5 同源、Native 使用当前连接绝对地址的规则，没有新增固定服务端地址。

## 其他功能审计

上述差异之外，继续保留下列已对齐的会话行为：

- `tips.content` 为空时，仍展示 `user_input_request.question` 及 `remaining_work`。
- 展示服务端明确返回的取消、暂停和结果不可确认终态。
- 停止请求携带 `expected_turn_id`；输入尚未返回时等待该次接受回执，以原始输入身份取消其源，且绑定原连接代际，防止延迟请求取消其他输入。
- 新建时的默认模型由核心服务准备官方 Agent 的现役接口解析；Mobile 不再读取安装默认值并自行挑选或向两个创建请求重复注入模型。已准备的 Preset 与创建幂等键在回执未知时保持不变。
- `PUT /api/agent-sessions/:id/model` 同时支持既有无模型会话的首次绑定及更换模型。核心服务从原冻结 Revision/Snapshot 派生，保留资源、非模型配置与历史；相同有效配置重复选择不增加绑定版本。
- 模型绑定与不兼容推理强度的清理由核心服务原子提交。命令失败只反馈给发起操作，不写入 Mobile 的详情读取错误；成功响应直接更新共享会话实体，无需额外 GET 才能生效。

Desktop 新增的应用托管、浏览器、审批和知识回写管理界面属于新增产品能力，本次没有在 Mobile 新增这些页面。

Mobile 伙伴总览和设置现已复用现有 `PATCH /api/companion/companions/:id`，支持主对话、备用、视觉、语音识别、语音合成、学习和进化模型的选择、清除及回显，不需要修改 Desktop。每次只发送目标槽位，TTS 音色可明确设置、恢复供应商默认或保留；清除 ASR/TTS 恢复全局设置，清除独立视觉槽恢复主模型能力。修改伙伴默认不会切换已有 Session，当前会话模型仍通过现有聊天页修改。

模型候选使用共享供应商目录，区分未加载、空目录和请求失败；失效引用保留展示。伙伴写操作按当前连接代际串行执行，保存后以已确认 profile 更新显示并重取详情与列表；PATCH 返回值不冒充含 `status` 的详情。无调用的伙伴读取包装、旧模型展示 helper 和客服旧模型目录 API 已清理。复验命令和 UI fixture 的证明范围见 [TESTING.md](TESTING.md)。

## 代码入口

- `src/features/models/types.ts`：当前 DTO、manifest、目录和网关类型。
- `src/features/models/wire.ts`：严格写请求字段白名单。
- `src/features/models/protocol-api.ts`：可注入 transport 的协议发现及网关 API。
- `src/features/models/advanced.ts`、`protocol-discovery.ts`：表单序列化、校验及默认值来源。
- `src/features/models/components/`：模型编辑、协议发现及网关界面。
- `src/features/models/hooks.ts`、`selectors.ts`、`presentation.ts`：共享缓存、任务筛选和显示名称。
- `src/features/sessions/turn-cancel.ts`、`stream.ts`：按轮次取消和事件展示。

核心服务的权威定义在相邻 desktop 仓库的 `crates/backend/nomifun-api-types/src/{provider_model,model_task,model_protocol,model_protocol_discovery,model_gateway}.rs`；实际路由和校验在 `nomifun-system`。后续对齐应先核对这些定义，再核对 Desktop renderer 的调用，不从历史研究文档推导当前写协议。

## 验证结果和复验

2026-10-25 本地验证通过：

- `bun run check`：TypeScript、704 个测试和 i18n 通过。Bun 跳过的 8 项 Node 专用测试另用 `node --test scripts/voice-web-server.test.mjs` 验证，8 项通过；该 Node 命令另外跳过仅针对不支持 Bun WebSocket 代理的环境检查。
- `bun run export:web`：53 条静态路由导出成功；未执行 Android/iOS 真机或新一轮浏览器交互验收。
- 三份 e2e TypeScript 配置均通过独立类型检查。
- 当前 Desktop 认证模式 HTTP 实服：模型 16 项、会话 8 项、业务 10 项，共 34 项通过，自建数据清理成功。
- 模型验收包含输入限制三态的编辑/启停/发现保留、ASR `autoSend` 往返、本机上游流式工具重放、健康检查、音乐能力和网关全部控制面。
- 会话验收包含 CRUD/分页、普通输入 accepted/replay/blocked、零基 literal search、阻塞输入 Stop 的 409 拒绝、按 queue version 和 source ID 移除、同键重放仍返回原已取消输入。重放会短暂重新调度原输入准备，验收等待权威状态稳定后再断言。
- 业务验收包含任务创建/编辑、记忆编辑/置顶/归档/恢复/删除及旧版本 409、需求和客服配置/笔记。
- 额外一次性连接验证 8 项通过：协议发现、设备登录、Bearer 续期、身份与数据代际、JWT WebSocket 子协议、`name/data` 心跳、设备自撤销和实际 `DEVICE_REVOKED` 错误分类。当前 live invalidation 关闭码为 1000；Mobile 重新连接前的 HTTP 校验识别撤销，不能将所有普通关闭都当作认证过期。
- 首次 HTTP 快照与 WebSocket 就绪之间的更新窗口通过隔离 hook 回归验证：27 个活动业务缓存键在 `ws.ready` 和 `ws.reconnected` 均重读。队列通知、HTTP ACK 乱序与旧会话回写也有专项回归。

实服使用三个独立数据目录和本机模拟上游，没有真实模型密钥或云推理费用。它证明当前 HTTP、序列化和事件边界，不代表真实供应商在线或设备媒体效果。

复验先在 Desktop 运行 `cargo build --locked -p nomifun-web`。用三个认证模式 `nomifun-web --api-only --host 127.0.0.1` 实例分别监听下列测试端口，并将 `--data-dir`、`NOMIFUN_WORK_DIR` 指向对应的新建测试目录。runtime cache 和日志保存在各自 data 目录中。不要指向已有用户库。三个脚本使用不同测试账号，分别在独立安装上执行：

```powershell
bun run check
bun run typecheck:e2e-models
bun run typecheck:e2e-sessions
bun run typecheck:e2e-business
bun e2e/models-contract.mts --backend-url http://127.0.0.1:18087 --data-dir .tmp-e2e/compatibility-review/models/data
bun e2e/sessions-contract.mts --backend-url http://127.0.0.1:18088 --data-dir .tmp-e2e/compatibility-review/sessions/data --report .tmp-e2e/compatibility-review/sessions/report.json
bun e2e/business-contract.mts --backend-url http://127.0.0.1:18089 --data-dir .tmp-e2e/compatibility-review/business/data --report .tmp-e2e/compatibility-review/business/report.json
node --test scripts/voice-web-server.test.mjs
bun run export:web
```

脚本核对 loopback、`port.json` 和隔离目录后才写入，只清理自身创建的数据。报告保存在 `.tmp-e2e/compatibility-review/` 各测试目录。测试数据和报告均为忽略的本地产物。

本机 Windows debug HTTP host 在默认主线程栈下组装 router 时溢出。验收复制构建产物到忽略的测试目录，仅对该副本执行 MSVC `editbin /STACK:67108864,1048576` 后正常运行。Desktop 源码和原始构建产物均未修改。这是本次实服运行条件，不是 Mobile 的运行时依赖。
