# Keycount

轻量、隐私友好的 Linux 键盘击键统计与多设备热力图系统。

只统计每个按键的**按天累计次数**（不记录按键顺序、内容或时间戳），底层采集与网络同步严格权限隔离。

---

## 整体架构

```mermaid
flowchart TB
    subgraph DevA["设备 A · 台式机 (104)"]
        KA["keycount (system service)\nevdev 采集 · 零网络 · 本地 JSON + Unix Socket"]
        AA["keycount-agent (user service)\n设备管理 · 多 Hub 按天指纹增量同步"]
        KA --> AA
    end

    subgraph DevB["设备 B · 笔记本 (98)"]
        KB["keycount (system service)\nevdev 采集 · 零网络 · 本地 JSON + Unix Socket"]
        AB["keycount-agent (user service)\n设备管理 · 多 Hub 按天指纹增量同步"]
        KB --> AB
    end

    AA -->|"POST /api/v1/sync (Bearer Token)"| HubRust
    AA -->|"POST /api/v1/sync (Bearer Token)"| HubCF
    AB -->|"POST /api/v1/sync (Bearer Token)"| HubRust
    AB -->|"POST /api/v1/sync (Bearer Token)"| HubCF

    HubRust["keycount-hub (Rust)\nAxum + 内嵌 SQLite + 访问策略\n内嵌或外部挂载静态前端"]
    HubCF["cloudflare/ (Workers + D1)\n零 VPS · 全球 CDN + 访问策略\n静态前端 + 博客 SVG 热力图"]

    HubRust --> UI["Web 热力图 & 多设备对比面板"]
    HubCF --> UI
    HubCF --> Blog["博客 / GitHub README (/embed/*.svg)"]
```

### 目录结构

| 路径 | 说明 |
| :--- | :--- |
| `crates/keycount` | 底层 `evdev` 采集守护进程（系统级 systemd 服务，只读键盘事件） |
| `crates/keycount-proto` | `keycount-agent` 与 `keycount-hub` 共享的协议类型与校验函数 |
| `crates/keycount-agent` | 本机中间件服务（用户级 systemd 服务，设备配置管理 + 多 Hub 按天同步） |
| `crates/keycount-hub` | 自托管 Rust 中心服务端（Axum + SQLite + 内嵌/外部静态前端） |
| `cloudflare/` | Cloudflare Workers + D1 版中心服务端（附带 `/embed/heatmap.svg` 与 `/embed/badge.svg`） |
| `web/` | 纯静态 TypeScript + Vite 热力图前端（104 / 98 / 87 / 75% / 60% 配列、4 套配色、日历区间选择、双设备对比） |

---

## 自动同步机制与各种场景说明

### 1. 同步是如何触发的？

`keycount` 与 `keycount-agent` 分工如下：

1. **`keycount`（采集层）**
   - 实时读取 `/dev/input/event*` 的 `EV_KEY` 按下事件（仅计 `value == 1`，忽略长按连发与抬起）。
   - 每 **60 秒**、**跨天（00:00）** 或收到 **`SIGTERM`/`SIGINT`** 时，原子写入 `~/.local/state/keycount/YYYY-MM-DD.json`。
   - 同时在 `/run/keycount/keycount.sock` 暴露 Unix Socket，随时返回当天的内存最新快照。

2. **`keycount-agent run`（同步层）**
   - **启动时 (`initial`)**：立即执行一次同步。
   - **运行中 (`periodic`)**：每隔 `sync_interval_secs`（默认 `300` 秒）检查并同步一次。
   - **退出时 (`final`)**：收到 `SIGTERM`/`SIGINT` 后立即补同步一次再退出。

3. **每次同步的具体步骤**
   - 扫描 `~/.local/state/keycount/YYYY-MM-DD.json` 中的全部历史日期；
   - 尝试连接本机 `keycount` Unix Socket 读取当天最新快照，若成功则覆盖当天磁盘数据（避免最多 60s 的落盘延迟）；
   - 对每一天的数据计算确定性指纹 `total:keys_len:fnv1a64`，与 `~/.local/state/keycount/.agent-synced.json` 中**对应 Hub 的游标**比对；
   - **仅上传指纹有变化的日期**（无变化则跳过，不发网络请求）；
   - 收到 Hub 返回 HTTP `2xx` 且 `ok: true` 后，才原子写入更新该 Hub 的游标。

### 2. 各种边界与异常场景如何运行？

