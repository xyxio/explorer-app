# 个性化资源管理器软件 — Handoff

> 交接文档。写于 2026-12-13，此时项目 16 次提交、219 行源码、功能基本可用。
> 目的：即使换一个 AI 会话、换一台机器、隔几个月回来，也能接着往下做。

---

## 一、项目是什么

一个用 **Electron + Vue 3 + JavaScript** 写的 Windows 文件资源管理器，自用。

- 位置：`D:\DSH\个性化资源管理器软件`
- 仓库：**目前只有本地仓库，没有任何远程仓库**（没有 GitHub 私有仓库）
- 分支：`main` 是稳定线，`feature-dirTree` 是当前开发线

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
| **左侧目录树** | **未做** | 下一步 |
| 盘符枚举 | **代码已写一半** | 见"未提交改动" |
| 错误处理 | 未做 | 见"下一步" |
| 加载状态 | 未做 | — |
| 打包成 exe | 未做 | — |

---

## 三、架构：三层代码两个进程

```
┌─────────────────────────────────────────────┐
│ 主进程  src/main/index.js（85 行）           │
│   Node 环境：读写文件、开窗口、系统图标       │
│   入口：package.json 的 "main": out/main/... │
└───────────────┬─────────────────────────────┘
                │ IPC，通道名必须两边一致
┌───────────────┴─────────────────────────────┐
│ 渲染进程  src/renderer/（Chromium 页面）     │
│                                              │
│  ├ 隔离世界：src/preload/index.js（16 行）   │
│  │   唯一能用 ipcRenderer / contextBridge    │
│  │                                           │
│  └ 主世界：src/renderer/src/App.vue（87 行） │
│       Vue 代码，有 DOM，没有文件权限          │
└─────────────────────────────────────────────┘
```

**关键规则**：渲染进程不能读文件，一切经 preload 转发到主进程。

### 四个 IPC 通道

| 通道名 | preload 方法 | 主进程做什么 |
|---|---|---|
| `read-dir` | `readDir(dirPath)` | 读目录 + 取图标 + 排序 |
| `parent-path` | `getParentPath(dirPath)` | `dirname` 取上一级 |
| `open-file` | `openFile(filePath)` | `shell.openPath` |
| （未完成）`list-drives` | `listDrives()` | 枚举 A-Z 盘符 |

---

## 四、文件清单

```
D:\DSH\个性化资源管理器软件\
├── package.json               依赖、脚本、main 字段
├── package-lock.json          精确版本锁定（必须入库）
├── electron.vite.config.mjs   三端构建配置
├── .gitignore                 排除 node_modules / out / .idea / .vscode
├── .gitattributes             * text=auto（统一 LF）
└── src/
    ├── main/index.js          主进程，85 行
    ├── preload/index.js       安全桥，16 行
    └── renderer/
        ├── index.html         页面骨架
        └── src/
            ├── main.js        挂载 Vue，5 行
            └── App.vue        全部界面逻辑，87 行
```

**`out/` 是构建产物，不入库**。dev 模式下 `out/` 只有 `main` 和 `preload`，`renderer` 在内存里由 Vite 服务器提供。

---

## 五、怎么跑起来

```bash
cd 'D:\DSH\个性化资源管理器软件'
npm install          # 首次，或换机器
npm run dev          # 开发，带热更新和 DevTools
npm run build        # 生产构建
```

### 三个环境坑（都踩过）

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

---

## 八、未提交的改动

当前 `feature-dirTree` 分支有 1 个文件未提交：

```
M src/main/index.js
```

内容：加了一行 `import {accessSync, constants} from 'node:fs'`，**但 `list-drives` 通道还没写**。

这是做盘符枚举做到一半。**要么补完提交，要么丢弃。**

---

## 九、下一步：目录树

### 分三步，别一次做完

**第一步：盘符枚举**（做到一半）

```js
ipcMain.handle('list-drives', () => {
    const drives = []
    for (let i = 65; i <= 90; i++) {
        const letter = String.fromCharCode(i)
        const root = letter + ':\\'
        try {
            accessSync(root, constants.F_OK)
            drives.push({ name: letter + ':', path: root })
        } catch { }
    }
    return drives
})
```

