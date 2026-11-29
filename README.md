# dsh-notify

[中文](#中文) | [English](#english)

DSH 的**桌面通知列表**：不管你有没有停在 DSH 的浏览器页面，都能看到「哪个对话的 agent 在叫你」，以及它是在**等你回答**，还是只是**主动通知**。

不依赖 Windows Toast（在这台 Win11 26H2 上 `CreateToastNotifier` 直接报 `0x80073D54`），也不依赖浏览器 Notification（浏览器一关就没了）。它由 DSH Host 拉起一个常驻的 WinForms 小进程，在屏幕左下角画一个可折叠的通知列表，并用系统托盘图标承载收起状态。列表的深色/浅色会自动跟随 DSH 当前主题；没有待处理消息时会自动折叠回托盘。

## 中文

### 它长什么样

```
┌──────────────────────────────────┐
│ 通知  3 条          全部已读   — │
├──────────────────────────────────┤
│ (?) dsh-plugins           已读   │
│     需要你回答 · 20:46           │
├──────────────────────────────────┤
│ (i) dsh-plugins           已读   │
│     agent 通知 · 20:45           │
├──────────────────────────────────┤
│ (i) edge-cdp 与 playwright… 已读 │
│     agent 通知 · 20:43           │
└──────────────────────────────────┘
```

每行只有三样东西：

1. **是哪个对话的 agent**（会话标题；没有标题时用工作目录名，再不行用会话 id 前 8 位）；
2. **是提问还是主动通知**；
3. 到达时间。

问题的正文、选项、通知的内容都**不**放进列表。列表只提示「哪个会话在叫你」，细节回到 DSH 里看。

### 交互

| 动作 | 行为 |
|---|---|
| 新通知到达 | 追加到列表**末尾**，不覆盖旧行；列表自动展开并滚到最新 |
| 拖动表头 | 移动列表到任意位置；位置在当前 helper 生命周期内保持 |
| 点某行的 `已读` | 移除该行，**不打开浏览器** |
| 点表头 `全部已读` | 清空列表并自动折叠到托盘 |
| 读完最后一条 | 列表自动折叠到托盘，不留空面板 |
| 点表头 `—` | 手动折叠列表，只留右下角托盘图标 |
| 点托盘图标 | 展开 / 收起列表 |
| 托盘菜单 | 显示通知、全部已读、退出通知助手 |
| 托盘图标 | 蓝色铃铛；右上角红色角标是未读条数 |

同一个会话来多条通知时，就是多行，后来的排在后面，不会把前一条顶掉。

### 标签与来源

| 标签 | 什么时候出现 | 默认 |
|---|---|---|
| `需要你回答` | `ask_user_question`；`exit_plan_mode`（计划待审批）也算 | 开 |
| `agent 通知` | agent 调用 `notify_user` | 开 |
| `任务完成` | `turn/end` 的 `completed` | **关** |
| `任务失败` | `turn/end` 的 `error`（超时、ECANCELED、供应商错误等） | **开** |
| `已中断` | `turn/end` 的 `aborted`（通常是你按了停止） | **关** |
| `被阻塞` | `turn/end` 的 `blocked` | **关** |
| `达到输出上限` | `turn/end` 的 `max-tokens` | **关** |
| `异常中断` | `turn/end` 的 `interrupted`（崩溃后恢复时补的结束标记） | **关** |

`任务完成` 默认关，是因为每个 prompt 都会结束一轮，全开会很吵；`任务失败` 默认开，因为那通常是你需要回来看的情况。

### 设置

插件详情页（Plugins → dsh-notify）的组件行会出现 **Configure / 配置** 入口，点进去是一组复选框，对应上表；勾选后立刻保存到 `$DSH_HOME/storages/dsh-notify-settings.json`，Host 的下一次事件就按新值走，不需要重启。

```yaml
notifyQuestions: true
notifyPlanReview: true
notifyAgentPing: true
notifyTurnComplete: false
notifyTurnError: true
notifyTurnAborted: false
notifyTurnBlocked: false
notifyTurnMaxTokens: false
notifyTurnInterrupted: false
includeSubagents: false   # 默认不把子 agent 的完成/失败算进来
```

也可以在 profile 的 `cordis.patch.yml` 里写同样的字段。

`notify_user` 的说明里明确告诉模型：卡片不带消息，所以它是「回来看这个会话」的信号，细节要写在对话里；不要拿它刷进度。

提问被回答后（`tool/result` 到达）对应行会自动移除；如果只是超时但问题仍可回答，行会保留。点 `已读` 则立即移除。

列表**不提供跳转**。DSH 的会话深链不稳定，做出来只会新开一个页面、不一定落到对应对话；与其留一个半成品按钮，不如只保留「已读」。

### 为什么不用系统 Toast / 浏览器通知

- **Windows Toast**：本机实测 `ToastNotificationManager.CreateToastNotifier(...)` 报 `The process has no package identity (0x80073D54)`，换任何 AppID 都一样；SnoreToast 也不可靠。
- **浏览器 Notification**：页面开着才有效，浏览器一关通知就没了，正好违背需求。
- **自绘 WinForms 窗口**：不需要管理员、不需要应用商店身份、不需要 npm 依赖；DSH 在它就在。代价是没有进入 Windows 通知中心，也不能被「专注助手」统一管理。

### 组成

| 文件 | 作用 |
|---|---|
| `index.js` | Host 入口：注册工具、监听 Session 事件、拉起 helper |
| `client.js` | 浏览器半：插件详情页的标签开关表单 |
| `lib/notifier.js` | 编译 / 守护 helper，stdin 协议 |
| `lib/questions.js` | 监听 `session/event` 里的提问 / 计划审批 |
| `lib/turns.js` | 监听 `turn/end`，按原因打标签并受开关控制 |
| `lib/settings-store.js` | 标签开关的持久化文件与 `/dsh-notify/settings` 路由 |
| `lib/theme.js` | 读 `ui-theme` 设置，把深/浅色推给 helper |
| `lib/tool.js` | `notify_user` 工具 |
| `lib/session-label.js` | 会话标题，回退到目录名 / id |
| `helper/Program.cs` | WinForms 列表 + 托盘图标（C# 5，in-box csc 编译） |
| `test/unit.mjs` | 23 个纯逻辑测试 |
| `test/notifier-smoke.mjs` | 编译、拉起、显示、关闭 helper 的端到端冒烟 |
| `test/run-demo.ps1` | 人工看 UI 的 demo |

### 安装

已发布到 GitHub，按 profile 从 tag 安装：

```powershell
dsh plugin --profile web add github:Firefly-Star/dsh-notify#v0.5.1
```

要在本仓库里改代码、让 profile 直接吃这个目录，用下面的接线脚本（会建 `file:` 依赖 + junction）：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DryRun   # 先看它要做什么
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
```

脚本做四件事，每件都先检查再动手：

1. 往 profile 的 `package.json` 加一条 `dependencies` 和一条 `dsh.profile.bundles`（改前备份）；
2. 在 profile 的 `node_modules` 下建 junction 指向本目录并验证它确实是 reparse point；
3. 用 Windows 自带的 csc 把 `helper/Program.cs` 预编译到 `%LOCALAPPDATA%\dsh-notify\bin`（不预编译也行，Host 首次通知时会编译）；
4. 告诉你下一步。

装完刷新页面即可（profile 的 HMR 会把新 bundle 加进运行中的组合）；没有 HMR 就重启 DSH。

卸载：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -Uninstall
```

> `~/.dsh` 在 agent 的默认文件沙箱之外；要么你自己在普通 PowerShell 窗口里跑，要么让 agent 带一次显式授权跑。编译缓存留在 `%LOCALAPPDATA%\dsh-notify`，卸载不删。

### 配置

在 profile 的 `cordis.patch.yml` 里覆盖：

```yaml
- id: dsh-notify
  name: dsh-notify
  config:
    notifyQuestions: true     # 监听 ask_user_question
    notifyPlanReview: true    # 监听 exit_plan_mode
    tool: true                # 注册 notify_user
    sound: true               # 新行到达时响一声
    rateLimitPerMinute: 8     # notify_user 限流
    theme: auto               # auto 跟随 DSH；也可强制 light / dark
```

主题读取的是 DSH 的 `ui-theme.preference`（设置里 Appearance 那一项）。`auto` 时如果 DSH 选的是 `system`，helper 会按 Windows 的「应用模式」解析深/浅色，并每 2 秒跟随系统切换。

### 逐对话开关（未实现）

当前版本只有全局开关。逐对话版本需要一个客户端半边，思路是：

1. 在会话标题栏加一个铃铛入口，勾选该会话要接收哪些标签；
2. 偏好存在浏览器 `localStorage`（按 session id），并通过一个 Host 的 HTTP 路由或 SSE 同步给 Host；
3. Host 的 `turns.js` / `questions.js` / `tool.js` 先查 session 覆盖值，没有则回退全局；
4. `notify_user` 始终通知；`需要你回答` 默认通知；其余按会话设置。

难点不在通知判断，而在客户端入口、偏好同步和 DSH 会话头槽位；所以先做全局，逐对话留作下一步。

### 已知限制

- **Windows only**（helper 是 WinForms；Host 在非 Windows 上会记录警告并禁用通知）。
- **目前只有全局开关**：所有对话共用一套标签设置。逐对话的开关需要客户端半边（会话界面里的入口 + Host 侧按 session 存偏好），还没做；见下面「逐对话（未实现）」。
- 列表**不持久化**：DSH 重启后清空。重启后旧的提问本来也不再可回答，这是有意的。
- 目前 UI 文案是中文；`locale` 预留给后续双语。
- 新通知到达时列表会自动展开；如果你刚折叠过，它会再次出现。这是为了不漏通知，不是 bug。
- 主题切换走 `settings/document-updated` 事件；事件丢失时还有 5 秒兜底轮询，所以极端情况下颜色可能晚几秒。
- 托盘图标的红角标在 9 条以上显示 `9+`。Windows 可能把新图标先放进 `^` 溢出区；把它拖到常显区即可。
- 不提供会话跳转：DSH 深链不可靠，点行不会打开浏览器。

### 开发

```powershell
node test/unit.mjs            # 纯逻辑
node test/notifier-smoke.mjs  # 编译 + 拉起 + 显示 + 关闭
powershell -NoProfile -ExecutionPolicy Bypass -File test/run-demo.ps1
```

`run-demo.ps1` 会在左下角显示四条示例；这是检查视觉和托盘行为最快的方式。

## English

A desktop notification **list** for DSH that works without the browser page.

Each row carries only two facts: **which conversation's agent is calling**, and whether it is **waiting for your answer** or **just notifying you**. Question text, options and message bodies are deliberately omitted; the row identifies the session without trying to jump to it.

### Behaviour

- New rows append to the end of the list; older rows are never replaced.
- Drag the header to move the list; click `已读` on a row to remove it (no browser is opened); the header clears all.
- The header dash collapses the list to a blue tray icon with an unread badge; click the icon to toggle. Reading the last row collapses it automatically.
- Light/dark colors follow DSH's `ui-theme` preference; `system` resolves through the Windows app theme.
- `ask_user_question` and `exit_plan_mode` add a "needs your answer" row; a row settles when its tool result arrives.
- `turn/end` adds a tag row: completed (off), failed (on), aborted, blocked, max-tokens, interrupted. Each tag has an on/off switch in plugin settings.
- `notify_user` is a no-argument ping that adds an "agent notification" row.
- Per-conversation switches are not implemented yet; everything is global. See the Chinese section for the planned client-half design.

### Why not a native toast

On this Windows 11 build, unpackaged `ToastNotificationManager` fails with `0x80073D54` ("no package identity"), and SnoreToast did not work reliably. A browser `Notification` dies with the browser. The helper is a WinForms child process of DSH: no admin, no package identity, no npm dependencies.

### Install

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1 -DryRun
powershell -NoProfile -ExecutionPolicy Bypass -File install.ps1
```

It backs up the profile manifest, adds the dependency and bundle row, creates the `node_modules` junction, and precompiles the helper with the in-box .NET Framework csc. Reload the page; restart DSH only when HMR is off.

### Limitations

- Windows only.
- No persistence across DSH restarts.
- Chinese UI for now.
- No session jump: the row does not open a browser, because DSH deep links are unreliable.

## License

MIT
