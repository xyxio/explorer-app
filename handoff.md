# 个性化资源管理器软件 — Handoff

> 交接文档。最近更新于 2026-12-14，此时项目 57 次提交，已推送到 GitHub 私有仓库。
> 应用源码约 3700 行（main 463 + preload 42 + renderer 3186），另有 755 行纯 Node 验证脚本 `verify.js`。
> 目的：即使换一个 AI 会话、换一台机器、隔几个月回来，也能接着往下做。

**这份文档不是"怎么从零搭一个 Electron 应用"的教程**，而是"这个项目现在长什么样、为什么长这样、哪些坑已经踩过"。想快速接手看第一、二、八、九节就够。

---

## 一、项目是什么

一个用 **Electron + Vue 3 + JavaScript** 写的 Windows 文件资源管理器，自用。

- 位置：`D:\DSH\个性化资源管理器软件`
- 仓库：**已推送到 GitHub 私有仓库** `https://github.com/xyxio/explorer-app`
- 分支：**只有 `main` 一条线**，没有其他开发分支

### 为什么用这套技术栈

| 选择 | 原因 |
|---|---|
| Electron 45 | 主进程直接用 Node 的 `fs`，写文件操作最省事 |
| Vue 3.5 | 有前端基础，渲染进程就是普通网页 |
| JavaScript（非 TS） | 降低上手门槛 |
| electron-vite 6 | 官方脚手架，三端热更新开箱可用 |
| vite 8 | 与 electron-vite 6 的 peer 依赖匹配 |

### 实际安装版本（`npm ls` 实测）

```
electron              45.3.4
electron-vite         6.0.0
vue                   3.5.45
@vitejs/plugin-vue    6.0.11
vite                  8.3.8
vite-plugin-vue-devtools 8.2.1
```

---

## 二、当前能做什么

这是一个**高度个性化**的资源管理器，不是 Windows 资源管理器的通用替代品。核心差异在于：
**排序完全由用户自己定，并且能按文件夹记住、按多套方案切换、还能把若干项编成一组**。

### 视图与导航

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 列出目录内容 | 可用 | `read-dir` 通道 |
| 点文件夹进入 / 双击打开文件 | 可用 | `App.vue` 的 `openItem` |
| 面包屑地址栏（`此电脑 › D: › DSH`） | 可用 | `pathSegments` 计算属性 |
| 点面包屑某段跳转 | 可用 | `gotoSegment` |
| 点面包屑空白进入编辑态，手动输路径 | 可用 | `startEditPath` |
| 左侧目录树（懒加载、递归组件） | 可用 | `TreeNode.vue` |
| 侧边栏收/展，**启动时默认收起** | 可用 | `sidebarCollapsed` 初值 `true` |
| 树与列表联动（展开到当前路径） | 可用 | `revealPath` |
| 树空白处右键 → 收起/展开整棵树 | 可用 | `onTreeBlankContextMenu` |
| 树顶层直接平铺盘符（无"此电脑"节点） | 可用 | 树模板 `v-for="drive in drives"` |
| 文件系统真实图标（按扩展名缓存） | 可用 | `app.getFileIcon` |
| 盘符用 SVG 硬盘图标、文件夹用 emoji | 可用 | `TreeNode.vue` / `App.vue` |

### 排序（核心功能）

| 功能 | 状态 | 实现位置 |
|---|---|---|
| **自定义排序**（唯一排序方式） | 可用 | `sortMode` 固定为 `'custom'` |
| 右键单项 → 上移 / 下移 | 可用 | `moveItem` |
| 组内项目的挪动受组边界限制 | 可用 | `canMove` |
| **多套排序方案**（一个 json 一套） | 可用 | `orders/` 目录 + `schemeList` |
| 工具栏点方案名切换 | 可用 | `switchScheme` |
| ＋ 新建方案（复制当前顺序当起点） | 可用 | `newScheme` |
| － 删除当前方案 | 可用 | `deleteScheme` |
| **右键方案按钮 → 内嵌输入框改名** | 可用 | `onSchemeContextMenu` |
| 方案数据存项目目录 `orders/*.json` | 可用 | `ORDERS_DIR` |

### 分组

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 框选 / Ctrl 多选 → 右键「归为一组」 | 可用 | `makeGroup` |
| 组显示为彩色边框 + 组名横幅 | 可用 | `.group-box` / `.group-head` |
| **右键组头横幅 → 组操作菜单** | 可用 | `onGroupContextMenu` |
| 组名 / 颜色在菜单里内嵌输入框修改 | 可用 | ContextMenu 的 `form` 项 |
| 整组上移 / 下移（到边界置灰） | 可用 | `moveGroup` / `canMoveGroup` |
| 解散组 | 可用 | `ungroup` |
| 同组成员在列表里自动聚拢 | 可用 | `pullGroupsTogether` |
| 分组跟着方案存 | 可用 | 方案文件的 `groups` 字段 |

### 选择与框选

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 单击选中 | 可用 | `selectItem` |
| Ctrl+单击加选/减选 | 可用 | `selectItem` |
| Shift+单击连选 | 可用 | `selectItem` + `lastClickedPath` |
| **空白处拖框选中** | 可用 | `onListMouseDown` / `applyMarquee` |
| 框选矩形（蓝色半透明） | 可用 | `.marquee` + `marqueeStyle` |
| 多选后右键 → 批量复制/剪切/删除 | 可用 | `copy-many` / `cut-many` / `trash-many` |

### 隐藏文件过滤

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 过滤 Hidden 属性文件 | 可用 | `getHiddenNames` → PowerShell |
| 过滤 System 属性文件 | 可用 | 同上 |
| 过滤点开头的文件 | 可用 | `startsWith('.')` |
| **工具栏三个开关分别控制** | 可用 | `showFlags` + `.show-switch` |
| 多属性文件用「或」判定 | 可用 | 见主进程过滤逻辑 |
| 开关状态存进方案 | 可用 | 方案文件的 `show` 字段 |

