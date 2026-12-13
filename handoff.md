# 个性化资源管理器软件 — Handoff

> 交接文档。最近更新于 2026-12-13，此时项目 14 次提交，已推送到 GitHub 私有仓库。
> 应用源码 599 行（含 index.html），另有 133 行纯 Node 验证脚本 `verify.js`。
> 目的：即使换一个 AI 会话、换一台机器、隔几个月回来，也能接着往下做。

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

| 功能 | 状态 | 实现位置 |
|---|---|---|
| 列出目录内容 | 可用 | `read-dir` 通道 |
| 点文件夹进入子目录 | 可用 | `App.vue` 的 `openItem` |
| 上一级返回 | 可用 | `parent-path` 通道（`dirname`） |
| 双击打开文件 | 可用 | `open-file` 通道（`shell.openPath`） |
| 文件夹优先排序 | 可用 | 主进程 `.sort()` |
| 中文拼音排序 | 可用 | `localeCompare(..., 'zh-CN')` |
| 单击选中态保留 | 可用 | `selectedPath` ref + `:class` |
| 空目录提示 | 可用 | `v-if="items.length === 0"` |
| 文件系统真实图标 | 可用 | `app.getFileIcon` + 按扩展名缓存 |
| 目录图标 | **用 emoji 兜底** | 见"已知问题" |
| **盘符枚举** | 可用 | `list-drives` 通道，A-Z 逐个试探 |
| **左侧目录树** | 可用 | `TreeNode.vue` 递归组件 + 懒加载 |
| **树与列表联动** | 可用 | `revealPath` 自动展开到当前路径 |
| **错误处理** | 可用 | 顶部错误条 + 错误码分类 |
| **加载状态** | 可用 | `isLoading` 显示"读取中…" |
| **深色主题** | 可用 | CSS 变量 + `prefers-color-scheme` 自动跟随 |
| 打包成 exe | 未做 | — |
| 路径可输入 | 未做 | — |

---

## 三、架构：三层代码两个进程

```
┌──────────────────────────────────────────────┐
│ 主进程  src/main/index.js（102 行）           │
│   Node 环境：读写文件、开窗口、系统图标        │
│   入口：package.json 的 "main": out/main/index.js │
└───────────────┬──────────────────────────────┘
                │ IPC，通道名必须两边一致
┌───────────────┴──────────────────────────────┐
│ 渲染进程  src/renderer/（Chromium 页面）      │
│                                               │
│  ├ 隔离世界：src/preload/index.js（18 行）    │
│  │   唯一能用 ipcRenderer / contextBridge     │
│  │                                            │
│  └ 主世界：                                   │
│      ├ App.vue（399 行）   布局、列表、树状态 │
│      └ TreeNode.vue（63 行）递归树节点组件    │
└──────────────────────────────────────────────┘
```

**关键规则**：渲染进程不能读文件，一切经 preload 转发到主进程。

### 四个 IPC 通道

| 通道名 | preload 方法 | 主进程做什么 |
|---|---|---|
| `read-dir` | `readDir(dirPath)` | 读目录 + 取图标 + 排序 |
| `parent-path` | `getParentPath(dirPath)` | `dirname` 取上一级 |
| `open-file` | `openFile(filePath)` | `shell.openPath` |
| `list-drives` | `listDrives()` | 枚举 A-Z 盘符 |

**新增通道要改两处**：主进程 `ipcMain.handle('名字')` + preload `invoke('名字')`。**名字写错不报错，只是永远 pending**。

---

## 四、文件清单

```
D:\DSH\个性化资源管理器软件\
├── package.json               依赖、脚本、main 字段
├── package-lock.json          精确版本锁定（必须入库）
├── electron.vite.config.mjs   三端构建配置
├── verify.js                  纯 Node 验证脚本,不开窗口,18 项检查
├── .gitignore                 排除 node_modules / out / .idea / .vscode
├── .gitattributes             * text=auto（统一 LF）
├── handoff.md                 本文档
└── src/
    ├── main/index.js          主进程，102 行
    ├── preload/index.js       安全桥，18 行
    └── renderer/
        ├── index.html         页面骨架
        └── src/
            ├── main.js        挂载 Vue，5 行
            ├── App.vue        布局、文件列表、树状态，399 行
            └── TreeNode.vue   递归树节点，63 行
```

**`out/` 是构建产物，不入库**。dev 模式下 `out/` 只有 `main` 和 `preload`，`renderer` 在内存里由 Vite 服务器提供。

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

### 为什么主题用 CSS 变量

配色集中在 `:root` 一组变量里，加主题、调色只改一处。
**变量必须定义在非 scoped 的 `<style>` 块**，否则 `TreeNode.vue` 的 scoped 样式读不到，
会出现树深一半、列表浅一半的割裂。

