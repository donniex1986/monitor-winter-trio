# 岁寒三友 → CF-Server-Monitor 移植说明

源主题：[52Lxcloud/monitor-winter-trio](https://github.com/52Lxcloud/monitor-winter-trio)（凉心，MIT），
写意水墨风（竹 · 梅 · 松三境），React 19 + Vite + Tailwind 4 + TypeScript。
原主题是给 monitor-probe/monitor（Rust hub）做的；本移植只重写数据层和配置层，
外观（水墨画景、宣纸/玄墨双色、三境、题跋）原样保留。

目标面板：CF-Server-Monitor V2.8.8 Beta1（Cloudflare Workers + D1），
https://mb.12191315.xyz ，fork：donniex1986/CF-Server-Monitor。

## 改了哪些文件

| 文件 | 改动 |
| --- | --- |
| `src/lib/cfsm.ts`（新增） | CFSM 客户端：`/api/config`、`/api/servers`、`/api/server`、`/api/history/all`、`/api/theme_options`、`/api/ws`（batchUpdate）、JWT Bearer、Turnstile；字段映射（见下表） |
| `src/lib/pingStore.ts`（新增） | 三网延迟本地缓存：`/api/servers` 的 2 小时窗口做种子，WS 实时样本累积 |
| `src/lib/api.ts` | 重写：Node.id 改字符串；`useNodes` 走 CFSM 引导+快照+WS+5 秒轮询兜底；`history()` 走 `/api/history/all`；删掉 Monitor 的 `/api/nodes`、`/nodes/{id}/metrics`、gzip WS |
| `src/lib/config.ts` | 配置从 `/api/config.theme_options` 读；新增 `saveConfig()`（POST `/api/theme_options`，与现有键合并后整体保存）；新增 `configFields()` 供设置面板用 |
| `src/lib/admin.ts` | 删掉 Monitor 后台同页交接（preload/openAdmin、fetch 拦截）；只留站点/节点快照 |
| `src/App.tsx` | 路由改哈希（`/#/server/:id`，tab 用 `?tab=latency`）；站点信息来自 `/api/config`；后台入口改普通链接 `/admin#/admin`；页脚加 Powered by CF-Server-Monitor；新增主题设置按钮；匿名访客历史只开 1 天范围 |
| `src/components/CardPing.tsx` | 延迟数据源改 pingStore（不再每节点轮询历史接口）；`useNodePing`/`usePingRanks`/`useFleetPingSummary` 改字符串 id |
| `src/components/NodeDetail.tsx` | 历史查询改新 `history()` 签名；History 类型从 `api.ts` 导入；今日流量缺失显示"—" |
| `src/components/Hero.tsx`、`NodeCard.tsx` | 今日流量缺失显示"—"（总览里三者都缺才显示"—"） |
| `src/components/PineStatus.tsx` | `onOpen` 的 id 改字符串 |
| `src/components/ThemeSettings.tsx`（新增） | 主题设置面板：访客本地调节 + 管理员"保存为全站默认" |
| `src/components/TurnstileGate.tsx`（新增） | Turnstile 验证门（站点开启 Turnstile 且访客未验证时） |
| `src/lib/filter.ts` | 默认排序改字符串 id 比较；ping 排序键改 `Map<string, …>` |
| `src/main.tsx` | 删掉后台交接的 unmount 注册 |
| `index.html`、`public/` | favicon、apple-touch-icon、boot.js 移到 `public/assets/`（CFSM 主题只反代 index.html 与 assets/，根目录文件 404） |
| `vite.config.ts`、`src/components/Flag.tsx` | 国旗改发到 `assets/flags/`、引用 `/assets/flags/XX.svg`；开发代理变量改 `CFSM_URL` |
| `scripts/dev-hub.js` | demo 站改仿 CFSM：`/api/config`、`/api/servers`、`/api/server`、`/api/history/all`、`/api/ws`（batchUpdate）、POST `/api/theme_options`；30 个演示节点，字段按 CFSM 形状（货币符号、MB 内存、字符串 load_avg 等） |
| `scripts/dev-demo.js` | 配置注入改走 `/api/config.theme_options`（经 dev-hub 的 demo:config） |
| `theme.json` | 三网延迟的 help 文案改"面板后台开启三网详情"；其余字段声明不变 |
| `src/lib/api.test.ts`、`src/lib/filter.test.ts` | 测试改字符串 id；新增映射测试（用老板香港节点的真实 `/api/servers` 对象） |
| `scripts/pack.mjs` | 未动：它是 Monitor 的打包格式，CFSM 不用 |

## 字段映射表

| 主题内部 Node | CFSM 来源 |
| --- | --- |
| `id` | `id`（UUID 字符串；原数字 id 已全改字符串比较/key/路由） |
| `name` / `sort` / `public` | `name` / `sort_order` / `is_hidden !== "1"` |
| `country` / `group` | `region`（如 HK）/ `server_group` |
| `online` / `last_seen` | `is_online`（缺失时按 `last_updated` 5 分钟阈值算）/ `last_updated` |
| `metrics.cpu` / `load` | `cpu` / `load_avg` 字符串 `"0.10 0.20 0.30"` 解析（容忍换行） |
| `metrics.mem_total/used`、`swap_*`、`disk_*` | `ram_total/used`、`swap_total/used`、`disk_total/used`，**MB → 字节（×1024²）** |
| `metrics.net_rx/tx` | `net_in_speed` / `net_out_speed`（字节/秒） |
| `metrics.total_rx/tx`、`month_rx/tx` | `net_rx/net_tx`、`net_rx_monthly/net_tx_monthly`（字节） |
| `metrics.tcp/udp/procs` | `tcp_conn` / `udp_conn` / `processes` |
| `metrics.uptime` | `(now − boot_time) / 1000` 秒（`boot_time` 是毫秒字符串） |
| `price` / `currency` | `price` 字符串转数字 / `currency` **符号转 ISO 代码**（¥→CNY、$→USD、€→EUR、HK$→HKD…未知符号原样保留） |
| `billing_cycle` | `month→monthly`、`quarter→quarterly`、`half_year→semiannual`、`year→yearly`、`two_years→biennial`、`three_years→triennial`、`four_years→48m`、`five_years→60m` |
| `expires_at` / `expires_in` | `expire_date`（`YYYY-MM-DD`）/ 由此算天数 |
| `traffic_limit` | 面板存 **GB 数字**（文档示例的 `"1TB"` 只是示例；带单位的字符串也认）→ 字节；空 = 不限 |
| `traffic_mode` | `traffic_calc_type`：`total→sum`、`ul→up`、`dl→down`、`max→max` |
| `traffic_reset_day` / `traffic_base` | `reset_day` / 固定 1024 |
| `month_used` | 按 `traffic_mode` 从 `month_rx/month_tx` 算（sum 相加、up 上行、down 下行、max 取大） |
| `os` / `kernel` / `arch` / `cpu_name` / `cpu_cores` / `agent_version` | `os` / `kernel_version` / `arch` / `cpu_info` / `cpu_cores` / `agent_version` |
| `day_rx` / `day_tx` | **无来源**，留空，界面显示"—" |
| `hostname` / `ip` / `remark` / `public_remark` / `virt` | **无来源**：面板只给 `ip_v4`/`ip_v6` 可达标志（不是地址）、不返回管理端备注；`virt` 固定 `"none"` |

历史（`/api/history/all?id=&hours=` 行 → 主题 History）：

| 主题 History | CFSM 行 |
| --- | --- |
| `metrics[].ts` | `timestamp` 毫秒 → 秒 |
| `cpu` / `mem_used` / `disk_used` / `net_rx` / `net_tx` / `swap_used` / `tcp` / `udp` / `procs` | `cpu` / `ram_used`（MB→字节）/ `disk_used`（MB→字节）/ `net_in_speed` / `net_out_speed` / `swap_used`（MB→字节）/ `tcp_conn` / `udp_conn` / `processes` |
| `ping[]`（task_id 1=电信、2=联通、3=移动、4=BGP、5-8=自定义节点） | `ping_ct/cu/cm/bd/node_1..4`：`false`/`"false"`=未配置（不产生点）；`0`=无数据（不产生点）；`null`=超时（latency null 的点）；`>0`=毫秒 |
| `probes` | 站点配置的自定义探测名；自定义节点只在服务器配了目标时才列入 |
| `loss` | 各行 `loss_*` 的均值（近似值，见下） |
| `cpu_max` / `net_rx_max` / `minutes` / `step` | **无来源**，缺失 |

## 因接口限制做的降级

1. **延迟时间范围**：面板只给最近 2 小时窗口（`/api/servers` 的 ping/loss 数组，
   后台开启三网详情时才有，最多 20 点）。卡片与详情页的延迟条不再轮询历史接口，
   而是种子 2 小时 + WS 实时累积（每节点每探测最多留 24 小时）。`ping_hours` 选 6/24 小时时，
   条上只有种子 2 小时加页面打开后累积的部分，**不编造、不轮询**。设置面板里有这句说明。
2. **当日流量**：面板不提供，Hero 总览、卡片、详情页的"今日流量"显示"—"。
3. **历史范围**：面板只保留 7 天；详情页范围因此是 1/6/24 小时/7 天，
   匿名访客超过 24 小时接口会 401，所以匿名只给 1/6/12/24 小时（登录后给 7 天）。
   另：历史没有峰值（`cpu_max`/`net_rx_max`）和在线率条（`minutes`/`step`），对应位置为空。
4. **窗口丢包率**：面板的 loss 是每桶百分比，主题的窗口丢包取各行均值，是近似值；
   实时样本的丢包同理累积均值；一次超时且无显式 loss 值时按 100% 计。
5. **主机名/地址/私有备注/虚拟化**：面板接口不返回，详情页对应行不显示。
6. **后台入口**：CFSM 后台是另一个 SPA（`/admin#/admin`），主题只给普通链接，
   没有 Monitor 那种同页无闪烁交接。
7. **配置保存**：`POST /api/theme_options` 需要管理员登录（JWT）；访客在设置面板里的
   改动只存本浏览器。保存时与现有 `theme_options` 合并，不清掉别的主题的键。

## 鉴权（四种组合，按 theme-develop.md 第 1 节）

- 公开 + 无 Turnstile（老板面板当前状态，2026-12-08 实测）：直接读。
- 公开 + Turnstile：先过 TurnstileGate 换 `turnstile_verified` 再读。
- 非公开 + 已登录（`localStorage.jwt_token`，由 `/admin` 登录写入）：发 Bearer。
- 非公开 + 未登录：跳 `/admin#/admin` 登录。
- WS 同源走 `cfsm_auth` Cookie；建连后发 `{type:"subscribe",scope:"all",ids}`；
  `frontend_ws_timeout_minutes > 0` 时到时断开重连；页面不可见时断开、可见时重连；
  断线指数退避重连（最多 10 次）；连不上时 5 秒轮询兜底。

## 构建验证结果（2026-12-08，Node v24.22.1 / npm 10.9.4）

- `npm ci` 通过。
- `npm test` 通过：5 个测试文件（format、api、cost、filter、latency），
  其中 api 测试新增 CFSM 映射用例（用老板香港节点的真实 `/api/servers` 对象断言：
  MB→字节、load_avg 解析、¥→CNY、year→yearly、历史行 ping/loss 映射）。
- `npm run lint`（oxlint）：0 警告 0 错误。
- `npm run build`（tsc + vite）：通过。产物 `dist/index.html` + `dist/assets/`（1.8M），
  含 `assets/boot.js`、`assets/favicon.svg`、`assets/apple-touch-icon.png`、
  `assets/flags/*.svg`、`assets/index-*.js/css`。
- `npm run demo`（内置 30 节点）在 Playwright headless Chromium 实测渲染：
  列表页 30 张卡片（27 在线 / 3 离线）、总览、地区签条、卡片三网延迟条均正常；
  详情页（`/#/server/<uuid>`）机器/流量/费用事实与资源图表、网络延迟图表均正常；
  主题设置面板正常。唯一报错是实时汇率的三个第三方源在沙箱网络下连不上
  （`ERR_TUNNEL_CONNECTION_FAILED`），主题已按原设计回退到内置参考汇率并标注"参考值"，
  与移植无关。
- Demo 站本身也用 Node 直测过：`/api/config`、`/api/servers`（30 节点、ping/loss 各 20 点）、
  `/api/server`、`/api/history/all`（6 小时 361 行；168 小时匿名 401）、
  POST `/api/theme_options` 持久化、WS `batchUpdate` 均符合 CFSM 形状。

## 发布到 GitHub 需要老板确认的事

**在老板确认之前，不要做任何 GitHub 写操作（fork、建仓库、push）。** 需要他选：

1. **fork 还是新建仓库**：
   - A. Fork 原仓库 `52Lxcloud/monitor-winter-trio` 再推移植分支：保留上游关联，
     以后上游更新好合，但仓库名还是 monitor-winter-trio，且 fork 的默认分支是上游的 main。
   - B. 在他账号下新建仓库（例如 `donniex1986/cf-server-monitor-winter-trio`）：
     干净、名字自由，与上游无关联，更新靠手动合。
2. **发布分支**：CFSM 主题安装用 GitHub 树地址指向含 `index.html` + `assets/` 的分支。
   建议像字景主题那样用一个 `dist` 分支只放构建产物（`npm run build` 的 `dist/` 内容），
   主分支放源码。确认后由他定分支名再推。
3. 确认后要做的事：推源码（+ `dist` 分支）→ 面板后台"主题商店/自定义主题"填树地址 →
   前台验证一次 → 他点头后把字景换掉。面板线上配置本身不用动。

## 本地验证命令

```sh
cd ~/workspace/cf-server-monitor/theme-winter-trio-port
npm ci && npm run build && npm run lint && npm test
npm run demo   # http://localhost:5173/，内置 30 节点
```

注：`scripts/pack.mjs`（Monitor 的 theme.tar.gz 打包）未改、CFSM 不用；
`theme.json` 仍保留为主题的设置声明（`config.ts` 读它做字段校验），
CFSM 安装时不读它。