### 其他

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 新建文件夹 / 文件 | 可用 | `mkdir` / `create-file` 通道 |
| 重命名 | 可用 | `rename` 通道 |
| 复制 / 剪切 / 粘贴（应用内剪贴板） | 可用 | `transfer` 通道 |
| 删除到回收站（可恢复） | 可用 | `trash` 通道 |
| 同名冲突处理（跳过/覆盖/重命名） | 可用 | `onConflict` 参数 |
| 深色主题自动跟随系统 | 可用 | CSS 变量 + `prefers-color-scheme` |
| 错误统一走顶部红条 | 可用 | `errorMsg` |
| 加载状态提示 | 可用 | `isLoading` |
| 打包成 exe / 代码签名 | **未做** | 用户明确说先不做 |

---

## 三、架构：三层代码两个进程

```
┌──────────────────────────────────────────────────────┐
│ 主进程  src/main/index.js（463 行）                   │
│   Node 环境：读写文件、开窗口、系统图标、查文件属性     │
│   入口：package.json 的 "main": out/main/index.js    │
└───────────────┬──────────────────────────────────────┘
                │ IPC，通道名必须两边一致
┌───────────────┴──────────────────────────────────────┐
│ 渲染进程  src/renderer/（Chromium 页面）              │
│                                                       │
│  ├ 隔离世界：src/preload/index.js（42 行）             │
│  │   唯一能用 ipcRenderer / contextBridge             │
│  │                                                    │
│  └ 主世界：                                            │
│      ├ App.vue（2404 行）  布局、列表、树、排序、分组   │
│      ├ TreeNode.vue（223 行）递归树节点                │
│      ├ ContextMenu.vue（353 行）右键菜单 + 内嵌表单    │
│      └ Modal.vue（201 行）模态框（输入/确认/冲突处理）  │
└──────────────────────────────────────────────────────┘
```

**关键规则**：渲染进程不能读文件，一切经 preload 转发到主进程。

**响应式数据的边界**：`ref` / `computed` 里存的东西是 Vue 的 Proxy，
**不能直接塞进 `ipcRenderer.invoke`** —— 结构化克隆会在 Proxy 上失败，
而且失败是静默的（不抛错、不写文件）。过 IPC 前先
`JSON.parse(JSON.stringify(...))` 转成普通对象。这个坑在"新建方案"上实际踩过。

### 十六个 IPC 通道

| 通道名 | preload 方法 | 主进程做什么 |
|---|---|---|
| `read-dir` | `readDir(dirPath, show)` | 读目录 + 取图标 + 排序 + 按三类开关过滤隐藏项 |
| `parent-path` | `getParentPath(dirPath)` | `dirname` 取上一级 |
| `open-file` | `openFile(filePath)` | `shell.openPath` |
| `list-drives` | `listDrives()` | 枚举 A-Z 盘符 |
| `mkdir` | `mkdir(parentPath, name)` | 新建文件夹 |
| `create-file` | `createFile(parentPath, name)` | 新建文件 |
| `rename` | `rename(oldPath, newName)` | 重命名 |
| `trash` | `trash(targetPath)` | 删除到回收站 |
| `transfer` | `transfer(sources, destDir, mode, onConflict)` | 复制/移动 |
| `path-exists` | `pathExists(targetPath)` | 判断路径是否存在 |
| `orders-list` | `ordersList()` | 列出 `orders/` 下所有方案 |
| `orders-read` | `ordersRead(name)` | 读一套方案 |
| `orders-write` | `ordersWrite(name, orders, groups, show)` | 写一套方案（先写 .tmp 再 rename） |
| `orders-delete` | `ordersDelete(name)` | 删一套方案 |
| `orders-open-dir` | `ordersOpenDir()` | 打开 `orders/` 目录 |

**新增通道要改两处**：主进程 `ipcMain.handle('名字')` + preload `invoke('名字')`。**名字写错不报错，只是永远 pending**。

### "此电脑"是个虚拟目录

它没有真实路径，用 `'::computer'` 当标记（`const COMPUTER`）。
`loadDir` / `loadChildren` / `revealPath` / `goUp` / `pathSegments` 里都先判断
`isComputer(path)`，是的话走内存里的 `drives` 列表，**不去 readdir 一个假路径**。

它只出现在**面包屑地址栏最前面**，**不在目录树里**（树顶层直接平铺盘符）。

---

## 四、文件清单

```
D:\DSH\个性化资源管理器软件\
├── package.json               依赖、脚本、main 字段
├── package-lock.json          精确版本锁定（必须入库）
├── electron.vite.config.mjs   三端构建配置
├── verify.js                  纯 Node 验证脚本,不开窗口,约 250 项检查
├── handoff.md                 本文档
├── .gitignore                 排除 node_modules / out / .idea / .vscode / orders / 临时文件
├── .gitattributes             * text=auto（统一 LF）
├── orders/                    【不入库】排序方案,一个 json 一套。首次运行自动建
└── src/
    ├── main/index.js          主进程，463 行
    ├── preload/index.js       安全桥，42 行
    └── renderer/
        ├── index.html         页面骨架
        └── src/
            ├── main.js        挂载 Vue，5 行
            ├── App.vue        主界面，2404 行
            ├── TreeNode.vue   递归树节点，223 行
            ├── ContextMenu.vue 右键菜单 + 内嵌表单，353 行
            └── Modal.vue      模态框，201 行
```

**`out/` 是构建产物，不入库**。dev 模式下 `out/` 只有 `main` 和 `preload`，`renderer` 在内存里由 Vite 服务器提供。
**`orders/` 也不入库** —— 那是个人排序偏好，跟着备份文件夹走就行。

### 排序方案文件长什么样

```json
{
  "version": 1,
  "name": "默认",
  "orders": {
    "D:\\DSH": ["备份", "笔记软件", "安卓专注模式", "..."]
  },
  "groups": {
    "D:\\DSH": [
      { "id": "g1", "name": "开发", "color": "#4a9eff", "items": ["备份", "笔记软件"] }
    ]
  },
  "show": { "hidden": false, "system": false, "dot": false }
}
```

- `orders` 的键是**文件夹完整路径**，值是**名字数组**（不是完整路径 —— 更短、更好读）
- `groups` 里同一组的项在 `orders` 数组里必须**连续排列**，这是"共享一个排序位置"的实现方式
- `show` 是三类隐藏文件的显示开关