---

## 八、git 状态与操作约定

### 当前

```
* main   9733767 新增 verify.js 纯 Node 验证脚本,测试不再需要开窗口
```

**12 次提交，全部在本地。没有远程仓库。只有 `main` 一条分支。**

### 提交历史（由新到旧）

```
9733767 新增 verify.js 纯 Node 验证脚本,测试不再需要开窗口
8677389 更新 handoff:同步当前状态,新增不抢焦点的测试规矩
ef6a73f 适配深色主题:改用 CSS 变量,跟随系统自动切换
00421cf 加入错误处理与加载状态
272e851 实现左侧目录树:盘符枚举 + 递归 TreeNav + 与文件列表联动
dbde568 添加项目交接文档 handoff.md
3d7fdfe 实现系统图标:按扩展名缓存,目录用 emoji 兜底
65f6695 实现选中态与排序:文件夹优先,中文按拼音
0a84a94 实现双击打开文件:shell.openPath 交给系统默认程序
be7a814 实现目录导航:进入子目录、上一级返回、初始化读取
1872d9d 实现目录读取:主进程 read-dir 通道,界面列出文件
b4262ab 搭建 Electron + Vue 3 骨架,窗口能显示界面
```

### 分支工作流

```bash
git switch main
git switch -c feature/xxx main     # 显式指定起点，不依赖当前所在
# 写代码、提交
git switch main
git merge feature/xxx
git branch -d feature/xxx
```

### 踩过的 git 坑

| 操作 | 后果 |
|---|---|
| `git checkout <哈希>` | 进入游离 HEAD，新提交不属于任何分支 |
| `git switch <哈希>` | 报错拒绝，必须加 `--detach` |
| `git branch -D` | 强制删除不检查，但**删分支不删提交**，提交在历史里就一直在 |
| 短哈希写 3 位 | `invalid reference`，最少 4 位 |
| 中文提交信息 | 正常，无需特殊处理 |

### 提交信息约定

**不用 Conventional Commits**。理由：单人项目、没有自动生成发布日志的需求、加前缀只增加负担。写清"这次改了什么"即可，中文即可。

**一次提交只做一件事**（目录树一次、错误处理一次、深色一次、文档一次），
这样 `git log` 一眼能看出每次改了什么，出问题也好回滚。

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

它不开任何窗口、不碰焦点，覆盖 18 项检查：

| 组 | 检查什么 |
|---|---|
| ① 盘符枚举 | 至少一块盘、格式是 `X:\` |
| ② 路径拆链 | 从盘符根拆到目标、逐级递增、盘符根边界 |
| ③ 错误码提取 | 模拟跨 IPC 丢 `code`，从 message 抠出 EPERM/ENOENT/EACCES/EBUSY |
| ④ 树字段归一化 | `fullPath` → `path`、只留文件夹、无残留字段 |
| ⑤ 主题变量完整性 | 用到的变量都有定义、有 `prefers-color-scheme`、TreeNode 无硬编码颜色 |

第 ⑤ 组尤其有用：**"一半深一半浅"那个 bug 的根因（TreeNode 写了硬编码颜色）现在有自动检查兜底了。**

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
| 目录图标是 emoji | 低 | Electron on Windows 的 `getFileIcon` 限制 |
| 无打包 | 低 | 还不能生成 exe |
| 无远程仓库 | ~~中~~ | **已解决**：2026-12-13 推送到 GitHub 私有仓库 |
| 路径不可输入 | 低 | 只能点、不能直接跳转 |
| 图标缓存不过期 | 低 | 改了文件关联要重启程序 |
| 树没有展开/折叠全部 | 低 | 大目录里找位置要一层层点 |
| 深色主题不能手动切 | 低 | 只能跟随系统，没有开关 |

---

## 十一、如果要继续做：优先级建议

| 顺序 | 任务 | 理由 |
|---|---|---|
| ~~1~~ | ~~推送到 GitHub 私有仓库~~ | **已完成**（2026-12-13） |
| 1 | 打包 exe + 签名 | 交付形态，能双击运行 |
| 2 | 路径输入框 | 体验优化，能直接跳转 |
| 3 | 树的全展开/折叠、当前节点滚动到位 | 大目录下找位置 |
| 4 | 深色/浅色手动切换 | 目前只能跟随系统 |
| 5 | 文件操作（新建、删除、重命名、复制粘贴） | 目前只能浏览，不能管理 |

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

这个项目的全部应用源码只有 **599 行**（含 `index.html`；其中 5 个 js/vue 文件 587 行），
外加 133 行验证脚本，但完整走通了 Electron 的三层架构，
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
