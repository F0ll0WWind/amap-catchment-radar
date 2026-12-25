# 商圈客源重叠与竞争诊断 · LongCat + 高德 MCP 空间智能体

2026 高德空间智能开发者大赛「探图者计划」· **形式 B（AI 应用）**

输入一个目标商圈与 1–2 个对标商圈（或直接说一句业务问题），回答：**两边到底有多少同一批设备共同到访、通勤距离远不远、谁的基本盘更独立、画像像不像、属于哪种竞争关系，以及招商/运营该怎么应对。**

![诊断看板与 AI 解读](docs/screenshots/final.png)

![采样圆地图与交叉到访结构](docs/screenshots/compare.png)

---

## 一、为什么不用传统的“外流率”

传统选址看板只回答“这里有多少人流”，或用「活跃占比 ÷ 常驻占比」冒充人群留存率。本项目放弃这类推断，只使用可严格复核的口径：**同一日期、同一采样半径下，千舆单点客群画像与多地点合并去重画像的包含—排斥关系，再叠加高德 MCP 实时路网通勤耗时进行可达性校验。**

```
共同到访设备数  = N目标 + N对标 − N合并去重并集
本目标交叉到访率 = 共同到访设备数 / N目标   （目标设备中同期也到过对标圈的比例）
反向交叉到访率   = 共同到访设备数 / N对标
重叠系数 Jaccard = 共同到访设备数 / N合并去重并集
```

画像相似度 = 年龄分布相似度与消费等级分布相似度的均值（分布相似度 = 1 − L1 距离的一半），**不使用年龄×消费独立假设**。

---

## 二、核心亮点

1. **真实去重、公式公开**：底层使用千舆 `traffic-profile` 与多地点合并去重算子 `crowd-profile`；地图上画出的圆圈就是参与计算的采样圆，参数即所见。
2. **三维关系判断（重叠 × 画像 × 通勤可达）**：除重叠与画像外，自动调用高德 MCP 公交地铁（`maps_direction_transit_integrated`）与驾车（`maps_direction_driving`）实时路径规划，按公交门到门耗时做可达性分层（≤25 / 26–45 / >45 分钟），防止把“相距 20km、公交 1 小时”的共同到访误判成紧邻抢客。
3. **LongCat-2.5 工具型 Agent 直连高德 MCP**：
   - Agent 同时挂载 **4 个本地业务工具**（坐标核实、去重重叠与通勤测算、周边业态供给、预置案例）与 **4 个高德 MCP 官方工具**（`tools/list` 动态获取工具名与参数 schema：`maps_direction_transit_integrated`、`maps_direction_driving`、`maps_distance`、`maps_around_search`）。
   - 大模型在推理中可**直接发起 MCP `tools/call` 调用**，链路 trace 明确标注 `amap-mcp`；返回模型前统一压缩精简（公交按耗时升序选最快方案，不盲取数组第 0 条），节省 token 且避免误读慢方案。
   - 服务端百分比核验（不一致自动修正一次，仍不一致回退确定性摘要）；模型异常时降级本地规则解析地址并继续真实千舆去重计算。
4. **四种以上关系分档，阈值现场可调**：按「重叠系数 Jaccard × 画像相似度」划分关系类型；页面手动改阈值毫秒级本地重判（0 千舆积分），也可让 AI 改参重算。
5. **成本与稳定性工程**：严格坐标匹配缓存（固定日期默认保留 30 天）、MCP 结果共享缓存、并发任务去重、高德 Web API 全局 QPS 限速与退避、千舆每日 submit 预算上限、MCP 周边搜索单轮次数保护、异步进度轮询、预置快照本地秒开。

---

## 三、预置真实案例（统计日期 20261217，半径 1500m）

