# Chat Finder for Antigravity

一个为 Google Antigravity 打造的会话聊天记录搜索插件（MCP App），提供类似浏览器与 IDE 中 `Ctrl+F` 的实时查找体验。

## 功能特性

- **经典 `Ctrl+F` 交互**：实时搜索、关键词高亮、命中计数（`当前 / 总数`）、`↑` / `↓` 跳转与平滑滚动定位。
- **高效快捷键**：
  - `Ctrl+F` / `Cmd+F` 或 `/`：聚焦并全选搜索框
  - `Enter`：跳转到下一条匹配
  - `Shift+Enter`：跳转到上一条匹配
  - `Esc`：清空当前搜索词
- **灵活匹配模式**：支持区分大小写（`Aa`）与正则表达式（`.*`）。
- **双搜索范围**：
  - **当前会话**：默认定位当前活跃会话，支持下拉切换任意本地会话，并可勾选「仅看命中」过滤非匹配消息。
  - **全部会话**：跨所有本地历史会话检索，展示上下文高亮片段，点击即可跳转至对应会话与消息。
- **精细内容筛选**：支持按 `用户`、`助手`、`思考`、`工具` 四类内容自由组合筛选。
- **实用操作**：支持一键复制消息原文，或在侧边栏面板中将历史消息「引用到对话」作为下一轮上下文。
- **原生主题融合**：自动跟随 Antigravity 宿主深色 / 浅色主题与字体变量。

## 安装方式

本仓库已包含编译产物 `dist/`，可直接克隆到 Antigravity 插件目录开箱即用：

```bash
# Windows (PowerShell)
git clone https://github.com/Cuprate0143/chat-finder.git "$env:USERPROFILE\.gemini\config\plugins\chat-finder"

# macOS / Linux
git clone https://github.com/Cuprate0143/chat-finder.git ~/.gemini/config/plugins/chat-finder
```

放置完成后，重启或刷新 Antigravity，即可在右侧辅助面板 `+` 菜单或左侧全局导航栏中打开 **Chat Finder**，也可以直接在对话中要求 AI 打开面板搜索指定关键词。

## 二次开发与构建

需要 Node.js 20+：

```bash
npm install
npm run build
```

构建脚本会通过 `esbuild` 产出：
- `dist/server/index.js`：自包含的 MCP 服务端
- `dist/ui/app.html`：自包含的单文件 MCP App 前端页面

## 目录结构

```text
chat-finder/
├── plugin.json             # 插件清单
├── mcp_config.json         # MCP 服务器配置
├── assets/logo.svg         # 插件图标
├── skills/chat-finder/     # 触发技能说明
├── scripts/build.mjs       # esbuild 构建脚本
├── src/
│   ├── server/             # 会话解析与搜索 MCP 服务端
│   └── ui/                 # Ctrl+F 交互式搜索面板前端
└── dist/                   # 预构建产物
```