实测 26 次检查 1ms。preload 加 `listDrives`，界面加一排盘符按钮，点一下 `loadDir(d.path)`。

**第二步：树形结构**

- 组件拆分：从 `App.vue` 拆出 `DirTree.vue` 和 `FileList.vue`
- 递归组件：树节点自己渲染自己
- 懒加载：点开才读子目录，**不要一次读完整个磁盘**

**第三步：错误处理**（建议提前到第二步之前）

```js
const loadDir = async (target) => {
    if (target) currentPath.value = target
    try {
        items.value = await window.api.readDir(currentPath.value)
    } catch (e) {
        items.value = []
        alert('读取失败：' + e.message)
    }
}
```

**为什么必须做**：读 `C:\System Volume Information` 这类目录会抛 EACCES，现在没人 catch，界面看起来像卡死。

---

## 十、git 状态与操作约定

### 当前

```
* feature-dirTree  748c59d 调整代码注释
  main             42741bd 补充代码注释
```

**16 次提交，全部在本地。没有远程仓库。**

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

---

## 十一、已知问题

| 问题 | 严重度 | 说明 |
|---|---|---|
| 目录图标是 emoji | 低 | Electron on Windows 的 `getFileIcon` 限制 |
| 无错误处理 | **中** | 读受保护目录时静默失败，界面像卡死 |
| 无加载状态 | 中 | 读大目录时有短暂无反馈 |
| 路径不可输入 | 低 | 只能点、不能直接跳转 |
| 无打包 | 低 | 还不能生成 exe |
| 无远程仓库 | **中** | 换机器或硬盘坏了就没了 |
| 图标缓存不过期 | 低 | 改了文件关联要重启程序 |

---

## 十二、如果要继续做：优先级建议

| 顺序 | 任务 | 理由 |
|---|---|---|
| 1 | 补完盘符枚举 | 已做一半，收尾成本低 |
| 2 | 错误处理 | 20 行代码，收益立刻可见 |
| 3 | 推送到 GitHub 私有仓库 | 备份，换机器能继续 |
| 4 | 组件拆分 + 目录树 | 最大的功能块 |
| 5 | 加载状态、路径输入 | 体验优化 |
| 6 | 打包 exe + 签名 | 交付形态 |

---

## 十三、工具与环境备忘

### 这台机器上验证过的可用工具

| 工具 | 版本 | 用途 |
|---|---|---|
| Node | 22.23.1 | 运行一切 |
| npm | 10.9.8 | 包管理，已配国内镜像 `registry.npmmirror.com` |
| git | 2.56.0 | 版本控制，身份已配 `xyx15x` |
| VS Code | 1.144.0 | 编辑器 |
| Python | 3.10.4 | 辅助脚本 |

### 网络

- npm 走国内镜像，正常
- **GitHub 直连超时**，git 命令需要配代理（`127.0.0.1:17890`）才能 push/pull
- `web_fetch` 工具可以访问 GitHub API，`pwsh` 里 curl 不行（schannel 问题），Python 可以

### 一个调试技巧

**浏览器里打不开数据**是正常的——`window.api` 是 preload 在窗口创建时注入的，普通浏览器没有。想在浏览器里调样式，临时在 `onMounted` 塞假数据。想在 Electron 里调组件树，装 `vite-plugin-vue-devtools`（已装）。

---

## 十四、给接手者（人或 AI）的话

这个项目的全部源码只有 **219 行**，但完整走通了 Electron 的三层架构。

**它的价值不在于功能多少，而在于每一行都理解过。**

如果继续开发，注意两件事：

**① 一次只改一处，改完立刻验证。** 这个项目踩过的坑里，有一半是"两个错误叠在一起"导致的排查困难（比如 `precess` 拼写 + 错误的分支加载逻辑）。

**② 先跑通再优化。** 目录树不要一开始就做递归 + 懒加载 + 组件拆分的完整版，先做盘符列表，验证链路，再往上加。

现有代码里保留了大量中文注释，那些边理解边写的注释比代码本身更能说明当时想的是什么。**改动时不要顺手删注释**，除非确认那句话已经错了。