| 场景 | 实际行为 |
| :--- | :--- |
| **正常打字期间** | 每隔 `sync_interval_secs` 只上传「今天」的累计快照；未发生按键时不发请求。 |
| **断网 / 远程 Hub 离线** | 请求 15 秒超时后记录错误日志，**不更新游标**；联网恢复后的下一次周期自动把期间积压的所有日期一次性补传。 |
| **配置了多个 Hub，其中一个离线** | 每个 Hub 独立同步、独立维护游标。例如 Cloudflare 断网时，本地 Hub 照常同步，互不影响；恢复后离线 Hub 自动补齐。 |
| **跨天（00:00 零点）** | `keycount` 零点将昨天最终计数刷盘并清零今天；`keycount-agent` 下次同步时自动识别「昨天最终版变化 + 今天新日期」，一并上传。 |
| **关机 / 重启 / 异常断电** | 正常关机会触发 `final` 同步；即使异常断电没来得及同步，下次开机 `initial` 同步会扫描本地历史 JSON，自动补传未同步的日期。 |
| **重复上传 / 手动 `sync --all`** | Hub 侧按 `(device_id, day)` 执行 `INSERT ... ON CONFLICT DO UPDATE` 幂等覆盖，**不会重复累加**。 |
| **网页端修改了设备名称或默认配列** | Hub 侧会标记 `manual_override = 1`，后续 `keycount-agent` 同步只更新 `last_seen_at` 与击键数据，**不会覆盖你在网页上改好的名字和配列**。 |
| **本机 `keycount` 守护进程未运行** | 读取 Unix Socket 失败时自动降级为只读取磁盘历史 `YYYY-MM-DD.json`，不会崩溃。 |

---

## 快速上手

### 1. 安装底层采集服务 `keycount`

```bash
./install.sh
```

会编译 `keycount` 并安装为系统服务 `keycount.service`（仅服务本身带 `SupplementaryGroups=input`，当前用户不加入 `input` 组）。

### 2. 构建前端与全部 Rust 组件

先打包静态前端（`keycount-hub` 编译时会自动内嵌 `web/dist/public`）：

```bash
pnpm --dir web install
pnpm --dir web run build
cargo build --release --workspace
```

### 3. 启动中心服务端 `keycount-hub`

```bash
# 默认直接提供内嵌前端，只监听本机
./target/release/keycount-hub --listen 127.0.0.1:4321 --token your-secret

# 如需外部挂载前端目录（覆盖内嵌静态文件）
./target/release/keycount-hub --listen 127.0.0.1:4321 --web-dir ./web/dist/public
```

也提供了 systemd 服务模板：[crates/keycount-hub/keycount-hub.service](crates/keycount-hub/keycount-hub.service)。

### 4. 初始化并安装本机中间件 `keycount-agent`

一键编译、安装到 `~/.local/bin/keycount-agent` 并启用用户级 systemd 常驻服务：

```bash
./install-agent.sh \
  --name "主力台式机" \
  --layout full \
  --server http://127.0.0.1:4321 \
  --token your-secret \
  --interval 300
```

常用管理命令（配置保存在 `~/.config/keycount/agent.toml`，权限 `0600`）：

```bash
# 查看状态 / 手动同步
keycount-agent status
keycount-agent sync

# 添加第二个 Hub（例如 Cloudflare Workers）
keycount-agent hub add \
  --name cloudflare \
  --url https://keycount-hub.<your-subdomain>.workers.dev \
  --token <cf-token>

# 查看所有 Hub / 仅同步指定 Hub / 修改设备配置
keycount-agent hub list
keycount-agent sync --hub cloudflare
keycount-agent config --name "公司 98" --layout 98
```

---

## 部署到 Cloudflare（Workers + D1 + 博客 SVG 嵌入）

无需 VPS，完整部署步骤见 [cloudflare/README.md](cloudflare/README.md)。

部署后可直接把动态 SVG 热力图或统计徽章挂到博客 / GitHub README：

```markdown
![Keyboard Heatmap](https://keycount-hub.<your-subdomain>.workers.dev/embed/heatmap.svg?range=7d&layout=98&theme=dark)
![Keystrokes](https://keycount-hub.<your-subdomain>.workers.dev/embed/badge.svg?range=7d)
```

---

## 支持的键盘配列

- `full`：104 键全键盘
- `98`：98 键配列（1800 Compact）
- `tkl`：87 键（TKL）
- `75`：75% 紧凑
- `60`：60% ANSI