| 预置案例 | 真实重叠结果摘要 | MCP 通勤校验（公交 / 驾车参考值） | 关系分类 |
|---|---|---|---|
| 华强北 vs 深圳会展中心 / 大运中心（一对二） | 对会展中心 J=44.6%、相似度 98.0%；对大运 J=28.6%、相似度 92.5% | 会展：约 29 分 / 12 分；大运：约 62 分 / 36 分 | 直接竞争 vs 偏好分化（且大运属远距跨区） |
| 深圳大运中心 × 华强北 | 交叉到访率 82.1% / 30.5%，重叠系数 28.6% | 约 59–62 分 / 33–36 分（实时路况浮动） | 客群重合·偏好分化（非近邻抢客） |
| 北京三里屯太古里 × 朝阳大悦城 | 共同到访 290,694 台，重叠系数 35.1% | 约 33 分 / 27 分 | 同偏好·中度重叠（跨城市验证） |

> 点击预置按钮读取本地真实结果快照（0 外部请求、0 新积分）；点击「参数测算」或用 AI 指定新商圈时走真实任务链路。开发调优与多轮 AI 测试全程仅消耗 **5 次千舆 submit**，其余测试均在“千舆预算=0（仅允许缓存）”模式下完成；MCP 路径查询只消耗高德开放平台基础 LBS 流量配额（不耗千舆积分）。

---

## 四、快速开始

环境要求：Node.js ≥ 18（使用内置 `fetch`）。

```bash
npm install
cp .env.example .env     # Windows PowerShell: Copy-Item .env.example .env
# 编辑 .env 填入下方环境变量
npm start
# 浏览器打开 http://localhost:3000
```

### 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `AMAP_WEB_KEY` | 是 | 高德 Web 服务 Key（POI 搜索、地理编码、周边 POI，同时作为高德 MCP Server 鉴权 Key） |
| `QY_TOKEN` | 是 | 千舆开放 API Token（HTTP 头 `key`，消耗千舆积分；只有任务 submit 计费） |
| `QY_API_BASE` | 否 | 默认 `https://aicloud.amap.com/rest/api/qianyu` |
| `QY_PROFILE_DATE` | 否 | 客群统计日期 `YYYYMMDD`，默认 `20261217` |
| `LONGCAT_API_KEY`（或 `LLM_API_KEY`） | 是（AI 对话） | LongCat 大模型 Key，仅服务端使用；未配置时自动走规则解析+真实千舆测算兜底 |
| `LLM_BASE_URL` | 否 | 默认 `https://api.longcat.chat/openai/v1` |
| `LLM_MODEL` | 否 | 默认 `LongCat-2.5` |
| `LLM_THINKING` | 否 | `enabled`（默认）或 `disabled` |
| `AMAP_JS_KEY` | 建议 | 前端高德地图 JS API Key；未配置时自动降级为 SVG 采样圆示意图 |
| `AMAP_JS_SECURITY_CODE` | 否 | 高德 JS API 安全密钥 |
| `QY_CACHE_TTL_HOURS` | 否 | 固定日期千舆结果缓存时长（小时），默认 720（30 天） |
| `QY_DAILY_SUBMIT_LIMIT` | 否 | 每日千舆 `submit` 总预算上限，默认 150；设 `0` 表示只允许命中缓存（仅测试用） |
| `ADMIN_TOKEN` | 生产建议 | 管理口令；生产环境未配置时，删除记录、清日志默认关闭 |

---

## 五、主要接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/health` | 服务状态与高德 / 千舆 / MCP / LongCat 配置状态 |
| GET | `/api/competition/presets` | 预置案例元数据列表 |
| GET | `/api/competition/presets/:id` | 读取预置真实结果快照（本地优先，零新积分） |
| POST | `/api/competition/jobs` | 创建自定义客源重叠与通勤校验异步任务：`{target, peers, radius}` |
| POST | `/api/agent/jobs` | 创建 LongCat Agent（含 MCP 工具箱）异步对话任务：`{sessionId?, message}` |
| GET | `/api/jobs/:id` | 轮询任务进度、工具调用 trace（含 `provider`）、测算结果与 AI 回复 |
| POST | `/api/competition/reclassify` | 基于已保存指标按新阈值本地重分类（0 千舆积分） |
| GET | `/api/plans` / `/api/plans/:id` | 历史摘要列表 / 只读完整记录（支持 `/?plan=<id>` 分享回看） |
| GET | `/api/log?limit=100` | 高德 Web API、高德 MCP、千舆接口调用日志 |