---

## 五、怎么跑起来

```bash
cd 'D:\DSH\个性化资源管理器软件'
npm install          # 首次，或换机器
npm run dev          # 开发，带热更新和 DevTools
npm run build        # 生产构建
npm run verify       # 纯 Node 验证，不开窗口，不抢焦点
```

### 环境坑

**① `npm init -y` 会失败**

项目文件夹名是中文，`npm init` 拿文件夹名当包名，而 npm 不允许非 ASCII。**必须手写 `package.json`**，`name` 用 `explorer-app`。

**② Electron 二进制要手动装**

Electron 45 没有 `postinstall`，238MB 的二进制不会自动下载。首次必须：

```bash
node node_modules/electron/install.js
```

否则 `npm run dev` 报 `Error: Electron uninstall`。

**③ 中文路径完全没问题**

中文只影响 `npm init`，`npm install`、`node`、`electron` 都正常支持中文路径。

### ④ 在 DSH 里启动会报 `Cannot read properties of undefined (reading 'handle')`

**这是环境假象，不是代码问题。** DSH 宿主进程注入了 `ELECTRON_RUN_AS_NODE=1`，
这个变量会让 `electron.exe` 退化成纯 Node 运行：`require('electron')` 只返回二进制路径字符串，
`ipcMain` / `app` 全是 undefined，于是主进程第一行 `ipcMain.handle(...)` 就炸。

报错特征：栈里出现 `Node.js v24.xx.x` 和 `Module.executeUserEntryPoint`，说明根本不是 Electron 在跑。