---

## 六、目录结构

```
server/
  index.js        # Express 入口（先加载 .env 再加载业务模块）
  routes.js       # 业务 API、异步任务、限流、管理员防护
  jobs.js         # 通用异步任务管理（进度回调、去重、并发上限）
  overlap.js      # 包含—排斥重叠、画像相似度、关系分档、MCP 通勤可达分层
  mcp-bridge.js   # MCP tools/list 动态 schema、Agent MCP 工具桥、结果压缩与共享缓存
  agent.js        # LongCat 工具循环、MCP 工具分发、数字核验、规则兜底
  llm.js          # LongCat / OpenAI 兼容 Chat Completions 客户端
  presets.js      # 预置真实案例与本地快照优先读取
  qianyu.js       # 千舆异步任务封装（traffic-profile / isochrone / crowd-profile）、缓存与预算
  amap.js         # 高德 Web API 封装（POI 优先定位 + 地理编码兜底、全局节流与 QPS 重试）
  mcp.js          # 高德 MCP JSON-RPC 客户端（initialize / tools/list / tools/call）
  store.js        # 本地快照持久化与去重列表
public/
  index.html / app.js / style.css
test/
  diagnose.test.js
docs/
  方案文档.md / 方案文档.docx / 能力清单.md / 演示脚本.md / 提交清单.md
```

---

## 七、测试

```bash
npm test
```

当前包含 **16 项测试**，覆盖画像解析、千舆缓存隔离、合并键无序性、兴趣点优先与跨城参数、包含—排斥重叠与异常截断、关系分档六种组合、圆几何相交、AI 数字核验、消息协议裁剪、模拟模型工具循环，以及 **MCP schema 转换、公交最快方案排序修正、可达性分层和 Agent 调 MCP 工具链（含 `amap-mcp` trace 断言）**。所有测试不消耗千舆积分或大模型 token（外部模型与传输均注入模拟对象）。

---

## 八、首次部署与缓存预热（供后续上线使用）

1. 服务器配置好 `.env` 后执行 `npm install --omit=dev`。
2. 二选一准备预置缓存：
   - 直接把本地已生成的 `data/qianyu-cache.json` 和 `data/plans/` 通过 scp 上传到服务器同目录（推荐，**0 新千舆提交**）；
   - 或在服务器执行 `npm run seed:presets`，现场拉取并落盘 4 组预置真实结果（未命中部分会消耗千舆积分）。
3. 生产环境设置 `ADMIN_TOKEN` 和合理的 `QY_DAILY_SUBMIT_LIMIT`（默认 150，**不要设成 0**，否则评委指定新地址时会被预算保护拦截）。Nginx 反代建议加 `proxy_read_timeout 600s;` 和 `proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;`。用 `pm2 start ecosystem.config.js` 启动。

---

## 九、合规与数据口径说明

- 客群指标为千舆脱敏聚合的**设备数**，不等同于自然人数、客流量或消费人数。
- 「交叉到访 / 共同到访」仅表示统计期内在两个采样范围均出现过的去重设备，不区分先后顺序，不证明因果或消费流失。
- 公交/驾车分钟数为高德 MCP 中心点间路径规划参考值（随实时路况浮动，公交门到门含接驳步行），不代表个体出行时间。
- 当两个圆形采样区本身几何相交超过 5% 时，页面与文档会提示部分重叠来自空间围栏重叠。
- 高德 POI 搜索与高德 MCP 路径/POI 工具消耗开放平台对应月配额；千舆画像与合并任务消耗千舆积分；LongCat 消耗模型 token。三者独立管理。