**解决**：启动前清掉这个变量。

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
.\node_modules\electron\dist\electron.exe .
```

`npx electron .` 在这台机器上也不可靠，直接用 `node_modules` 里的二进制最稳。

---

## 六、已踩过的坑（复现时别再踩）

### 拼写类

| 错误写法 | 正确 | 症状 |
|---|---|---|
| `precess.env` | `process.env` | 白屏，无报错 |
| `ipcMain.handele` | `ipcMain.handle` | `is not a function` |
| `@dbclick` | `@dblclick` | 双击无反应，静默失败 |
| `exposeInIsolatedWorld` | `exposeInMainWorld` | `window.api` 是 undefined |
| `from '/App.vue'` | `from './App.vue'` | UNRESOLVED_IMPORT |
| `window.parseInt.readDir` | `window.api.readDir` | 读不到属性 |
| `node:fs` 的 `readdir` | `node:fs/promises` 的 | `cb is not a function` |

### 结构类

| 问题 | 原因 |
|---|---|
| 白屏 | 主进程只写了 `loadFile`，dev 模式下 `out/renderer/` 不存在 |
| `An entry point is required` | 缺 `src/preload/index.js` |
| 通道无响应 | 两边通道名不一致，**不报错，只是永远 pending** |
| `{{ }}` 少写左括号 | 模板变成纯文本，原样输出 |
| **树里节点全点不开** | 根节点字段叫 `path`，子节点来自 `readDir` 叫 `fullPath`，模板里读 `node.path` 全是 `undefined` |
| **Vue 里两套 `<style>` 结构写错** | 把 `<style>` 嵌套进了没关闭的 `<style scoped>`，导致 CSS 变量全部失效（`var(--bg)` 读出来是空串） |

### 语法类

| 问题 | 说明 |
|---|---|
| 箭头函数返回对象 | 必须写 `=> ({ ... })`，不加圆括号返回 undefined |
| `const` 重赋值 | `items = ...` 报 Assignment to constant variable |
| `ref` 忘了 `.value` | 界面不更新，且 `const` 下直接报错 |

### 环境类

| 问题 | 说明 |
|---|---|
| 所有目录图标相同 | Electron 在 Windows 上 `getFileIcon` 对目录返回统一磁盘图标。**修法：目录直接返回空字符串，用 emoji 兜底** |
| 换行符噪音 | 编辑器写 CRLF、仓库存 LF，`.gitattributes` 加 `* text=auto` 解决 |
| `npm init -y` 失败 | 中文文件夹名 |
| Electron 未安装 | 手动跑 `install.js` |
| `ELECTRON_RUN_AS_NODE=1` | 见第五节 ④，DSH 环境专有 |

### IPC 错误对象类（重要）

**`Error` 对象跨 IPC 传回渲染进程后，自定义字段（如 `code`）会丢失**，只剩 `message`。

实测：主进程抛 `EPERM`，渲染进程拿到的 `e.code` 是 `undefined`，`e.message` 是：

```
Error invoking remote method 'read-dir': Error: EPERM: operation not permitted, scandir 'D:\System Volume Information'
```

**所以错误码必须从 `message` 里用正则提取**，不能直接读 `e.code`：

```js
const errorCodeOf = e => {
  if (e?.code) return e.code
  const hit = String(e?.message || '').match(/\b(EACCES|EPERM|ENOENT|EBUSY|ENOTDIR)\b/)
  return hit ? hit[1] : ''
}
```

---

### 交互类（2026-12-14 这一轮集中踩到的）

这几个都属于"代码看着没问题，但真实鼠标就是不行"，而且**用合成事件测不出来**。

#### 右键菜单一闪就消失 —— 同一个事件被处理了两次

- **症状**：右键空白处，菜单完全不出现；用 CDP 看 DOM 才发现 `MENU_APPEARED` 之后
  1 毫秒就有 `MENU_GONE`。菜单确实弹了，只是立刻被关掉。
- **根因**：`ContextMenu.vue` 里有两个 document 级监听：
  - `App.vue` 的 `onBlankContextMenu` 靠 `contextmenu` 事件**打开**菜单
  - `ContextMenu.vue` 的 `onDocContextMenu` 靠 `contextmenu` 事件**关闭**菜单（"点外面就关"）
  同一个事件先打开、再冒泡到 document 被当成"点了外面"，立刻 close。
- **修法**：记录菜单打开时间戳，`IGNORE_MS = 250` 内的 document 级 mousedown/contextmenu 一律忽略。

#### 合成事件测不出这类问题

- `dispatchEvent(new MouseEvent(...))` **不走完整的冒泡链**，测什么都过。
- 必须用 `Input.dispatchMouseEvent`（CDP）发**真实**事件，配合 `MutationObserver` 盯 DOM 才看得见。
- 本项目因此吃过大亏：右键菜单查了好几轮都"代码是对的"，实际用户一次都没成功。

#### 列宽拖拽整体回退过

- 拖拽在自动化测试下全部通过，真实鼠标下始终拖不动。
- 根因是 `pointerdown` 的**隐式指针捕获**：指针被自动捕获到那个元素上，
  `window` 上的 `pointermove` 收不到。修法要 `setPointerCapture` + 捕获阶段监听。
- 修完用户仍然反馈不行，**直接整体回退**（commit `42b4e5d`），列宽改回固定值。
- **教训**：`sendInputEvent` / 合成事件**不复现指针捕获**，自动化给的绿灯是假绿灯。

#### 布局挤压导致"点不到"

- `blank-filler`（列表下方空白区）原来写 `flex: 1`，等于 `flex-shrink: 1`。
  列表一长，浏览器优先压缩这块空白，压到 0 高度就完全点不到了。
- **修法**：`flex: 1 0 auto`（`flex-shrink: 0`）+ 列头那一行也挂右键。
- **教训**：判断"能不能点到"，不能只看 DOM 在不在，要看 `getBoundingClientRect()` 的实际尺寸。

#### 组框裂成两个同名框

- `.file-list li` 是 `display: grid`（三列布局），组框也是 `li`。
  套在 grid 里，组头和第一个行会被当成 grid 的列位，**行宽被压成 90px，名字全挤没了**。
- **修法**：`.file-list li.group-box { display: block; grid-template-columns: none; }`
- 另一个相关问题：顺序数据里同组成员可能被别的项隔开，
  显示时要靠 `pullGroupsTogether` 把它们拉到一起，否则会裂成两个框。

#### Vue 的响应式 Proxy 不能直接过 IPC

- `schemeOrders.value` 是 Proxy，塞进 `ipcRenderer.invoke` 会在结构化克隆那步**静默失败**
  （不抛错、不写文件）。
- **修法**：过 IPC 前 `JSON.parse(JSON.stringify(...))`。

#### 同一个 tick 里先 false 再 true，Vue 认为没变化

- 想在点菜单项时"换一份菜单内容"，写成：
  ```js
  menuShow.value = false      // 先关
  menuItems.value = [...]     // 换内容
  menuShow.value = true       // 再开
  ```
  Vue 批处理看到最终值还是 `true`，**不会重新渲染**，菜单纹丝不动。
- **修法**：`await nextTick()` 让"关闭"先真正生效，再打开。

#### 组内项目的上移越出了组框

- `moveItem` 只判断列表头尾，没管组边界。组内第一项往上移会和组外的前一项交换，
  那一项就**悄悄脱离了框**，排序数组和分组数据对不上。
- **修法**：组成员只能和同组成员交换；边界处用 `canMove` 判断并置灰。

### PowerShell / Windows 属性类

| 问题 | 说明 |
|---|---|
| `fs.stat().mode` 读不出 Hidden/System | Windows 上恒为 `100666`，必须调 `[System.IO.File]::GetAttributes` |
| 中文文件名乱码 | PowerShell 必须 `[Console]::OutputEncoding = UTF8`，用环境变量传路径避开引号问题 |
| 一个文件同时有 Hidden+System | `desktop.ini`、`pagefile.sys` 都是。判定用「或」：开任意一个开关就显示 |

---

## 七、几个关键设计决定（附原因）

### 为什么 `package.json` 的 `main` 指向 `out/`

Electron 启动读这个字段，要的是**能直接运行的 JS**。源码用 `import`，Node 跑不了，必须用 Vite 转成 CommonJS 的产物。

### 为什么排序放主进程

排序是数据处理，不是显示。数据在主进程，处理完再传。将来加"按大小排序"只改一处。

### 为什么图标缓存键是扩展名

51 个文件里 38 个 `.py`，图标完全一样。按扩展名缓存，38 次调用变 1 次。

**缓存的是 Promise 不是字符串**——如果缓存结果字符串，并发时其余任务在写入前就查了缓存，全部未命中。实测：字符串缓存 48 次调用，Promise 缓存 5 次。

### 为什么路径运算放主进程

`node:path` 的 `dirname` 处理了所有边界（UNC 路径、盘符根、正反斜杠）。自己 `split('\\')` 实测 7 种输入有 4 种出错。

### 为什么目录图标用 emoji

实测 `app.getFileIcon` 对 `D:\`、`C:\Windows`、普通目录返回**完全相同的 md5**，而且是磁盘样式。系统 API `SHGetFileInfo` 能区分（盘符 iIcon=8，文件夹 iIcon=3），但 Electron 拿不到这个区别。换 size、换路径写法都无效。

### 为什么目录树用懒加载

一次读完整个磁盘会卡很久，而且会撞上 `System Volume Information` 这类读不了的目录。
**展开一个节点才读它的子目录**，`treeOf` 按路径缓存已读过的结果，第二次展开不再读盘。

### 为什么树的字段统一成 `path`

根节点（盘符）来自主进程 `list-drives`，字段是 `{ name, path }`；
子节点来自 `read-dir`，字段是 `{ name, fullPath, isDirectory, icon }`。
两种字段名混用会导致模板里读不到值。**在 `loadChildren` 里做一次归一化**，
把 `fullPath` 映射成 `path`，后面的树代码只认 `path`。

### 为什么树和列表要联动

`loadDir` 结尾调用 `revealPath`，把当前路径的整条链逐级展开。
这样从右侧点进任何文件夹，左侧树都会自动跟过去，两边永远一致。

### 为什么折叠不改变当前目录

点 `−` 只是收起视觉，右侧列表不动。这样可以在树里浏览位置、同时保持右侧内容不变。

### 为什么错误用顶部错误条而不是 `alert`

`alert` 会打断操作且必须手动确认。目录树懒加载时一次读失败就可能连弹多个，非常烦人。
改成顶部一条红色横条，带 `×` 可关闭，不阻塞任何操作。

### 为什么排序数据放项目目录的文件，不放浏览器本地存储

原来放 `localStorage`，两个毛病：

1. 它跟着**窗口的用户数据目录**走，清缓存 / 换机器 / 重装就没了
2. 只能存一套，想要"工作一套、日常一套"做不到

改成项目目录下的 `orders/*.json`，一个文件一套方案。
**备份项目就等于备份了排序**，还能同时留多套。
`orders/` 进 `.gitignore` —— 那是个人偏好，不该跟代码混在一起。

### 为什么默认就是自定义排序

这个应用的核心就是"我的顺序我说了算"。每次打开都要手动切一次太别扭。
`sortMode` 固定为 `'custom'`，界面上不再提供"名称排序"的入口 ——
摆一个切换按钮等于告诉用户"你也可以不用自定义"，反而削弱了核心功能。

### 为什么组的操作只在组头横幅上

右键组内项目时，同一个菜单里混着"这一项的"（打开/重命名/删除）和
"这个组的"（改组名/解散）两套语义，很容易点错。
所以：**组内项目右键只做文件操作，组操作统一从组头那条横幅进**。

### 为什么组名/颜色用菜单内嵌输入框，不用弹窗

改个组名这种小操作，走"点菜单项 → 弹模态框 → 输入 → 点确定"四步太重。
`ContextMenu.vue` 支持 `form` 型菜单项，输入框直接放在菜单里，一次提交。
校验不通过就**在菜单里显示红字、不关闭** —— 关掉再让人重开一次太烦。

### 为什么三类隐藏文件用「或」判定

`desktop.ini`、`pagefile.sys`、`System Volume Information` 都是
**Hidden + System 双属性**。用「与」的话，开了"系统文件"却看不到 `desktop.ini`，很费解。

用户开某个开关的意图是"我要看这一类"，**不是"我要看恰好只属于这一类的"**。
所以只要属于任意一个已打开的类别就显示。

### 为什么「此电脑」只在面包屑里，不在树里

树是用来快速跳目录的，多一层"此电脑"根节点等于**所有盘符都要多点一次**。
所以树顶层直接平铺盘符。

面包屑里保留它，因为那是"退回到盘符列表"最自然的入口，不用跑到左边树里去点。

### 为什么侧边栏默认收起

绝大多数操作都在右边列表里完成，树只在跳目录时才用得上。
一打开就占着 260px 宽度不划算。收起后左侧只剩 29px 窄边，列表从 726px 变成 958px。

### 为什么选中用 Set 不用数组

框选时鼠标每移动一帧都要判断"这一项选没选中"。
`Set.has` 是 O(1)，数组 `includes` 是 O(n)，几十项一起框会明显卡顿。

### 为什么框选的拖动监听挂在 window 上

不是挂在容器上。鼠标拖出窗口边界时事件仍然要收到，否则框会卡在边界上不动。
矩形本身必须 `pointer-events: none`，否则鼠标一进入矩形区域就收不到 `mousemove`，框立刻卡住。

### 为什么主题用 CSS 变量

配色集中在 `:root` 一组变量里，加主题、调色只改一处。
**变量必须定义在非 scoped 的 `<style>` 块**，否则 `TreeNode.vue` 的 scoped 样式读不到，
会出现树深一半、列表浅一半的割裂。

---

## 八、git 状态与操作约定

### 当前

**57 次提交，已推送到 GitHub 私有仓库** `https://github.com/xyxio/explorer-app`。
**只有 `main` 一条分支**，没有特性分支（单人项目，一路往前推更省事）。

### 最近 30 条提交（由新到旧）

```
2fce9e0 方案改名：右键方案按钮出菜单，内嵌输入框
ffa7ad0 改组名和改颜色改成菜单内嵌输入框
9028265 左侧边栏改成启动时默认收起
dac0603 路径栏加上"此电脑"这一段，目录树去掉"此电脑"节点
327996a "系统"按钮文案改成"系统文件"
f16964a 隐藏文件开关按钮改文案，多属性文件改用"或"判定
311173f 加三类隐藏文件的显示开关，去掉工具栏的"目录"按钮
7fbbc0a 组的操作改从组头横幅右键进，组名和颜色用输入框改
2dbc7a3 忽略临时提交信息文件
edf2552 修组菜单点不开、组成员挪出组外
6278f68 误提交的提交信息文件移除
10cf553 加分组功能，树根改成此电脑
05795fb 去掉"名称"排序按钮，排序核心固定为自定义
bd41e26 排序改存项目目录的 orders/ 下,支持多套方案
9faf34f 加框选和多选
d3474e0 修自定义排序切走再切回就丢失
569ae9f 去掉右键菜单里的刷新
7fac3d6 去掉右键菜单里的排序切换，只保留工具栏
b6dd244 修掉右键菜单一闪就消失（根因）
4f25080 去掉工具栏上的排序提示
f08500a 排序切换从右键菜单挪到工具栏
911ba6a 右键菜单入口扩展到列头
0ede178 盘符节点改用硬盘图标
22c09c3 加自定义排序（右键菜单调整顺序）
b09d01b 去掉地址栏左边的"路径"标签
6f986f3 地址栏改成面包屑导航
42b4e5d 回退列宽拖拽功能
7da0feb 真正修掉列宽拖不动（指针捕获问题）
bc0ed20 修列宽手柄位置错误和拖不动
e6e236a 去掉上一级/刷新按钮,列宽可拖拽
```

### 推送必须带代理

GitHub 走本地代理 17890（Steam++/Watt Toolkit 提供）。**不带的直接失败**：

```bash
git -c http.proxy=http://127.0.0.1:17890 -c https.proxy=http://127.0.0.1:17890 push
```

**已知偶发失败**：`schannel: failed to receive handshake` 或
`Empty reply from server`。这时候：

- 代理端口本身是通的（`Test-NetConnection 127.0.0.1 -Port 17890` 为 True）
- Python 通过代理访问 GitHub 能拿到 200
- **是 Git 的 schannel（Windows TLS 后端）和代理之间的握手偶发冲突**

处理方式：**等几秒重试**，通常第 2～4 次就成功。指定
`-c http.sslBackend=openssl` 不起作用（这个 Git 版本没编译 openssl，会提示
`Ignoring unavailable SSL backend`）。

### 提交信息约定

**不用 Conventional Commits**。理由：单人项目、没有自动生成发布日志的需求、加前缀只增加负担。
中文即可，写清"这次改了什么、为什么"。

**一次提交只做一件事**。本项目严格执行这条 —— 用户会明确说
"这个留给下一个提交，不要让提交搅乱在一起"。

**提交信息里值得写的内容**（本项目的习惯）：

- 现象是什么（用户怎么感知到的）
- 根因是什么（不只是"改了哪里"）
- 为什么这么改（有取舍的地方写清楚取舍）

### 备份约定

改动前备份到 `D:\DSH\备份\<功能名>-<时间戳>\`，例如
`备份/分组功能-20261214-130714/`。备份的是**改动前的完整文件**，
方便直接拷回去回退。

### 踩过的 git 坑

| 操作 | 后果 |
|---|---|
| `git checkout <哈希>` | 进入游离 HEAD，新提交不属于任何分支 |
| `git branch -D` | 强制删除不检查，但**删分支不删提交** |
| 中文提交信息里有 `D:\` | Bash 会把反斜杠吃掉，写成文件再 `git commit -F` |
| `git add -A` | 会把临时文件（`.commit-msg.txt` 之类）一起提交，`.gitignore` 里要加 `.*.txt` |

---

## 九、给 AI 助手的硬性规矩（测试相关）

### 最重要的一条：默认不要开可见窗口

**用户的真实诉求：** 不要让测试窗口盖住他正在看的画面，不要打断他打字。
他不是在说"软件启动时抢焦点怎么设置"，而是在说**AI 测试期间频繁弹窗打断他**。

所以判定标准是：**能不能在完全不出现在屏幕上的前提下完成验证。**

| 级别 | 做法 | 何时用 |
|---|---|---|
| **首选** | 纯 Node / 纯文本验证,一行窗口都不开 | 逻辑类改动:路径运算、排序、错误码提取、数据变换 |
| **次选** | 构建通过 + 静态检查（grep 关键代码、看产物） | 模板/样式类改动,确认结构正确 |
| **最后** | 开 Electron 窗口,用 `PrintWindow` 离屏截图 | **只有必须看渲染效果时**,且必须收敛到 1 次 |

**绝对禁止**：

| 禁止 | 原因 |
|---|---|
| `SetForegroundWindow` | 直接抢前台,打断用户打字 |
| `SetWindowPos(HWND_TOPMOST)` | 窗口压在一切之上,盖住用户画面 |
| 屏幕抓取（`CopyFromScreen`） | 需要窗口可见且在前台,必然盖住用户 |
| 用记事本 / 计算器 / 画图做测试替身 | 弹窗、抢焦点 |
| 反复开关窗口跑"回归" | 每次都是一次打断,累积起来非常烦 |

### 用 CDP 发真实鼠标事件（验证交互的唯一可靠办法）

2026-12-14 这一轮踩够了合成事件的亏之后，确定的流程：

**1. 带远程调试端口启动**

```powershell
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
Start-Process '.\node_modules\electron\dist\electron.exe' `
  -ArgumentList '.', '--remote-debugging-port=9222' -PassThru
```

**2. 从 Node 连上去**（Node 22 内置 `WebSocket`，不需要装 `ws` 包）

```js
// 拿页面目标
const targets = await getJSON('/json')      // http://127.0.0.1:9222/json
const page = targets.find(t => t.type === 'page')

// 连 WebSocket
const ws = new WebSocket(page.webSocketDebuggerUrl)
// 发 Runtime.evaluate 执行 JS
// 发 Input.dispatchMouseEvent 发真实鼠标事件
```

**3. 鼠标事件的关键参数**

```js
// 右键
{ type: 'mousePressed', x, y, button: 'right', buttons: 2, clickCount: 1 }
{ type: 'mouseReleased', x, y, button: 'right', buttons: 0, clickCount: 1 }

// Ctrl+单击（modifiers: 2 是 Ctrl，1 是 Alt，4 是 Shift）
{ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1, modifiers: 2 }

// 双击（clickCount 传 2）
{ type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 2 }
```

**4. 想看清"发生了什么"，用 MutationObserver 盯 DOM**

右键菜单一闪就消失那个 bug，就是靠这个定位的：

```js
window.__mut = []
const obs = new MutationObserver(() => {
  window.__mut.push((document.querySelector('.menu') ? 'APPEARED' : 'GONE') + ' @' + Date.now())
})
obs.observe(document.body, { childList: true, subtree: true })
```

时间线打出来是 `APPEARED @...466` / `GONE @...467` —— 1 毫秒之差，肉眼和合成事件都看不出来。

**5. 判断"能不能点到"，看 `getBoundingClientRect()` 的实际尺寸**

不能只看元素在不在 DOM 里。`width: 0` 的元素照样存在，但永远点不中。

**6. 等够时间**

- 右键后至少等 **900～1200ms** 再查菜单 DOM
- 页面 reload 后至少等 **5～6 秒** 再操作（Vue 挂载 + 首次读目录）
- `capturePage` 截图前等 **6 秒以上**，太早会拍到没画完的帧

### 实测数据（2026-12-13，500ms 粒度采样）

**Electron 窗口启动瞬间会抢走前台焦点,约 5 秒后自己还回去。**

```
t≈0.5s   DeepSeek Harness → electron(13516)   ← 抢走了
t≈5.0s   electron → DeepSeek Harness(24464)   ← 还回去了
```

之前用 1 秒以上粒度采样会**漏掉这个窗口期**,误判成"不抢焦点"。
这个 5 秒的窗口期足够打断用户正在打的一段字。

**其他实测结论**：

1. **`-WindowStyle Minimized` 对 Electron 无效。** 那个参数是给 `Start-Process` 创建的控制台进程用的,
   Electron 自己创建窗口时不认它,实测窗口照样 1101x771。
2. **DSH 宿主进程本身也会在后台抢焦点。** 这是 DSH 的 GUI 行为,与本项目无关,
   排查时先确认抢焦点的是哪个进程,别急着怪项目代码。

自查当前前台是谁：

```powershell
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WF {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
}
"@
$fg = [WF]::GetForegroundWindow()
$procId = 0
[WF]::GetWindowThreadProcessId($fg, [ref]$procId) | Out-Null
Get-Process -Id $procId | Select-Object Id, ProcessName, MainWindowTitle
```

### 不开窗口能验证什么（举本项目实例）

项目根目录有一个 **`verify.js`**，就是这套思路的落地。**改完代码先跑它：**

```bash
npm run verify
```

它不开任何窗口、不碰焦点。约 **250 项检查**，按 ㉑～㉖ 分组（早期 ①～⑳ 仍在跑）。

| 组 | 检查什么 |
|---|---|
| ① 盘符枚举 | 至少一块盘、格式是 `X:\` |
| ② 路径拆链 | 从盘符根拆到目标、逐级递增、盘符根边界 |
| ③ 错误码提取 | 模拟跨 IPC 丢 `code`，从 message 抠出 EPERM/ENOENT/EACCES/EBUSY |
| ④ 树字段归一化 | `fullPath` → `path`、只留文件夹、无残留字段 |
| ⑤ 主题变量完整性 | 用到的变量都有定义、有 `prefers-color-scheme`、组件无硬编码颜色 |
| ⑩ 菜单项接线 | 每个 `{ key: '...' }` 菜单项都有对应的 `case` 分支（**自动排除内嵌表单字段**） |
| ⑰ 树的收起/展开 | 右键菜单项、绑定位置、样式类 |
| ⑱ 侧边栏收起 | 收/展状态切换、折叠时不渲染树内容 |
| ⑲ 窗口标题 | `资源管理器` |
| ⑳ 工具栏精简 | 没有上一级/刷新按钮、菜单里没有刷新项，但自动刷新机制还在 |
| ㉑ 面包屑地址栏 | 切段、点击跳转、当前段加粗、编辑态 |
| ㉒ 自定义排序 | 默认 `custom`、上移下移、组边界置灰 |
| ㉓ 排序方案存文件 | 不用 localStorage、五个 orders 通道、先写后删、脏数据防御 |
| ㉔ 多套方案切换 | 切换、新建、删除、至少留一套 |
| ㉕ 分组 | 建组/解散/改名/换色、组成员聚拢、组边界限制、`.group-box` 覆盖 grid |
| ㉖ 此电脑为树根 | 虚拟目录标记、面包屑里显示、盘符根上一级、树里不再有该节点 |

**两个"有自动检查兜底"的典型**：

- 第 ⑤ 组："一半深一半浅"那个 bug 的根因（组件里写了硬编码颜色）
- 第 ⑪ 组：右键菜单一闪就消失的根因（document 级 contextmenu 被处理两次）

其他验证手段：

| 要验证的东西 | 不开窗口的做法 |
|---|---|
| 构建是否通过 | `npm run build`,看产物行数和模块数 |
| 组件是否接对 | `grep` 检查 import、props、事件绑定 |
| 渲染效果 | **只能开窗口**,用 `PrintWindow` 离屏截图,只做 1 次 |

### 万一必须开窗口：正确写法

用 `PrintWindow` 离屏截取,窗口不需要在前台:

```powershell
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class W {
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
}
"@
Remove-Item Env:ELECTRON_RUN_AS_NODE -ErrorAction SilentlyContinue
$p = Start-Process '.\node_modules\electron\dist\electron.exe' -ArgumentList '.' -PassThru
Start-Sleep -Seconds 6
$p.Refresh()
$h = $p.MainWindowHandle
$r = New-Object W+RECT
[W]::GetWindowRect($h, [ref]$r) | Out-Null
$bmp = New-Object System.Drawing.Bitmap ($r.Right-$r.Left), ($r.Bottom-$r.Top)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$hdc = $g.GetHdc()
[W]::PrintWindow($h, $hdc, 2)   # flags=2 是 PW_RENDERFULLCONTENT,Chromium 窗口必须用
$g.ReleaseHdc($hdc); $g.Dispose()
$bmp.Save('shot.png', [System.Drawing.Imaging.ImageFormat]::Png)
$bmp.Dispose()
Stop-Process -Id $p.Id -Force
```

**注意**:`PrintWindow` 不碰焦点,但**启动 Electron 本身仍会抢 5 秒焦点**。
所以这仍然是"最后手段",不是"安全做法"。

### 如果用临时主进程做调试

`electron.exe` 的第一个参数被当作 **app 目录**,它读的是该目录的 `package.json` 的 `main` 字段。
想跑自定义入口,就要建一个临时目录,自备 `package.json`:

```
.dbgapp/
├── package.json     {"name":"dbg","main":"main.js"}
└── main.js          require('../out/main/index.js') 后再加探针
```

`.dbgapp` 这类临时目录**用完立刻删**,不要留在仓库里,更不要提交。

### 收尾检查

每次测试结束必须做:

```bash
git status --short          # 确认没有临时文件被带进仓库
tasklist | grep -i electron # 确认没有残留 Electron 进程占着
rm -f .*.png .dbgapp -r     # 清掉截图和临时目录
```

---

## 十、已知问题

| 问题 | 严重度 | 说明 |
|---|---|---|
| 无打包 | 中 | 还不能生成 exe。用户明确说"不用急着打包" |
| 列宽固定不可拖 | 低 | 拖拽在真实鼠标下始终不可用，**已整体回退**（见第六章） |
| 目录图标是 emoji | 低 | Electron on Windows 的 `getFileIcon` 对目录返回的都是磁盘图标 |
| 图标缓存不过期 | 低 | 改了文件关联要重启程序 |
| 深色主题不能手动切 | 低 | 只能跟随系统 |
| 框选够不到列表上方的项 | 低 | 框只能从下方空白区起。原生资源管理器也这样，靠 Ctrl+A 弥补 |
| 没有 Ctrl+A 全选 | 低 | 还没做 |
| 没有 Esc 清空选中 | 低 | 还没做 |
| 没有键盘快捷键 | 低 | 方向键、F2、Delete 都没绑 |
| 剪贴板是应用内的 | 低 | 不能和系统资源管理器互相复制粘贴 |
| 组颜色要手输 16 进制 | 低 | 没有取色器，得自己知道色值 |

---

## 十一、如果要继续做：优先级建议

| 顺序 | 任务 | 理由 |
|---|---|---|
| ~~—~~ | ~~推送到 GitHub~~ | **已完成** |
| ~~—~~ | ~~文件操作~~ | **已完成**（新建/删除/重命名/复制粘贴/冲突处理） |
| ~~—~~ | ~~路径输入框~~ | **已完成**（点面包屑空白进入编辑态） |
| 1 | 打包 exe + 签名 | 交付形态，能双击运行。用户说先不急 |
| 2 | Ctrl+A 全选 / Esc 清空 / 方向键移动 | 框选够不到上方时没法全选，这是目前最影响效率的缺口 |
| 3 | 取色器替代手输 16 进制 | 组颜色现在得知道色值才能改 |
| 4 | 深色/浅色手动切换 | 目前只能跟随系统 |
| 5 | 树的全展开/折叠、当前节点滚动到位 | 大目录下找位置 |
| 6 | 组内拖拽排序 | 现在是右键上移/下移，拖拽更直观 |

**注意**：交付 exe 前要先签名，否则 Windows 会弹"未知发布者"。
签名流程见 `skill windows-code-signing`。

---

## 十二、工具与环境备忘

### 这台机器上验证过的可用工具

| 工具 | 版本 | 用途 |
|---|---|---|
| Node | 22.23.1 | 运行一切 |
| npm | 10.9.8 | 包管理，已配国内镜像 `registry.npmmirror.com` |
| git | 2.56.0 | 版本控制，身份已配 `xyx15x` |
| VS Code | 1.144.0 | 编辑器 |
| Python | 3.10.4 | 辅助脚本 |

### 网络（2026-12-13 实测更新）

- npm 走国内镜像，正常
- **GitHub 直连可用**（原先记的"直连超时"已过时）。`git ls-remote` 直连公开仓库秒回。
- **但环境变量里的代理会干扰认证**：这台机器的 `HTTPS_PROXY=http://127.0.0.1:17890`
  会让带认证的请求返回 `fatal: unable to access ...: Empty reply from server`。
  **推送时绕开代理**：

  ```bash
  env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY git push
  ```

  判断方法：`ls-remote` 公开仓库成功、私有仓库报 `Empty reply from server`，就是代理问题。
- `web_fetch` 工具可以访问 GitHub API，`pwsh` 里 curl 不行（schannel 问题），Python 可以

### 备份约定

改代码前先备份到 `D:\DSH\备份\个性化资源管理器软件-<改动名>-<时间戳>\`，
只备份 `src/` 和 `package.json` 即可（`node_modules` 和 `out` 不用备份）。

### 远程仓库（2026-12-13 已建立）

```
仓库:  https://github.com/xyxio/explorer-app   （Private）
账户:  xyxio
remote: origin → https://github.com/xyxio/explorer-app.git
分支:  main 跟踪 origin/main
```

**注意**：本地 git 署名是 `xyx15x`（提交历史里显示这个名字），
但 **GitHub 账户是 `xyxio`**，两者不是一回事，别搞混。

#### 日常推送

```bash
env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY git push
```

必须绕开代理，原因见上一节。

#### 认证是怎么配的（踩过两个坑）

GitHub 2021 年后不再接受账号密码，必须用 Personal Access Token（PAT）。

**坑一：交互式密码提示出不来**

- 清空 `credential.helper` 想让 git 自己问密码 → 结果是**卡住不动、没有任何提示**
- 设 `core.askpass=""` 想强制提示 → 结果更糟，直接静默卡死
- 结论：**不要指望交互提示**，直接写进凭据管理器

**坑二：凭据助手选哪个**

- `git-credential-manager`（GCM）这台机器**没装**
- `credential.helper wincred` 可用（Windows 原生凭据管理器）

#### 正确的配置步骤

```powershell
# 1. 配置凭据助手
git config --global credential.helper wincred

# 2. 把 token 存进 Windows 凭据管理器（<TOKEN> 换成 ghp_ 开头的串）
cmdkey /generic:git:https://github.com /user:xyxio /pass:<TOKEN>

# 3. 推送（绕开代理）
env -u HTTPS_PROXY -u HTTP_PROXY -u ALL_PROXY git push
```

存进去之后 `git ls-remote` 和 `git push` 都会自动读凭据，不再询问。

**验证凭据是否已存**：

```powershell
cmdkey /list | Select-String -Context 0,2 "git:https://github.com"
```

#### Token 生成

https://github.com/settings/tokens → Generate new token (classic)
→ 勾选 **`repo`** 权限 → 生成后立刻复制（页面关闭就看不到了）

**安全提醒**：`cmdkey` 命令会让 token 明文出现在终端回显里。
如果回显被记录（截图、日志、AI 会话），**用完立刻去 GitHub 撤销**。

---

## 十三、给接手者（人或 AI）的话

这个项目的全部应用源码约 **3700 行**（main 463 + preload 42 + renderer 3186），
外加 755 行验证脚本，完整走通了 Electron 的三层架构，
再加上目录树、错误处理、主题系统这几个真实工程问题。

**它的价值不在于功能多少，而在于每一行都理解过。**

如果继续开发，注意四件事：

**① 一次只改一处，改完立刻验证。** 这个项目踩过的坑里，有一半是"两个错误叠在一起"
导致的排查困难（比如 `precess` 拼写 + 错误的分支加载逻辑；字段名不统一 + 树渲染时机）。

**② 先跑通再优化。** 目录树是先做盘符、再验证链路、最后加递归的，不是一次写完。

**③ 改完要真的跑起来看。** 构建通过不代表能用——字段名不统一那个 bug，
`npm run build` 一路绿灯，只有真的打开窗口点一下才暴露。

**④ 测试不要抢用户焦点。** 见第九节，这是本条规矩的由来。

现有代码里保留了大量中文注释，那些边理解边写的注释比代码本身更能说明当时想的是什么。
**改动时不要顺手删注释**，除非确认那句话已经错了。
