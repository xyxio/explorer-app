// 纯 Node 验证脚本 —— 不开任何窗口，不抢焦点。
// 用法：node verify.js
//
// 为什么要有这个脚本：
//   反复启动 Electron 窗口会抢焦点、打断用户。这个项目的大部分逻辑
//   （盘符枚举、路径拆链、错误码提取、字段归一化）都是纯数据变换，
//   完全可以脱离 Electron 在 Node 里验证。
//
// 改完代码先跑这个，通过了再考虑要不要开窗口看效果。

const { dirname, extname, join, basename } = require('node:path')
const { accessSync, constants, readFileSync, existsSync } = require('node:fs')

let failed = 0
const check = (name, cond, detail = '') => {
    console.log(`  [${cond ? 'PASS' : 'FAIL'}] ${name}${detail ? '  ' + detail : ''}`)
    if (!cond) failed++
}

// ===== ① 盘符枚举（与 src/main/index.js 的 list-drives 同逻辑） =====
const enumerateDrives = () => {
    const drives = []
    for (let i = 65; i <= 90; i++) {
        const letter = String.fromCharCode(i)
        const root = letter + ':\\'
        try { accessSync(root, constants.F_OK); drives.push(root) } catch {}
    }
    return drives
}

console.log('① 盘符枚举')
const drives = enumerateDrives()
check('至少找到一块盘', drives.length > 0, JSON.stringify(drives))
check('每个盘符都以 :\\ 结尾', drives.every(d => /^[A-Z]:\\$/.test(d)))

// ===== ② revealPath 的拆链（与 App.vue 同逻辑） =====
// 目标：从盘符根一路拆到目标路径，用于让树自动展开
const chainOf = (path) => {
    let cursor = path
    const chain = []
    while (true) {
        chain.unshift(cursor)
        const parent = dirname(cursor)
        if (parent === cursor) break
        cursor = parent
    }
    return chain
}

console.log('② 路径拆链')
const target = 'D:\\DSH\\个性化资源管理器软件'
const chain = chainOf(target)
check('链条第一项是盘符根', chain[0] === 'D:\\', chain[0])
check('链条最后一项是目标', chain[chain.length - 1] === target)
check('链条逐级递增', chain.every((p, i) => i === 0 || dirname(p) === chain[i - 1]))

// 边界：盘符根本身只拆出自己一项
const rootChain = chainOf('D:\\')
check('盘符根只产出一项', rootChain.length === 1 && rootChain[0] === 'D:\\')

// ===== ③ 错误码提取（与 App.vue 的 errorCodeOf 同逻辑） =====
// 关键背景：Error 对象跨 IPC 后自定义 code 字段会丢失，只能从 message 抠
const errorCodeOf = (e) => {
    if (e?.code) return e.code
    const m = String(e?.message || '')
    const hit = m.match(/\b(EACCES|EPERM|ENOENT|EBUSY|ENOTDIR|EISDIR|EINVAL)\b/)
    return hit ? hit[1] : ''
}

console.log('③ 错误码提取（模拟跨 IPC 丢失 code）')
const ipcCases = [
    ["EPERM: operation not permitted, scandir 'D:\\System Volume Information'", 'EPERM'],
    ["ENOENT: no such file or directory, scandir 'D:\\不存在'", 'ENOENT'],
    ['EACCES: permission denied', 'EACCES'],
    ['EBUSY: resource busy or locked', 'EBUSY'],
    ['某个没有错误码的普通错误', '']
]
for (const [msg, expected] of ipcCases) {
    // 模拟跨进程序列化：仅保留 message，丢掉 code
    const overIPC = Object.assign(new Error(`Error invoking remote method 'read-dir': Error: ${msg}`), {})
    check(`从 message 提取 ${expected || '(无)'}`, errorCodeOf(overIPC) === expected, `实际=${errorCodeOf(overIPC) || '(空)'}`)
}

// ===== ④ 树字段归一化（与 App.vue 的 loadChildren 同逻辑） =====
// readDir 返回 fullPath，树统一用 path，这里验证映射正确且只保留文件夹
console.log('④ 树字段归一化')
const fakeReadDir = [
    { name: '文件夹A', isDirectory: true, fullPath: 'D:\\x\\文件夹A', icon: '' },
    { name: '文件.txt', isDirectory: false, fullPath: 'D:\\x\\文件.txt', icon: '' }
]
const treeItems = fakeReadDir
    .filter(i => i.isDirectory)
    .map(i => ({ name: i.name, path: i.fullPath }))
check('只保留文件夹', treeItems.length === 1)
check('字段名是 path 不是 fullPath', treeItems[0].path === 'D:\\x\\文件夹A')
check('没有残留 fullPath 字段', !('fullPath' in treeItems[0]))

// ===== ⑤ 主题变量完整性（静态检查 App.vue） =====
console.log('⑤ 主题变量完整性')
const appPath = 'src/renderer/src/App.vue'
const treePath = 'src/renderer/src/TreeNode.vue'
if (existsSync(appPath)) {
    const src = readFileSync(appPath, 'utf8')
    // 找出所有用到 var(--x) 的地方
    const used = new Set([...src.matchAll(/var\(--([a-z-]+)\)/g)].map(m => m[1]))
    // 找出定义了 --x: 的地方
    const defined = new Set([...src.matchAll(/--([a-z-]+):/g)].map(m => m[1]))
    const missing = [...used].filter(v => !defined.has(v))
    check('所有用到的变量都有定义', missing.length === 0, missing.length ? '缺:' + missing.join(',') : `共 ${used.size} 个`)

    // 必须有媒体查询，否则深色跟随失效
    check('有 prefers-color-scheme 查询', src.includes('prefers-color-scheme'))
    // 变量必须定义在非 scoped 的 style 块里，TreeNode 才能读到
    check('存在非 scoped 的 style 块', /<style>\s*\n[^<]*?:root/.test(src))
}

if (existsSync(treePath)) {
    const treeSrc = readFileSync(treePath, 'utf8')
    // TreeNode 不应该有硬编码颜色（必须全部走变量），否则深浅色会割裂
    const hardcoded = [...treeSrc.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0])
    check('TreeNode.vue 无硬编码颜色', hardcoded.length === 0, hardcoded.length ? '发现:' + hardcoded.join(',') : '')

    // 展开箭头用 CSS 三角形画，不能用字符。
    // 字符依赖字体字形，之前用 ▸/▾ 在中文环境下退化成了 ○，用 ＋/− 又和资源管理器不像。
    check('箭头不再用字符（＋ − ▸ ▾ ○）', !/[＋−▸▾○▶▼]/.test(treeSrc),
        /[＋−▸▾○▶▼]/.test(treeSrc) ? '仍残留字符箭头' : '')
    check('箭头用 border 画三角', /border-width:\s*5px 0 5px 7px/.test(treeSrc))
    check('展开态用 rotate 旋转', /\.arrow\.expanded[\s\S]{0,60}rotate\(90deg\)/.test(treeSrc))
    check('三角颜色走变量', /border-color:[^;]*var\(--arrow\)/.test(treeSrc))
    // 树的 ul/li 必须去掉默认圆点，否则会出现一排 ○
    check('子列表去掉圆点', /\.children\s*\{[\s\S]{0,120}list-style:\s*none/.test(treeSrc))
    // 展开态通过类名控制，而不是切换字符
    check('展开态绑定 expanded 类', /:class="\{ expanded: isExpanded/.test(treeSrc))
    // 点击/双击节点不能选中文字。
    // 全局 li 上有 user-select: none，但节点名字是 span 不是 li，管不到
    check('树节点禁止选中文字', /\.node\s*\{[\s\S]{0,300}user-select:\s*none/.test(treeSrc))
    check('箭头和名字也禁止选中', /\.node \.arrow,\s*\n\.node > span\s*\{[\s\S]{0,100}user-select:\s*none/.test(treeSrc))

    // 树节点悬停高亮必须画在 .node 上。
    // 全局的 li:hover 只给 li 上色，而节点的 div 铺满整行、把 li 的背景盖住了，
    // 所以高亮必须写在 .node 自己身上，否则鼠标移上去完全没有反应。
    check('树节点有悬停高亮', /\.node:hover\s*\{[\s\S]{0,80}background:\s*var\(--bg-hover\)/.test(treeSrc))
    // 当前目录用 .node.current 整行高亮，不再用名字 span 的 active 类
    check('当前目录整行高亮', /\.node\.current\s*\{[\s\S]{0,80}background:\s*var\(--bg-selected\)/.test(treeSrc))
    check('模板绑定 current 类', /class="node"[\s\S]{0,60}:class="\{ current: currentPath === node\.path \}"/.test(treeSrc))
    // 不能同时存在 span.active，否则会叠出双重背景
    check('名字 span 不再单独上色', !/span\.active/.test(treeSrc))
    // 当前目录悬停时要保持选中色，不能被 hover 覆盖
    check('当前目录悬停保持选中色', /\.node\.current:hover\s*\{[\s\S]{0,80}background:\s*var\(--bg-selected\)/.test(treeSrc))
    // 必须是 inline-flex：div 默认占满整行，悬停高亮会横贯整个侧边栏
    check('节点用 inline-flex 收缩宽度', /\.node\s*\{[\s\S]{0,200}display:\s*inline-flex/.test(treeSrc))

    // ===== 盘符图标 =====
    // 盘符根用硬盘 SVG，其余节点用文件夹 emoji
    check('能识别盘符根节点', /const isDrive = computed\(\(\) => \/\^\[A-Za-z\]:\\\\\$\/\.test/.test(treeSrc))
    check('盘符用 SVG 图标', treeSrc.includes('class="drive-icon"') && treeSrc.includes('<svg'))
    check('盘符图标继承文字色', treeSrc.includes('fill="currentColor"'))
    check('非盘符仍用文件夹图标', treeSrc.includes('class="folder-icon"'))
    // 图标宽度必须统一，否则盘符行和文件夹行文字左边会错位
    check('盘符图标宽度统一', /\.drive-icon\s*\{[\s\S]{0,200}width:\s*16px/.test(treeSrc))
    check('文件夹图标宽度统一', /\.folder-icon\s*\{[\s\S]{0,200}width:\s*16px/.test(treeSrc))
    check('图标与文字垂直居中', /\.label\s*\{[\s\S]{0,150}align-items:\s*center/.test(treeSrc))
}

// ===== ⑥ 文件操作：名称校验与重名生成 =====
// 这两段逻辑决定"用户能不能用名字把文件写到别的目录去"，必须验证
console.log('⑥ 文件操作校验')

// 与 src/main/index.js 的 assertValidName 同逻辑
const assertValidName = (name) => {
    if (typeof name !== 'string' || name.trim() === '') {
        throw new Error('EINVAL: 名称不能为空')
    }
    if (/[\\/:*?"<>|]/.test(name)) {
        throw new Error('EINVAL: 名称不能包含 \\ / : * ? " < > |')
    }
    if (name === '.' || name === '..') {
        throw new Error('EINVAL: 名称不合法')
    }
    return name.trim()
}

const validNames = ['报告.txt', '新建文件夹', 'a', '文件 (2).txt', '带空格 的名字']
const invalidNames = ['', '   ', 'a/b', 'a\\b', '..', '.', 'a:b', 'a*b', 'a?b', 'a"b', 'a<b', 'a>b', 'a|b']

for (const n of validNames) {
    let ok = true
    try { assertValidName(n) } catch { ok = false }
    check(`合法名称被接受: ${JSON.stringify(n)}`, ok)
}
for (const n of invalidNames) {
    let rejected = false
    try { assertValidName(n) } catch { rejected = true }
    check(`非法名称被拒绝: ${JSON.stringify(n)}`, rejected)
}

// 路径穿越防护：这几种写法如果通过校验，就能写到父目录去
check('拒绝 ../ 穿越', (() => { try { assertValidName('../evil'); return false } catch { return true } })())

// 重名生成：报告.txt => 报告 (2).txt => 报告 (3).txt
// existing 是"已存在的路径"数组，用来模拟文件系统
const findFreeName = async (dir, name, existing) => {
    const ext = extname(name)
    const stem = ext ? name.slice(0, -ext.length) : name
    let i = 2
    while (true) {
        const candidate = join(dir, `${stem} (${i})${ext}`)
        if (!existing.includes(candidate)) return candidate
        i++
        if (i > 9999) throw new Error('EEXIST: 无法生成不冲突的名称')
    }
}

;(async () => {
    const dir = 'D:\\x'
    // 情况一：报告.txt 已存在，报告 (2).txt 不存在 => 应该给出 (2)
    let r = await findFreeName(dir, '报告.txt', [join(dir, '报告.txt')])
    check('重名生成 报告.txt => 报告 (2).txt', r === join(dir, '报告 (2).txt'), basename(r))

    // 情况二：报告.txt 和 报告 (2).txt 都存在 => 应该给出 (3)
    r = await findFreeName(dir, '报告.txt', [join(dir, '报告.txt'), join(dir, '报告 (2).txt')])
    check('连续重名 => 报告 (3).txt', r === join(dir, '报告 (3).txt'), basename(r))

    // 情况三：没有扩展名的文件夹，后缀应该加在最后而不是中间
    r = await findFreeName(dir, '新建文件夹', [join(dir, '新建文件夹')])
    check('无扩展名 => 新建文件夹 (2)', r === join(dir, '新建文件夹 (2)'), basename(r))

    // 情况四：多扩展名 .tar.gz，只把最后一段当扩展名（与 Windows 行为一致）
    r = await findFreeName(dir, 'a.tar.gz', [join(dir, 'a.tar.gz')])
    check('多扩展名 => a.tar (2).gz', r === join(dir, 'a.tar (2).gz'), basename(r))

    // ===== ⑦ IPC 通道两端是否对齐 =====
    console.log('⑦ IPC 通道对齐')
    const mainSrc = readFileSync('src/main/index.js', 'utf8')
    const preloadSrc = readFileSync('src/preload/index.js', 'utf8')
    // 主进程注册的通道名
    const mainChannels = new Set([...mainSrc.matchAll(/ipcMain\.handle\(\s*'([a-z-]+)'/g)].map(m => m[1]))
    // preload 里 invoke 的通道名
    const preloadChannels = new Set([...preloadSrc.matchAll(/ipcRenderer\.invoke\(\s*'([a-z-]+)'/g)].map(m => m[1]))

    const missingInPreload = [...mainChannels].filter(c => !preloadChannels.has(c))
    const missingInMain = [...preloadChannels].filter(c => !mainChannels.has(c))
    check('主进程注册的通道都在 preload 里暴露', missingInPreload.length === 0,
        missingInPreload.length ? 'preload 缺:' + missingInPreload.join(',') : `共 ${mainChannels.size} 个`)
    check('preload 调用的通道都在主进程注册', missingInMain.length === 0,
        missingInMain.length ? '主进程缺:' + missingInMain.join(',') : '')

    // ===== ⑧ 危险操作的安全约束 =====
    console.log('⑧ 危险操作安全约束')
    // 删除必须走回收站，不能出现 rm 直接删用户文件
    // 删除走静音 SHFileOperation 回收站（不用 shell.trashItem：权限不足时会弹系统对话框卡住）
    check('删除走静音回收站', mainSrc.includes('DshSilentRecycle') && mainSrc.includes('runSilentTrash'))
    // 新建文件用 wx 独占标志，避免覆盖已有文件
    check('新建文件用 wx 独占标志', /writeFile\([^)]*flag:\s*'wx'/.test(mainSrc))
    // 重命名前检查目标是否存在
    check('重命名前检查目标已存在', /rename[\s\S]{0,200}exists\(target\)|exists\(target\)[\s\S]{0,200}rename/.test(mainSrc))
    // 必须有名称校验函数
    check('有名称校验 assertValidName', mainSrc.includes('assertValidName'))

    // ===== ⑦b 命令行启动路径（文件夹右键 / DSH 在本地打开） =====
    console.log('⑦b 启动路径参数')
    check('有 startup-path 通道', mainSrc.includes("ipcMain.handle('startup-path'"))
    check('preload 暴露 startupPath', preloadSrc.includes('startupPath'))
    check('启动参数支持 file:// URI', mainSrc.includes('fileURLToPath'))
    check('启动参数过滤 Electron 的 . 参数', mainSrc.includes("if (a === '.' || a === './') continue"))

    // ===== ⑨ 界面组件完整性 =====
    console.log('⑨ 界面组件完整性')
    const appSrc = readFileSync('src/renderer/src/App.vue', 'utf8')
    const modalSrc = readFileSync('src/renderer/src/Modal.vue', 'utf8')
    const menuSrc = readFileSync('src/renderer/src/ContextMenu.vue', 'utf8')
    // 行内重命名:名字原地变输入框,不再弹对话框
    check('重命名走行内编辑', appSrc.includes('const startRename ='))
    check('行内输入框样式', /\.rename-input[\s,{]/.test(appSrc))
    check('重命名不再弹窗', appSrc.includes('renamingPath'))
    check('回车提交', appSrc.includes('@keydown.enter.prevent="commitRename"'))
    check('Esc 取消', appSrc.includes('@keydown.esc.prevent="cancelRename"'))
    check('失焦也提交', appSrc.includes('@blur="commitRename"'))
    check('文件只选主名', appSrc.includes('item.name.lastIndexOf'))
    // 改名后同步排序方案里的旧名字,否则改名项会被当成新项追加到末尾、掉出原组
    check('改名同步排序方案', appSrc.includes('schemeOrders.value = { ...schemeOrders.value, [p]: order.map'))
    check('改名同步分组', appSrc.includes('g.items.includes(item.name)'))
    // 输入框在 v-for 里,字符串 ref 会被收成数组导致 focus 静默失败,必须用函数式 ref
    check('输入框用函数式 ref', appSrc.includes(':ref="setRenameInput"'))
    check('渲染层读取启动路径', appSrc.includes('window.api.startupPath()'))

    // 全局禁止选中文字：容器层也要设，否则在树里按下鼠标往外拖会产生跨元素选区，
    // 只在节点上设 user-select: none 挡不住这种拖选
    check('全局禁止选中文字', /html,\s*\nbody\s*\{[\s\S]{0,500}user-select:\s*none/.test(appSrc))
    // 但输入框必须能选，否则没法复制粘贴
    check('输入框恢复可选中', /input,\s*\ntextarea\s*\{[\s\S]{0,100}user-select:\s*text/.test(appSrc))

    // 选中色必须是中性灰，不能是蓝色系。
    // 蓝色（#cfe3ff / #094771 这类）和系统"选中文字"的高亮几乎一样，
    // 用户会误以为文字被选中了 —— 这个误解实际发生过一次。
    const selColors = [...appSrc.matchAll(/--bg-selected:\s*(#[0-9a-fA-F]{3,8})/g)].map(m => m[1])
    check('选中色有定义（浅色+深色各一套）', selColors.length === 2, `找到 ${selColors.length} 个`)
    const isNeutralGray = hex => {
        const h = hex.replace('#', '')
        const r = parseInt(h.slice(0, 2), 16)
        const g = parseInt(h.slice(2, 4), 16)
        const b = parseInt(h.slice(4, 6), 16)
        // RGB 三个通道差值小于 12 就算中性灰（没有明显色调）
        return Math.max(r, g, b) - Math.min(r, g, b) < 12
    }
    for (const c of selColors) {
        check(`选中色是中性灰: ${c}`, isNeutralGray(c), isNeutralGray(c) ? '' : '偏色，可能被误认成选中文字')
    }
    // 强调色和选中色不能混用（曾经把 --bg-selected 当文字色用过）
    check('有独立的 --accent 强调色', /--accent:\s*#/.test(appSrc))

    // App.vue 里不能有全局的 li:hover / li { } 规则。
    // 树的节点也包在 li 里，全局给 li 上色会让悬停时整行被涂满，
    // 看起来像"高亮命中了整个盘符" —— 这个 bug 实际发生过。
    const globalLiHover = /^li:hover\s*\{/m.test(appSrc)
    check('没有全局 li:hover', !globalLiHover, globalLiHover ? '会让树节点悬停时整行高亮' : '')
    const globalLiBase = /^li\s*\{/m.test(appSrc)
    check('没有全局 li 基础样式', !globalLiBase, globalLiBase ? '树的 li 会被加内边距/手型光标' : '')
    // 文件列表的样式必须限定作用域
    check('文件列表悬停限定在 .file-list', /\.file-list li:hover\s*\{/.test(appSrc))
    // App.vue 不能重复定义 .node（会和 TreeNode.vue 的 scoped 样式冲突）
    check('App.vue 不重复定义 .node', !/^\.node\s*\{/m.test(appSrc), /^\.node\s*\{/m.test(appSrc) ? '会和组件内样式打架' : '')

    // 组件必须被 import 且注册使用
    check('App.vue 引入了 Modal', appSrc.includes("from './Modal.vue'"))
    check('App.vue 引入了 ContextMenu', appSrc.includes("from './ContextMenu.vue'"))
    check('App.vue 模板里用了 Modal', /<Modal[\s>]/.test(appSrc))
    check('App.vue 模板里用了 ContextMenu', /<ContextMenu[\s>]/.test(appSrc))

    // Modal 必须有插槽，否则冲突处理的按钮放不进去
    check('Modal 定义了默认插槽', modalSrc.includes('<slot'))

    // 三个新组件都不应该出现硬编码颜色（主题靠变量）
    for (const [name, src] of [['Modal.vue', modalSrc], ['ContextMenu.vue', menuSrc]]) {
        // 允许 rgba() 半透明遮罩，但禁止 #rrggbb 硬编码
        const hard = [...src.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map(m => m[0])
        // 危险操作的红色是刻意保留的品牌色，允许 c42b1c / e5534b
        // UAC 盾牌的琥珀色也是刻意保留的警示色（仿 Windows 原生盾牌）
        const allowed = new Set(['#c42b1c', '#e5534b', '#f0b429', '#b97f0e', '#3b2b05'])
        const bad = hard.filter(h => !allowed.has(h.toLowerCase()))
        check(`${name} 无意外硬编码颜色`, bad.length === 0, bad.length ? '发现:' + bad.join(',') : '')
    }

    // 右键菜单必须防止超出窗口
    check('ContextMenu 有边界调整逻辑', menuSrc.includes('window.innerWidth') && menuSrc.includes('window.innerHeight'))
    // 菜单要能点外面关闭
    check('ContextMenu 支持点外部关闭', menuSrc.includes('mousedown'))

    // ===== ⑩ 文件操作界面接线 =====
    console.log('⑩ 文件操作界面接线')
    // 右键菜单的每个 key 都要有处理分支。
    // 注意排除内嵌表单的字段({ key: 'name', label: '组名' } 这种)——
    // 那些是输入框名,不是菜单项,由 form-submit 统一处理
    const formFieldKeys = new Set()
    for (const m of appSrc.matchAll(/form: \{[\s\S]{0,600}?fields: \[([\s\S]{0,600}?)\]/g)) {
        for (const f of m[1].matchAll(/key: '([a-z-]+)'/g)) formFieldKeys.add(f[1])
    }
    const menuKeys = [...appSrc.matchAll(/\{ key: '([a-z-]+)'/g)].map(m => m[1])
    const uniqKeys = [...new Set(menuKeys)].filter(k => !formFieldKeys.has(k))
    // 开关型菜单项(时间方式)不走 case 分支:onMenuToggleSelect 里按前缀处理
    const toggleHandled = uniqKeys.filter(k => appSrc.includes(`key.startsWith('${k.split('-')[0]}-')`))
    const missingHandlers = uniqKeys.filter(k => !appSrc.includes(`case '${k}'`) && !toggleHandled.includes(k))
    // 地址栏右键菜单:剪切/复制/粘贴/全选
    check('地址栏右键有菜单', appSrc.includes('const onPathContextMenu =') && appSrc.includes("key: 'path-copy'"))
    check('地址栏菜单四项齐全', appSrc.includes("'path-cut'") && appSrc.includes("'path-copy'") && appSrc.includes("'path-paste'") && appSrc.includes("'path-selectall'"))
    check('右键时输入框失焦被保护', appSrc.includes('const onPathBlur =') && appSrc.includes('if (pathMenuOpen.value) return'))
    check('菜单关闭区分是否执行过动作', appSrc.includes('const onMenuClose =') && appSrc.includes('if (!pathMenuActed.value) cancelEditPath()'))
    check('粘贴读剪贴板', appSrc.includes('clipboardReadText().then(text => splicePathInput(text'))
    check('preload 暴露剪贴板读写', preloadSrc.includes('clipboardReadText') && preloadSrc.includes('clipboardWriteText'))
    check('右键菜单每个项都有处理分支', missingHandlers.length === 0,
        missingHandlers.length ? '缺:' + missingHandlers.join(',') : `共 ${uniqKeys.length} 项`)

    // 界面调用的 api 方法必须在 preload 里存在
    const apiCalls = [...new Set([...appSrc.matchAll(/window\.api\.([a-zA-Z]+)\(/g)].map(m => m[1]))]
    const preloadApiNames = new Set([...preloadSrc.matchAll(/^\s*([a-zA-Z]+):/gm)].map(m => m[1]))
    const missingApi = apiCalls.filter(a => !preloadApiNames.has(a))
    check('界面调用的 api 都在 preload 里暴露', missingApi.length === 0,
        missingApi.length ? '缺:' + missingApi.join(',') : `共 ${apiCalls.length} 个`)

    // 删除必须走确认框（不能点了就删）
    check('删除前有确认框', /askTrash[\s\S]{0,400}title:\s*'删除到回收站'/.test(appSrc))
    // 回收站失败时 Electron 只给笼统英文，界面要翻译成能指导排查的中文
    check('回收站失败有中文提示', appSrc.includes('Failed to perform delete operation'))
    // 盘符根/虚拟节点不能交给回收站
    check('不能删除盘符', mainSrc.includes('不能删除盘符'))
    // ===== 7c 删除提权重启 =====
    console.log('7c 删除提权重启')
    check('有 is-elevated 通道', mainSrc.includes("ipcMain.handle('is-elevated'"))
    check('用 whoami 判提权', mainSrc.includes('S-1-16-12288'))
    check('有 restart-elevated 通道', mainSrc.includes("ipcMain.handle('restart-elevated'"))
    check('用 RunAs 提权启动', mainSrc.includes('-Verb RunAs'))
    check('有 startup-trash 通道', mainSrc.includes("ipcMain.handle('startup-trash'"))
    check('待删除列表走临时文件', mainSrc.includes('--retry-trash='))
    check('preload 暴露提权 API', preloadSrc.includes('isElevated') && preloadSrc.includes('restartElevated') && preloadSrc.includes('startupTrash'))
    check('界面有管理员状态', appSrc.includes('const isAdmin = ref(false)'))
    check('删除失败弹提权框', appSrc.includes("title: '需要管理员权限'"))
    check('提权重启按钮', appSrc.includes("confirmText: '以管理员身份重启'"))
    check('启动后自动重试删除', appSrc.includes('window.api.startupTrash()'))

    // 文件变动后必须清树缓存，否则树里显示的还是旧内容
    check('变动后清空树缓存', /refreshAfterChange[\s\S]{0,200}treeOf\.value\s*=\s*\{\}/.test(appSrc))

    // ===== ⑪ 格式化函数（大小、时间） =====
    console.log('⑪ 格式化函数')
    // 与 App.vue 里 formatSize / formatTime 同逻辑
    const formatSize = bytes => {
        if (bytes === null || bytes === undefined) return '-'
        if (bytes < 1024) return bytes + ' B'
        const units = ['KB', 'MB', 'GB', 'TB']
        let v = bytes / 1024
        let i = 0
        while (v >= 1024 && i < units.length - 1) { v /= 1024; i++ }
        return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ' + units[i]
    }
    check('0 字节 => 0 B', formatSize(0) === '0 B', formatSize(0))
    check('1023 => 1023 B', formatSize(1023) === '1023 B', formatSize(1023))
    check('1024 => 1.0 KB', formatSize(1024) === '1.0 KB', formatSize(1024))
    check('1536 => 1.5 KB', formatSize(1536) === '1.5 KB', formatSize(1536))
    check('1048576 => 1.0 MB', formatSize(1048576) === '1.0 MB', formatSize(1048576))
    check('大于10不保留小数 => 15 MB', formatSize(15 * 1048576) === '15 MB', formatSize(15 * 1048576))
    check('1GB 正确', formatSize(1024 ** 3) === '1.0 GB', formatSize(1024 ** 3))
    check('1TB 正确', formatSize(1024 ** 4) === '1.0 TB', formatSize(1024 ** 4))
    check('null => -', formatSize(null) === '-')

    const formatTime = ms => {
        if (!ms) return '-'
        const d = new Date(ms)
        const p = n => String(n).padStart(2, '0')
        return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
    }
    const t = formatTime(new Date(2026, 0, 5, 9, 3).getTime())
    check('时间格式补零 => 2026-01-05 09:03', t === '2026-01-05 09:03', t)
    check('时间 null => -', formatTime(null) === '-')

    // ===== ⑫ 主进程 read-dir 返回了新字段 =====
    console.log('⑫ read-dir 字段完整性')
    check('read-dir 返回 size', /size:\s*st\.size/.test(mainSrc))
    check('read-dir 返回 mtime', /mtime/.test(mainSrc))
    check('read-dir 返回 childCount', /childCount/.test(mainSrc))
    check('有 getMeta 辅助函数', mainSrc.includes('const getMeta'))
    // 目录不能递归统计大小（会卡死）
    check('目录不递归算大小', /isDirectory\)\s*\{[\s\S]{0,300}readdir\(fullPath\)/.test(mainSrc))

    // ===== ⑬ 界面新功能 =====
    console.log('⑬ 界面新功能接线')
    check('有路径输入框', appSrc.includes('path-input'))
    check('路径输入支持回车提交', /@keydown\.enter="commitPath"/.test(appSrc))
    check('路径输入支持 Esc 取消', /@keydown\.esc="cancelEditPath"/.test(appSrc))
    // 全展开/全折叠已从按钮改成树空白处的右键菜单
    check('有 expandAll 逻辑', appSrc.includes('const expandAll'))
    check('有 collapseAll 逻辑', appSrc.includes('const collapseAll'))
    // 全展开必须有深度限制，否则在超大目录上会卡死
    check('全展开有深度限制', appSrc.includes('MAX_EXPAND_DEPTH'))
    check('全展开有数量上限', appSrc.includes('MAX_EXPAND_NODES'))
    check('全展开分批并发（界面不冻结）', appSrc.includes('EXPAND_BATCH'))
    check('列表有大小列', appSrc.includes('col-size'))
    check('列表有时间列', appSrc.includes('col-time'))
    // 界面用了 formatSize / formatTime
    check('界面调用 sizeLabel', appSrc.includes('sizeLabel(item)'))
    check('界面调用 formatTime', appSrc.includes('formatTime(item.mtime)'))

    // 新加的 CSS 类必须在样式里定义（防止模板用了但没样式）
    const cssClasses = ['path-bar', 'path-input', 'file-list', 'col-size', 'col-time']
    for (const c of cssClasses) {
        check(`样式类 .${c} 已定义`, new RegExp(`\\.${c}[\\s,{]`).test(appSrc))
    }

    // ===== ㉑ 面包屑地址栏 =====
    console.log('㉑ 面包屑地址栏')
    // 路径要切成可点的段
    check('有 pathSegments 计算属性', appSrc.includes('const pathSegments = computed('))
    // 切分必须从完整路径逐段拼回去，不能字符串截取 —— 否则根目录和带反斜杠的名字会拼错
    check('路径段逐段累加拼接', appSrc.includes('acc = acc === \'\' ? `${p}\\\\`'))
    check('有跳转到某段的函数', appSrc.includes('const gotoSegment ='))
    // 模板里渲染每段
    check('模板渲染面包屑段', appSrc.includes('v-for="(seg, i) in pathSegments"'))
    check('段可点击跳转', /@click\.stop="gotoSegment\(seg\)"/.test(appSrc))
    check('有段之间的分隔符', appSrc.includes('class="crumb-sep"'))
    // 最后一段是当前目录，要能区分出来
    check('当前目录段有标记', appSrc.includes("i === pathSegments.length - 1"))
    // 点空白进编辑态：手输路径的入口不能丢
    check('点空白可进编辑态', appSrc.includes('@click.self="startEditPath"'))
    check('空白区可点（filler）', appSrc.includes('class="crumb-filler"'))
    // 旧的整行纯文本已去掉
    check('没有旧的 path-text 残留', !appSrc.includes('path-text'))
    // 样式
    for (const c of ['path-crumbs', 'crumb', 'crumb-sep', 'crumb-filler']) {
        check(`样式类 .${c} 已定义`, new RegExp(`\\.${c}[\\s,{:]`).test(appSrc))
    }
    // 面包屑容器必须能收缩 + 裁剪，否则长路径会撑破布局
    check('面包屑容器可收缩', /\.path-crumbs\s*\{[\s\S]{0,300}min-width:\s*0/.test(appSrc))
    check('面包屑容器裁剪溢出', /\.path-crumbs\s*\{[\s\S]{0,300}overflow:\s*hidden/.test(appSrc))

    // ===== ㉒ 自定义排序 =====
    console.log('㉒ 自定义排序')
    // 默认就是自定义排序：这个应用的核心是"我的顺序我说了算"
    check('默认自定义排序', appSrc.includes("const sortMode = ref('custom')"))
    check('有 displayItems 计算属性', appSrc.includes('const displayItems = computed('))
    check('列表按 displayBlocks 渲染', appSrc.includes('v-for="(block, bi) in displayBlocks"'))
    // 单项的右键上移/下移已去掉，调整顺序统一走排列模式拖动
    check('右键菜单没有上移下移', !appSrc.includes("key: 'move-up'"))
    // 第一次给某个文件夹排序时，把当前顺序记下来当起点，
    // 否则顺序是空的，用户一按上移会和"切换前的顺序"对不上
    check('首次排序落初始顺序', appSrc.includes('syncOrderFromDisplay()'))
    // 新项排在末尾，不能打乱已排好的顺序
    check('未记录项排到末尾', appSrc.includes('Number.MAX_SAFE_INTEGER'))
    // 名称排序下上移下移要置灰（顺序是算出来的，挪了没用）
    check('没有排列模式残留', !appSrc.includes('arrangeMode'))
    check('右键菜单没有排序切换', !appSrc.includes("label: '名称排序'"))
    // 自定义排序是这个应用的立身之本，界面上不再提供"名称排序"入口
    check('没有名称排序按钮', !appSrc.includes('class="scheme-name"'))
    check('没有名称排序入口', !appSrc.includes("setSortMode('name')"))
    check('sortMode 固定为 custom', appSrc.includes("const sortMode = ref('custom')"))
    // 存储要有防御：坏数据不能让页面崩
    check('读方案有数组校验', appSrc.includes('Array.isArray(v)'))

    // ===== ㉓ 排序方案存在文件里 =====
    console.log('㉓ 排序方案存文件')
    // 不再用 localStorage —— 它跟窗口用户目录走，清缓存/换机器就没了，而且只能存一套
    check('渲染层不再用 localStorage', !appSrc.includes('localStorage'))
    check('主进程有 orders 目录', mainSrc.includes('ORDERS_DIR'))
    // orders 跟着"程序真正所在的位置"走：
    //   portable exe -> PORTABLE_EXECUTABLE_DIR（真正的 exe 目录，不是 %TEMP%）
    //   其它打包形态 -> process.execPath 所在目录
    //   开发时       -> app.getAppPath()
    check('orders 跟着程序目录', mainSrc.includes('const PROGRAM_DIR ='))
    check('portable 用注入的环境变量', mainSrc.includes('PORTABLE_EXECUTABLE_DIR'))
    check('orders 拼在程序目录下', mainSrc.includes("join(PROGRAM_DIR, 'orders')"))
    check('主进程有列方案', mainSrc.includes("ipcMain.handle('orders-list'"))
    check('主进程有读方案', mainSrc.includes("ipcMain.handle('orders-read'"))
    check('主进程有写方案', mainSrc.includes("ipcMain.handle('orders-write'"))
    check('主进程有删方案', mainSrc.includes("ipcMain.handle('orders-delete'"))
    check('主进程有打开目录', mainSrc.includes("ipcMain.handle('orders-open-dir'"))
    // 方案名要校验，免得 / \ : 之类把路径搞坏
    check('方案名校验', mainSrc.includes('SCHEME_RE'))
    // 写文件先写临时文件再改名，断电不会留半个 json
    check('写入用临时文件再改名', mainSrc.includes("file + '.tmp'") && /writeFile\(tmp[\s\S]{0,120}rename\(tmp, file\)/.test(mainSrc))
    check('主进程导入了 readFile', /import \{[^}]*readFile[^}]*\} from 'node:fs\/promises'/.test(mainSrc))
    // preload 要暴露出去
    check('preload 暴露 ordersList', preloadSrc.includes('ordersList'))
    check('preload 暴露 ordersWrite', preloadSrc.includes('ordersWrite'))
    // 渲染层通过 API 调
    check('渲染层调 ordersWrite', appSrc.includes('window.api.ordersWrite'))
    check('渲染层调 ordersList', appSrc.includes('window.api.ordersList'))
    check('启动时先读方案', /onMounted\(async \(\) => \{[\s\S]{0,300}refreshSchemes/.test(appSrc))

    // ===== ㉔ 多套方案切换 =====
    console.log('㉔ 多套方案切换')
    check('有方案列表状态', appSrc.includes('const schemeList = ref('))
    check('有当前方案状态', appSrc.includes('const schemeName = ref('))
    check('有方案数据状态', appSrc.includes('const schemeOrders = ref('))
    check('有切换方案函数', appSrc.includes('const switchScheme ='))
    check('有新建方案函数', appSrc.includes('const newScheme ='))
    check('有删除方案函数', appSrc.includes('const deleteSchemeByName ='))
    // 至少留一套，删光了界面上就没东西可点了
    check('至少保留一套方案', appSrc.includes('至少要保留一套排序方案'))
    // 新建方案要把当前排序复制过去当起点。
    // 注意要深拷贝：schemeOrders 是 Vue 响应式代理，直接过 IPC 会克隆失败
    check('新建方案复制当前排序', /ordersWrite\(n, plain, gplain, \{ \.\.\.showFlags\.value, timeMode: timeMode\.value, sizeMode: sizeMode\.value, previewMeta: \{ \.\.\.previewMeta\.value \} \}\)/.test(appSrc))
    check('过 IPC 前先深拷贝', appSrc.includes('JSON.parse(JSON.stringify(schemeOrders.value'))
    // 一个方案都没有时自动建"默认"，免得界面空白
    check('无方案时建默认', appSrc.includes("await window.api.ordersWrite('默认', {}, {}, {})"))
    // 工具栏上是方案切换器，不是原来的排序方式切换
    check('工具栏有方案切换器', appSrc.includes('class="scheme-switch"'))
    check('方案按钮渲染方案列表', /v-for="name in schemeList"/.test(appSrc))
    check('方案按钮有选中态', appSrc.includes('active: name === schemeName'))
    check('有新建方案按钮', appSrc.includes('class="scheme-add"'))
    check('工具栏没有删除按钮', !appSrc.includes('class="scheme-del"'))
    check('目录按钮已移除', !appSrc.includes('class="scheme-dir"'))

    // ===== ㉗ 隐藏文件显示开关 =====
    console.log('㉗ 隐藏文件显示开关')
    check('有开关状态', appSrc.includes('const showFlags = ref({ hidden: false, system: false, dot: false })'))
    check('有三类开关按钮', appSrc.includes('class="show-switch"') && appSrc.includes('class="show-btn"'))
    check('开关传进 readDir', /readDir\(path, \{[\s\S]{0,200}hidden: showFlags\.value\.hidden/.test(appSrc))
    check('有切换函数', appSrc.includes('const toggleShow ='))
    // 亮蓝填充 = 正在显示
    check('开关高亮样式', /\.show-btn\.active[\s\S]{0,200}background: var\(--accent\)/.test(appSrc))
    check('开关和方案按钮同风格', /\.show-switch[\s\S]{0,300}background: var\(--bg-hover\)/.test(appSrc))
    // 主进程按三类分别过滤
    check('主进程识别 Hidden', mainSrc.includes('FileAttributes]::Hidden'))
    check('主进程识别 System', mainSrc.includes('FileAttributes]::System'))
    // 三类独立、互斥归类：点文件 > 系统文件 > 隐藏文件，各自只受自己的开关控制
    check('有互斥归类函数', mainSrc.includes('const classifyEntry ='))
    check('点文件按名字优先', /const classifyEntry[\s\S]{0,160}startsWith\('\.'\)\) return 'dot'/.test(mainSrc))
    check('系统属性优先于隐藏属性', mainSrc.includes("if (rec?.system === true) return 'system'"))
    // Hidden-only 的系统项(Windows/ProgramData/$WinREAgent 这类,所有者为 SYSTEM/TrustedInstaller/Administrators)
    // 要按所有者归到系统文件,不能算隐藏文件
    check('查 Hidden 项的所有者', mainSrc.includes('GetOwner([System.Security.Principal.SecurityIdentifier])'))
    check('隐藏文件按所有者区分', mainSrc.includes("return rec.hiddenOwnerIsMe === true ? 'hidden' : 'system'"))
    check('Hidden 输出带所有者标记', mainSrc.includes('"H|" + $mine + "|" + $leaf'))
    // 不能依赖 Get-Acl 这个 PowerShell cmdlet: 父进程 PSModulePath 指向 PS7 模块时
    // Windows PowerShell 5.1 加载不到它, 会导致所有 All Hidden 项被误判成系统项
    check('不依赖 Get-Acl cmdlet', !mainSrc.includes('(Get-Acl'))
    // ===== 右键 隐藏/取消隐藏 =====
    check('有 set-hidden 通道', mainSrc.includes("ipcMain.handle('set-hidden'"))
    check('用 SetAttributes 改隐藏属性', mainSrc.includes('[System.IO.File]::SetAttributes'))
    check('保留其它属性只改 Hidden 位', mainSrc.includes('-bor $flag') && mainSrc.includes('-bnot $flag'))
    check('拒绝访问归类为 EACCES', mainSrc.includes('EACCES: 没有权限修改隐藏属性'))
    check('提权重启携带待执行隐藏操作', mainSrc.includes('--retry-hidden=') && mainSrc.includes('hiddenPaths'))
    check('有 startup-hidden 通道', mainSrc.includes("ipcMain.handle('startup-hidden'"))
    check('preload 暴露 startupHidden', preloadSrc.includes('startupHidden'))
    check('启动后自动重试隐藏', appSrc.includes('await window.api.startupHidden()'))
    check('开关路径拷成普通数组再过 IPC', appSrc.includes('const paths = [...(entry.toggle.paths || [])]'))
    check('preload 暴露 setHidden', preloadSrc.includes('setHidden'))
    check('readDir 条目带 hidden 标志', mainSrc.includes('item.hidden = rec?.hidden === true'))
    // 隐藏/取消隐藏:菜单内嵌开关按钮(亮起 = 已隐藏,点击切换),不是普通菜单文字项
    check('右键隐藏是内嵌开关', appSrc.includes('key: \'toggle-hidden\',') && appSrc.includes("label: '隐藏'") && appSrc.includes('paths: [item.fullPath]'))
    check('隐藏开关有状态说明', appSrc.includes('当前已隐藏,点击取消隐藏') && appSrc.includes("'点击隐藏'"))
    check('多选隐藏也是内嵌开关', appSrc.includes("key: 'toggle-hidden-many'") && appSrc.includes('checked: allHidden') && appSrc.includes('paths: actionable.map(x => x.fullPath)'))
    check('ContextMenu 支持 toggle 项', menuSrc.includes('item.toggle') && menuSrc.includes("emit('toggle-select', item.key)") && menuSrc.includes('role="switch"') && menuSrc.includes('aria-checked'))
    check('ContextMenu 开关按钮样式', /\.toggle-btn[\s,{]/.test(menuSrc) && /\.toggle-row[\s,{]/.test(menuSrc) && !menuSrc.includes('toggle-track'))
    check('开关亮起蓝色填充', /\.toggle-btn\.on \{[\s\S]{0,120}background: var\(--accent\)/.test(menuSrc))
    check('开关按钮文字与其他项对齐', /\.toggle-btn \{[\s\S]{0,200}padding: 5px 9px;/.test(menuSrc))
    check('旧的长菜单文字已移除', !appSrc.includes('取消隐藏(移除隐藏属性)') && !appSrc.includes('隐藏(添加隐藏属性)'))
    check('隐藏开关走 toggle-select 不关菜单', appSrc.includes('@toggle-select="onMenuToggleSelect"') && appSrc.includes('const onMenuToggleSelect ='))
    check('权限不足时询问提权重试', appSrc.includes('const offerElevateForHidden =') && appSrc.includes('hiddenPaths: paths, hidden: hide'))
    check('IPC 错误前缀会被剥掉', appSrc.includes('const cleanIpcMessage =') && appSrc.includes('Error invoking remote method'))
    check('有 toggleHidden 函数', appSrc.includes('const toggleHidden ='))
    check('每个开关只显示自己那类',
      mainSrc.includes("if (kind === 'dot') return opt.dot === true") &&
      mainSrc.includes("if (kind === 'system') return opt.system === true") &&
      mainSrc.includes("if (kind === 'hidden') return opt.hidden === true"))
    check('不属于任何隐藏类的直接显示', mainSrc.includes("if (kind === 'normal') return true"))
    // 旧版"或逻辑"不应再出现（会导致开隐藏带出系统文件）
    check('不再用旧的或逻辑', !mainSrc.includes('if (isHidden && opt.hidden) return true'))
    check('按钮文案是隐藏文件', appSrc.includes('隐藏文件'))
    check('按钮文案是系统文件', appSrc.includes('系统文件'))
    // 开关状态跟着方案存
    check('开关存入方案', mainSrc.includes('show: show || {}'))
    check('读方案带出开关', mainSrc.includes('data.orders, groups, show'))
    check('开关读到内存', appSrc.includes('showFlags.value = {'))

    check('旧的排序切换按钮已移除', !appSrc.includes('class="sort-switch"') && !appSrc.includes('class="sort-btn"'))

    // ===== ㉕ 分组 =====
    console.log('㉕ 分组')
    check('有分组状态', appSrc.includes('const schemeGroups = ref('))
    check('分组跟着方案存', mainSrc.includes('groups: groups || {}'))
    check('读方案带出分组', mainSrc.includes('data.orders, groups'))
    check('有建组函数', appSrc.includes('const makeGroup ='))
    check('有解散组', appSrc.includes('const ungroup ='))
    check('组名和颜色内嵌在菜单里', appSrc.includes("key: 'group-edit'") && appSrc.includes('submitText'))
    check('菜单表单有校验', /validate: \(v\) =>[\s\S]{0,200}组名不能为空/.test(appSrc))
    // 组的移动统一走排列模式拖动，菜单里不再有整组上移下移
    check('组菜单没有整组上下移', !appSrc.includes("key: 'group-up'"))
    // 同组的项在顺序数组里必须连续，否则"共享一个排序位置"就无从谈起
    check('建组时把成员排到一起', /const rest = order\.filter\(x => !names\.includes\(x\)\)/.test(appSrc))
    // 建组前把不在顺序数组里的新项按显示顺序补进去，否则组里只进"在顺序里的项"
    check('建组补齐顺序缺失项', appSrc.includes('const missing = names.filter'))
    check('建组按显示顺序补位', appSrc.includes('const displayNames = displayItems.value.map(x => x.name)'))
    // 同名分组: 建组与改组名都要校验并提示
    check('同名建组被拒绝', appSrc.includes('if (currentGroups.value.some(g => g.name === n)) return null'))
    check('建组重名有提示', appSrc.includes('已经有叫「${name}」的分组了,换一个名字'))
    check('改组名重名校验', appSrc.includes('x.id !== group.id && x.name === name'))
    check('建组弹框带校验函数', /case 'make-group':[\s\S]{0,700}validate|case 'make-group':[\s\S]{0,900}已经有叫/.test(appSrc))
    // 组内成员拖拽: 组头拖整组、组内行只在组内换位
    check('有组头整组拖动启动函数', appSrc.includes('const onGroupHeadDragStart ='))
    check('成员手柄用 member 负载', appSrc.includes("dragPayload.value = { type: 'member'"))
    check('组内有落点计算', appSrc.includes('const calcMemberDropIndex ='))
    check('组内有成员换位函数', appSrc.includes('const dropMemberAt ='))
    check('组内拖拽清除与处理', appSrc.includes('memberDrop.value = null') && appSrc.includes('const memberDrop = ref(null)'))
    check('组头手柄绑定整组拖动', appSrc.includes('onGroupHeadDragStart($event, block.group)'))
    // 组头折叠 + 手柄右置对齐
    check('组头有折叠按钮', appSrc.includes('class="group-collapse"') && appSrc.includes('toggleGroupCollapsed'))
    check('折叠状态随方案保存', appSrc.includes('collapsed: !x.collapsed') && appSrc.includes('collapsed: g.collapsed === true'))
    check('折叠只藏成员行', appSrc.includes('v-show="!block.group.collapsed"'))
    check('组名双击也能折叠', appSrc.includes('@dblclick.stop="toggleGroupCollapsed(block.group)"'))
    check('组头手柄与行手柄对齐', /\.group-head \{[\s\S]{0,200}grid-template-columns: 1fr 90px 130px 16px/.test(appSrc) && appSrc.includes('.group-head > .drag-handle') && appSrc.includes('justify-self: end;'))
    check('折叠按钮箭头随状态变化', appSrc.includes("block.group.collapsed ? '▸' : '▾'"))
    check('组头手柄绑定整组拖动', appSrc.includes('onGroupHeadDragStart($event, block.group)'))
    check('建组插到最先出现的位置', /let pos = order\.length/.test(appSrc))
    // 一个名字不能同时属于两个组
    check('建组时从旧组摘掉', appSrc.includes('items: g.items.filter(x => !names.includes(x))'))
    // 颜色自动分配
    check('有分组配色表', appSrc.includes('GROUP_COLORS'))
    check('自动挑未占用的颜色', appSrc.includes('const pickGroupColor ='))
    // 渲染:组框带边框色和组名
    check('有组框渲染', appSrc.includes('class="group-box"'))
    check('组框用组颜色描边', appSrc.includes(':style="{ borderColor: block.group.color }"'))
    check('组名显示出来', appSrc.includes('class="group-name"'))
    check('有 displayBlocks 计算属性', appSrc.includes('const displayBlocks = computed('))
    // 组框是 li，必须覆盖掉 .file-list li 的 display:grid，
    // 否则组头和一个行会被当成 grid 的三个列位，行宽被压成 90px
    check('组框覆盖 grid 布局', /li\.group-box[\s\S]{0,400}display: block/.test(appSrc))
    // 右键菜单入口
    check('多选有归组菜单项', appSrc.includes("key: 'make-group'"))
    check('组头横幅可右键', appSrc.includes('@contextmenu.prevent="onGroupContextMenu'))
    // 改组名/改颜色走内嵌表单(onMenuFormSubmit)，解散走 case
    check('组菜单有各项处理', appSrc.includes("case 'group-ungroup'") && appSrc.includes("key: 'group-edit'"))
    // 组操作只从组头横幅进，项目菜单里不再混
    check('有组头右键处理', appSrc.includes('const onGroupContextMenu ='))
    check('项目菜单没有组入口', !appSrc.includes("key: 'group-menu'"))
    // 组名和颜色都用输入框改
    check('不再用弹窗改', !appSrc.includes('const askGroupName =') && !appSrc.includes('const askGroupColor ='))
    check('颜色用 16 进制', appSrc.includes('const HEX_RE ='))
    check('颜色默认填当前值', appSrc.includes("key: 'color', label: '颜色', kind: 'color', value: group.color"))
    // 颜色输入框里有色块示意
    check('颜色字段有色块', menuSrc.includes('class="field-color-chip"'))
    check('色块随输入变色', /:style="isHexColor\(formValues\[f\.key\]\) \? \{ background/.test(menuSrc))
    check('非法色值显示斜纹', menuSrc.includes('repeating-linear-gradient'))
    // 提交按钮悬停不变色
    // 必须显式写 :hover —— App.vue 的全局 button:hover:not(:disabled)
    // 优先级比 .form-submit[data-v-xxx] 高一级，不写就会被覆盖成灰。
    // 但不能只是"保持原色"，要有柔和反馈，所以用 --accent-hover 而不是 --accent
    check('提交按钮悬停有柔和反馈', /\.form-submit:hover:not\(:disabled\)[\s\S]{0,200}var\(--accent-hover\)/.test(menuSrc))
    check('提交按钮按下有反馈', /\.form-submit:active:not\(:disabled\)[\s\S]{0,200}var\(--accent-active\)/.test(menuSrc))
    // 反馈色用变量而不是硬编码，深浅主题各自调过
    check('有 accent-hover 变量', appSrc.includes('--accent-hover:'))
    check('有 accent-active 变量', appSrc.includes('--accent-active:'))
    check('深色主题也定义了', /@media[\s\S]{0,3000}--accent-hover:/.test(appSrc))
    // 已激活的开关按钮也能点（点一下关掉），所以也要柔和反馈
    check('开关按钮悬停有反馈', /\.show-btn\.active:hover[\s\S]{0,120}var\(--accent-hover\)/.test(appSrc))
    // 已激活的方案按钮点了没反应，悬停保持原样
    check('方案按钮悬停保持原样', /\.scheme-btn\.active:hover[\s\S]{0,120}var\(--accent\)/.test(appSrc))

    // ===== ㉘ 排列模式 =====
    console.log('㉘ 排列模式')
    // 排列模式改成拖拽手柄：不用切模式，按在手柄上就拖
    check('有拖拽手柄拖动启动函数', appSrc.includes('const onHandleDragStart ='))
    check('工具栏没有排列按钮', !appSrc.includes('class="arrange-toggle"'))
    check('有拖拽手柄样式', /\.drag-handle[\s,{]/.test(appSrc))
    // 只有排列模式才能拖
    check('手柄绑定拖动', appSrc.includes('@mousedown.stop.prevent="onHandleDragStart'))
    check('有拖动起点记录', appSrc.includes('const dragStart = ref(null)'))
    // 移动超过阈值才算拖，避免点一下就改顺序
    check('有拖动阈值', appSrc.includes('if (dx < 4 && dy < 4) return'))
    // 插入线
    check('有插入线元素', appSrc.includes('class="drop-line"'))
    check('插入线有样式', /\.drop-line[\s,{]/.test(appSrc))
    check('插入线不挡鼠标', /\.drop-line[\s\S]{0,300}pointer-events: none/.test(appSrc))
    // 插入线左右范围按列表实际位置算，不写死
    check('插入线范围动态计算', appSrc.includes('listRect.left'))
    // 拖动监听挂 window
    check('拖动监听挂 window', appSrc.includes("window.addEventListener('mousemove', onArrangeMove, true)"))
    check('卸载时移除', appSrc.includes("window.removeEventListener('mousemove', onArrangeMove, true)"))
    // 组整块搬移
    check('整组搬移', /if \(from\.type === 'group'\)/.test(appSrc))
    // 散项不能插进组内部
    // 组在 blocks 里是一个整块，所以 to 指向组块 = "插到组前面"，是合法位置。
    // 之前写成"to 那块是组就拒绝"是错的：组在顶层时拖散项到最上面会被误拒。
    check('散项可拖到顶层组之前', !/blocks\[to\]\.type === 'group'\) return false/.test(appSrc))
    check('散项不能拖到自身前后', appSrc.includes('if (to === myBlockIdx || to === myBlockIdx + 1) return false'))
    // 拖动中的视觉
    check('拖动的项半透明', /\.dragging[\s\S]{0,120}opacity/.test(appSrc))
    check('手柄是抓取光标', /\.drag-handle \{[\s\S]{0,300}cursor: grab/.test(appSrc))
    // 手柄在整行最右端（修改时间之后），成为 grid 的第 4 列
    check('grid 有四列含手柄列', appSrc.includes('grid-template-columns: 1fr 90px 130px 16px'))
    check('列头补了手柄列占位', appSrc.includes('class="col-handle-gap"'))
    check('手柄悬停选择器是行级', appSrc.includes('.file-list li:hover > .drag-handle'))
    // 手柄默认隐藏，悬停行才显现
    check('手柄默认隐藏', /\.drag-handle \{[\s\S]{0,300}opacity: 0/.test(appSrc))
    check('悬停行手柄显现', /:hover[\s\S]{0,60}> \.drag-handle[\s\S]{0,80}opacity: 1/.test(appSrc))

    // ===== ㉙ 组成员增删 =====
    console.log('㉙ 组成员增删')
    check('有加入分组函数', appSrc.includes('const addToGroup ='))
    check('有移出分组函数', appSrc.includes('const removeFromGroup ='))
    check('多选有加入分组入口', appSrc.includes("key: 'add-to-group'"))
    check('组成员有移出入口', appSrc.includes("key: 'remove-from-group'"))
    // 加入分组时列出现有组，key 是动态的 pick-group:<id>
    check('有选组二级菜单', appSrc.includes('const openAddToGroupMenu ='))
    check('选组 key 前缀', appSrc.includes("key: `pick-group:${g.id}`"))
    check('菜单分派识别前缀', appSrc.includes("key.startsWith('pick-group:')"))
    // 一个名字不能同时属于两个组
    check('加入时从旧组摘掉', /g\.id === targetGroup\.id \? g : \{ \.\.\.g, items: g\.items\.filter/.test(appSrc))
    // 新成员追加到组末尾
    check('新成员追加到末尾', appSrc.includes('items: [...g.items, ...toAdd]'))
    // 组空了自己消失
    check('空组自动删除', appSrc.includes('.filter(g => g.items.length > 0)'))

    // ===== ㉚ 右侧预览栏 =====
    console.log('㉚ 右侧预览栏')
    check('有预览目标计算', appSrc.includes('const previewTarget = computed('))
    // 只在"恰好一个文件夹"时显示
    check('多选时不预览', appSrc.includes('selectedPaths.value.size !== 1'))
    check('二进制文件不预览', appSrc.includes('if (one.isDirectory || isImageFile(one) || isTextFile(one)) return one') && appSrc.includes('return null'))
    check('选中变化触发重读', appSrc.includes('watch(') && appSrc.includes('previewTarget.value?.fullPath'))
    // 预览用和主列表一样的过滤开关
    check('预览尊重过滤开关', /readDir\(p, \{[\s\S]{0,200}hidden: showFlags\.value\.hidden/.test(appSrc))
    // 异步回来要确认选中项没变
    check('异步结果校验目标', appSrc.includes('previewTarget.value?.fullPath === p'))
    check('有预览栏元素', appSrc.includes('class="preview"'))
    check('预览栏有样式', /\.preview[\s,{]/.test(appSrc))
    // 预览栏出现时布局改成横排
    // 横向容器单独一层 —— 不能改 .list 的方向，它里面还有 path-bar 和 toolbar
    check('有横向容器', appSrc.includes('class="list-row"'))
    check('横向容器横排', /\.list-row[\s\S]{0,150}flex-direction: row/.test(appSrc))
    check('.list 保持纵向', /\.list \{[\s\S]{0,200}flex-direction: column/.test(appSrc))
    // 列表上限改为 3/4 屏：名称列(含备注)更宽，预览栏留 1/4
    check('列表宽度上限3/4屏', /\.list-body \{[\s\S]{0,200}max-width: 75vw/.test(appSrc))
    // ===== 预览栏显示分组 =====
    check('有通用建块函数', appSrc.includes('const buildBlocks = (list, groups)'))
    check('有通用聚拢函数', appSrc.includes('const pullGroupsFor = (sorted, groups)'))
    check('主列表用通用函数', appSrc.includes('buildBlocks(displayItems.value, currentGroups.value)'))
    check('预览读目标文件夹分组', appSrc.includes('schemeGroups.value[p]'))
    check('预览按方案顺序排', appSrc.includes('const previewSortedItems = computed('))
    check('预览块结构', appSrc.includes('const previewBlocks = computed('))
    check('预览渲染分组框', appSrc.includes('class="preview-group"'))
    check('预览分组名', appSrc.includes('class="preview-group-name"'))
    check('预览分组有样式', /\.preview-group[\s,{]/.test(appSrc))

    // 校验不通过不关框
    check('Modal 支持校验', readFileSync('src/renderer/src/Modal.vue', 'utf8').includes('validate'))
    check('校验提示显示在框内', readFileSync('src/renderer/src/Modal.vue', 'utf8').includes('class="hint"'))
    // ContextMenu 支持内嵌表单
    const menuSrc2 = readFileSync('src/renderer/src/ContextMenu.vue', 'utf8')
    check('菜单支持内嵌表单', menuSrc2.includes('item.form'))
    check('表单有输入框', menuSrc2.includes('class="field-input"'))
    check('表单有提交按钮', menuSrc2.includes('class="form-submit"'))
    check('表单校验不通过不关菜单', menuSrc2.includes('formHint.value = msg') && menuSrc2.includes('return'))
    check('表单提交走单独事件', menuSrc2.includes("emit('form-submit'"))
    check('父组件监听 form-submit', appSrc.includes('@form-submit="onMenuFormSubmit"'))
    // 方案改名:右键方案按钮出菜单,里面内嵌输入框
    check('方案按钮可右键', appSrc.includes('@contextmenu.prevent="onSchemeContextMenu'))
    check('有方案改名表单', appSrc.includes("key: 'scheme-edit'"))
    check('方案名有校验', appSrc.includes('const SCHEME_NAME_RE ='))
    check('改名先写后删', /ordersWrite\(newName[\s\S]{0,200}ordersDelete\(oldName\)/.test(appSrc))
    check('方案菜单可删除', appSrc.includes("case 'scheme-delete'"))


    // 整组上下移在边界处置灰
    check('整组移动函数已清理', !appSrc.includes('const moveGroup ='))

    // 组成员的上移下移不能越出组边界 —— 越出去就悄悄脱组了
    check('组成员不能移出组', /const g = groupOf\(item\)\s*\n\s*if \(g\) \{/.test(appSrc))
    check('单项挪动函数已清理', !appSrc.includes('const canMove = (item, dir)'))
    // 同组的项在显示时必须连续，否则会裂成两个同名框
    check('显示时把组聚拢', appSrc.includes('const pullGroupsTogether ='))
    check('displayItems 调用聚拢', appSrc.includes('return pullGroupsTogether(sorted)'))
    // 二级菜单要在下一个 tick 打开，否则和"关闭"在同一帧被合并掉、点了没反应
    check('不再有二级菜单', !appSrc.includes('openGroupSubMenu'))


    // ===== ㉖ 此电脑为树根 =====
    console.log('㉖ 此电脑为树根')
    check('有此电脑标记', appSrc.includes("const COMPUTER = '::computer'"))
    check('树不渲染此电脑节点', !appSrc.includes('const computerNode ='))
    check('树顶层平铺盘符', /v-for="drive in drives"[\s\S]{0,200}<TreeNode/.test(appSrc))
    check('不再需要 computerChildrenOf', !appSrc.includes('computerChildrenOf'))
    check('此电脑不进文件系统', appSrc.includes('if (isComputer(path)) {'))
    check('点此电脑列出盘符', /isComputer\(currentPath\.value\)[\s\S]{0,300}drives\.value\.map/.test(appSrc))
    // 启动默认停在"此电脑",不再固定进 DSH 目录;命令行带路径时仍打开该路径
    check('默认目录为此电脑', appSrc.includes('const currentPath = ref(COMPUTER)'))
    check('无启动路径时加载此电脑', appSrc.includes('loadDir(startup || COMPUTER)'))
    check('D:\\\\DSH 不再作默认', !appSrc.includes("currentPath = ref('D:\\\\DSH')"))
    check('地址栏显示此电脑', appSrc.includes("return [{ label: '此电脑', path: COMPUTER }]"))
    check('盘符根上一级是此电脑', /if \(isRoot\(\)\) \{[\s\S]{0,80}loadDir\(COMPUTER\)/.test(appSrc))
    check('启动不再展开虚拟根', !appSrc.includes('await toggleNode(COMPUTER)'))
    check('TreeNode 有此电脑图标', readFileSync('src/renderer/src/TreeNode.vue', 'utf8').includes('class="computer-icon"'))
    check('列表里盘符用硬盘图标', appSrc.includes('class="icon-drive"'))

    // ===== ⑳ 工具栏精简 =====
    console.log('⑳ 工具栏精简')
    // 上一级按钮已去掉（树里点父节点就能上去）
    check('工具栏没有上一级按钮', !appSrc.includes('>上一级</button>'))
    check('工具栏没有刷新按钮', !appSrc.includes('>刷新</button>'))
    // 刷新菜单项也去掉了：各种操作后目录本来就会自动重读，手动刷新是多余的
    check('右键菜单没有刷新项', !appSrc.includes("key: 'refresh'"))
    // 但"操作后自动重读目录"这套机制必须保留 —— 去掉的只是手动刷新入口
    check('操作后仍自动刷新目录', appSrc.includes('refreshAfterChange'))
    // 列宽拖拽功能已整体回退，恢复成固定的三列布局。
    // 拖拽在真实鼠标下始终不可用（多轮排查未定位到根因），先撤掉保证可用性。
    check('列宽是固定值', appSrc.includes('grid-template-columns: 1fr 90px 130px'))
    check('没有拖拽手柄残留', !appSrc.includes('col-resizer'))
    check('没有拖拽状态残留', !appSrc.includes('columnWidths'))
    check('没有调试残留', !appSrc.includes('dragDebug'))

    // ===== ⑭ 隐藏文件过滤 =====
    console.log('⑭ 隐藏文件过滤')
    // Node 的 stat.mode 在 Windows 上不带 Hidden/System 信息（实测恒为 100666），
    // 所以必须走 PowerShell 批量查。这条检查防止以后有人"优化"成用 mode 判断
    check('用 PowerShell 批量查隐藏属性', mainSrc.includes('execFileAsync') && mainSrc.includes('GetAttributes'))
    check('查 Hidden 属性', mainSrc.includes('FileAttributes]::Hidden'))
    check('查 System 属性', mainSrc.includes('FileAttributes]::System'))
    check('强制 UTF8 输出（中文名不乱码）', mainSrc.includes('[Console]::OutputEncoding'))
    check('PowerShell 不弹黑框', mainSrc.includes('windowsHide: true'))
    check('PowerShell 有超时保护', /execFileAsync[\s\S]{0,600}timeout:/.test(mainSrc))
    check('PowerShell 失败时降级不报错', /catch[\s\S]{0,400}return new Map\(\)/.test(mainSrc))
    check('过滤点开头的名字', mainSrc.includes("startsWith('.')"))
    check('read-dir 里按类别过滤', mainSrc.includes('hiddenNames.get(item.name)'))
    // 不能用 mode 判断（会失效）
    check('没有误用 mode 判断隐藏', !/mode\s*&\s*0o[24]/.test(mainSrc))

    // ===== ⑮ 窗口外观（不显示默认菜单栏） =====
    console.log('⑮ 窗口外观')
    // Electron 默认会挂 File/Edit/View/Window 菜单，那是调试用的，不该出现在成品里
    check('窗口调用了 setMenu(null)', mainSrc.includes('win.setMenu(null)'))
    check('应用级菜单也置空', mainSrc.includes('Menu.setApplicationMenu(null)'))
    check('从 electron 导入了 Menu', /import\s*\{[^}]*\bMenu\b[^}]*\}\s*from\s*'electron'/.test(mainSrc))
    check('设置了 autoHideMenuBar', mainSrc.includes('autoHideMenuBar: true'))

    // ===== ⑯ 布局精简（盘符条已去掉） =====
    console.log('⑯ 布局精简')
    // 盘符按钮条和树的最顶层重复，已去掉。
    // 这条检查防止以后又加回来占高度。
    check('模板里没有盘符按钮条', !/class="drives"/.test(appSrc))
    check('样式里没有 .drives', !/\.drives[\s,{]/.test(appSrc))
    // 但 drives 数据本身必须还在：树的最顶层和"全展开只展开当前盘"都要用
    check('drives 数据仍在（树要用）', appSrc.includes('drives.value = await window.api.listDrives()'))
    check('树顶层平铺盘符', /v-for="drive in drives"[\s\S]{0,200}<TreeNode/.test(appSrc))
    check('全展开仍用 drives 判断当前盘', appSrc.includes('drives.value.find'))

    // ===== ⑰ 树的收起/展开改成右键菜单 =====
    console.log('⑰ 树的收起/展开')
    // 原来的按钮条已去掉
    check('模板里没有树的工具条按钮', !/class="tree-tools"/.test(appSrc))
    check('样式里没有 .tree-tools', !/\.tree-tools[\s,{]/.test(appSrc))
    // 改成右键
    check('有树空白处右键处理', appSrc.includes('onTreeBlankContextMenu'))
    // 右键绑在 ul 和空白填充区上（树容器本身加了侧边栏切换，不再绑右键）
    check('树列表绑定了右键', /<ul[\s\S]{0,80}@contextmenu\.self="onTreeBlankContextMenu"/.test(appSrc))
    check('树空白填充区绑定了右键', /class="tree-blank"[\s\S]{0,60}@contextmenu/.test(appSrc))
    check('树空白填充区存在', appSrc.includes('tree-blank'))
    check('样式类 .tree-blank 已定义', /\.tree-blank[\s,{]/.test(appSrc))
    // 两个菜单项都要有处理分支
    check('菜单有 tree-collapse 项', appSrc.includes("key: 'tree-collapse'"))
    check('菜单有 tree-expand 项', appSrc.includes("key: 'tree-expand'"))
    check('tree-collapse 有处理分支', appSrc.includes("case 'tree-collapse'"))
    check('tree-expand 有处理分支', appSrc.includes("case 'tree-expand'"))
    // 展开时按钮禁用，避免重复触发
    check('展开中禁用展开项', /tree-expand'[\s\S]{0,80}disabled: treeBusy/.test(appSrc))
    // 有展开项时把"收起"排前面，没有时把"展开"排前面
    check('菜单项顺序随状态调整', appSrc.includes('const hasExpanded'))

    // ===== ⑱ 侧边栏整栏收起 =====
    console.log('⑱ 侧边栏收起')
    // 这和"树的节点折叠"是两回事：那个是折叠节点，这个是整栏隐藏
    check('有 sidebarCollapsed 状态', appSrc.includes('const sidebarCollapsed'))
    check('有 toggleSidebar 切换函数', appSrc.includes('const toggleSidebar'))
    check('侧边栏绑定了 collapsed 类', /class="tree"[\s\S]{0,60}:class="\{ collapsed: sidebarCollapsed \}"/.test(appSrc))
    check('展开态有收起按钮', appSrc.includes('class="tree-toggle"'))
    check('收起态有展开按钮', appSrc.includes('class="tree-expand-btn"'))
    check('样式类 .tree.collapsed 已定义', /\.tree\.collapsed[\s,{]/.test(appSrc))
    check('样式类 .tree-head 已定义', /\.tree-head[\s,{]/.test(appSrc))
    // 收起时树的内容不能还渲染着（否则只是看不见但还在跑）
    check('收起时不渲染树内容', /v-if="!sidebarCollapsed"[\s\S]{0,400}TreeNode/.test(appSrc))

    // ===== ㉓ 框选与多选 =====
    console.log('㉓ 框选与多选')
    // 选中用 Set 存，框选时每帧判断选中状态不能是 O(n)
    check('选中用 Set 存储', appSrc.includes('selectedPaths = ref(new Set())'))
    check('选中判断用 has', appSrc.includes('selectedPaths.has(item.fullPath)'))
    // 单击多选
    check('支持 Ctrl 加选', appSrc.includes('e.ctrlKey || e.metaKey'))
    check('支持 Shift 连选', appSrc.includes('e.shiftKey'))
    check('记住上次点击项', appSrc.includes('lastClickedPath'))
    // 框选
    check('列表容器有 mousedown', /class="list-body"[\s\S]{0,80}@mousedown="onListMouseDown"/.test(appSrc))
    check('有框选矩形状态', appSrc.includes('const marquee = ref(null)'))
    check('拖动监听挂在 window 上', /window\.addEventListener\('mousemove', onWindowMouseMove/.test(appSrc))
    check('抬起监听挂在 window 上', /window\.addEventListener\('mouseup', onWindowMouseUp/.test(appSrc))
    check('卸载时移除监听', appSrc.includes("window.removeEventListener('mousemove', onWindowMouseMove"))
    // 只有空白处能起框，在文件上拖是拖文件
    check('只在空白处起框', appSrc.includes("t.classList?.contains('blank-filler')"))
    check('li 带 data-path', appSrc.includes(':data-path="item.fullPath"'))
    // 框选矩形
    check('有框选矩形元素', appSrc.includes('class="marquee"'))
    check('矩形样式已定义', /\.marquee[\s,{]/.test(appSrc))
    // pointer-events: none 不加会导致鼠标进框就收不到事件、框卡住
    check('矩形不挡鼠标', /\.marquee\s*\{[\s\S]{0,200}pointer-events:\s*none/.test(appSrc))
    // 批量菜单
    check('有批量复制', appSrc.includes("case 'copy-many'"))
    check('有批量剪切', appSrc.includes("case 'cut-many'"))
    check('有批量删除', appSrc.includes("case 'trash-many'"))
    check('多选时出批量菜单', appSrc.includes('if (picked.length > 1)'))
    // 右键已在选区内的项要保留整个选区，不能缩成一个
    check('右键保留已有选区', appSrc.includes('if (!selectedPaths.value.has(item.fullPath))'))

    // ===== ㉛ 文件夹备注 =====
    console.log('㉛ 文件夹备注')
    check('notes 状态存在', appSrc.includes('const notes = ref({})'))
    check('有备注读取函数', appSrc.includes('const loadNotes = async'))
    check('有备注保存函数', appSrc.includes('const saveNotes = async'))
    check('有备注取值函数', appSrc.includes('const noteOf ='))
    check('有编辑备注函数', appSrc.includes('const editNote ='))
    check('右键文件夹有备注入口', appSrc.includes("key: 'note-edit'") && appSrc.includes("'添加备注'") && appSrc.includes("'修改备注'"))
    // Markdown 预览渲染
    check('md 预览走渲染', appSrc.includes('MARKDOWN_FILE_RE') && appSrc.includes('v-html="previewMarkdownHtml"'))
    check('md 渲染器已引入', appSrc.includes("import { renderMarkdown } from './markdown'"))
    check('非 md 仍用 pre', appSrc.includes('<pre v-else class="preview-text">{{ previewText }}</pre>'))
    check('md 渲染区有排版样式', appSrc.includes('.preview-md :deep(.md-code)') && appSrc.includes('.preview-md :deep(.md-table)'))
    // 拖文件出窗口
    check('preload 用 webUtils.startDrag', preloadSrc.includes('webUtils.startDrag') && preloadSrc.includes("ipcRenderer.sendSync('get-drag-icon-sync')"))
    check('主进程提供拖拽图标通道', mainSrc.includes("ipcMain.on('get-drag-icon-sync'") && mainSrc.includes('writeDragIcon'))
    check('行体恢复 HTML5 拖拽', appSrc.includes('draggable="true"') && appSrc.includes('@dragstart="onRowDragStart($event, item)"') && appSrc.includes('@dragstart="onRowDragStart($event, block.item)"'))
    check('窗口内拖放走浏览器事件', appSrc.includes('@dragover="onRowDragOver($event, item)"') && appSrc.includes('@drop="onRowDrop($event, block.item)"'))
    check('落点高亮仍由 dropTargetPath 驱动', appSrc.includes("'drop-target': dropTargetPath === item.fullPath") && appSrc.includes("'drop-target': dropTargetPath === block.item.fullPath"))
    check('拖出带整个选中集', appSrc.includes('collectDragPaths'))
    check('窗口级拖入防护', appSrc.includes("window.addEventListener('dragover', onWindowDragOver)") && appSrc.includes("window.addEventListener('drop', onWindowDrop)"))
    check('排序手柄仍是 mousedown 模拟', appSrc.includes('@mousedown.stop.prevent="onHandleDragStart($event, item)"'))
    // 边缘触发式 OS 拖拽(修复拖到文件夹行失效 + QQ 收到文本路径)
    check('dragstart 同步启动 OS 会话', /dragPaths\.value = paths[\s\S]{0,300}beginFileDrag\(paths\)/.test(appSrc))
    check('外部拖入离开清落点', appSrc.includes('onWindowDragLeave') && appSrc.includes('relatedTarget'))
    check('外部拖入转移文件', appSrc.includes('fileToPath') && appSrc.includes('await dropIntoFolder(paths, target)'))
    // 拖到文件夹 / 外部拖入
    check('行有落点事件', appSrc.includes('@dragover="onRowDragOver($event, item)"') && appSrc.includes('@drop="onRowDrop($event, block.item)"'))
    check('落点高亮样式', appSrc.includes('drop-target') && appSrc.includes('outline: 2px dashed'))
    check('同盘移动跨盘复制', appSrc.includes("driveOf(real[0]) !== driveOf(targetDir)") && appSrc.includes("mode = 'copy'"))
    check('外部拖入进文件夹', appSrc.includes('externalDragging') && appSrc.includes('await loadDir(target)'))
    check('出界清落点', appSrc.includes('onWindowDragLeave') && appSrc.includes('relatedTarget'))
    check('外部拖入高亮与转移', appSrc.includes('externalDragging.value = true') && appSrc.includes('await dropIntoFolder(paths, target)'))
    check('右键文件夹有备注入口', appSrc.includes("key: 'note-edit'") && appSrc.includes("'添加备注'") && appSrc.includes("'修改备注'"))
    // 原生资源管理器入口
// 原生资源管理器入口
    check('有原生资源管理器通道', mainSrc.includes("ipcMain.handle('open-in-explorer'") && mainSrc.includes("ipcMain.handle('reveal-in-explorer'"))
    check('reveal 用 showItemInFolder', mainSrc.includes('shell.showItemInFolder'))
    check('open 用 shell.openPath', mainSrc.includes('await shell.openPath'))
    check('preload 暴露两个入口', preloadSrc.includes('openInExplorer') && preloadSrc.includes('revealInExplorer'))
    check('文件夹菜单有打开入口', appSrc.includes("key: 'open-explorer', label: item.isDirectory ? '在原生资源管理器中打开' : '在原生资源管理器中显示'"))
    check('空白菜单有打开入口', appSrc.includes("key: 'open-here-explorer'"))
    check('入口走 runOp 报错', appSrc.includes("runOp('在原生资源管理器中打开'"))

    // 菜单文案规范:不用"(到回收站)"式括号说明,不用"…"省略号;
    // 说明信息放菜单项右侧的灰色小字(note)
    check('删除菜单项不带括号说明', !appSrc.includes('删除(到回收站)') && !appSrc.includes('(到回收站)'))
    check('删除项说明用右侧小字', appSrc.includes("key: 'trash', label: '删除', note: '到回收站'") && appSrc.includes("key: 'trash-many', label: \`删除这 \${n} 项\`"))
    check('菜单项不用省略号', !appSrc.includes('归为一组…') && !appSrc.includes('加入分组…') && !appSrc.includes('添加备注…') && !appSrc.includes('修改备注…'))
    check('删除方案禁用提示用 note', appSrc.includes("note: schemeList.value.length <= 1 ? '至少保留一套' : ''"))
    check('ContextMenu 支持右侧说明', menuSrc.includes('item.note') && menuSrc.includes('class="item-side"'))
    check('ContextMenu 支持盾牌图标', menuSrc.includes('item.shield') && menuSrc.includes('class="shield"') && menuSrc.includes('item.toggle.shield'))
    check('盾牌是 UAC 风格', menuSrc.includes('fill="#f0b429"'))
    check('有 needs-admin 通道', mainSrc.includes("ipcMain.handle('needs-admin'"))
    check('权限判定用 .NET ACL', mainSrc.includes('GetAccessRules') && mainSrc.includes('FileSystemRights') && !mainSrc.includes('(Get-Acl'))
    check('预检结果有缓存', mainSrc.includes('needsAdminCache'))
    // "大小"列项数/占用大小切换
    check('有大小模式状态', appSrc.includes("const sizeMode = ref('count')"))
    check('大小模式随方案保存', appSrc.includes('sizeMode: sizeMode.value'))
    check('方案读取大小模式', appSrc.includes("sizeMode.value = sh.sizeMode === 'bytes' ? 'bytes' : 'count'"))
    check('大小列头是切换按钮', appSrc.includes('class="col-size size-toggle"') && appSrc.includes('onSizeModeContextMenu'))
    check('大小菜单两个开关互斥', appSrc.includes("label: '项数'") && appSrc.includes("label: '占用大小'"))
    check('大小开关走 toggle-select', appSrc.includes("key.startsWith('size-')") && appSrc.includes('setSizeMode(mode)'))
    check('文件夹大小按模式显示', appSrc.includes("sizeMode.value !== 'bytes'") && appSrc.includes('dirSizes.value[item.fullPath]'))
    check('统计中显示省略号', appSrc.includes("return '…' // 统计中"))
    check('有 dir-sizes 通道', mainSrc.includes("ipcMain.handle('dir-sizes'"))
    check('递归统计有超时保险', mainSrc.includes('DIR_SIZE_TIMEOUT_MS') && mainSrc.includes('DIR_SIZE_MAX_ENTRIES'))
    check('递归跳过符号链接', mainSrc.includes('isSymbolicLink'))
    check('大小统计有缓存', mainSrc.includes('dirSizeCache'))
    check('大小表落盘 sizes.json', mainSrc.includes("join(PROGRAM_DIR, 'sizes.json')"))
    check('指纹含 childCount', mainSrc.includes('meta.childCount === hit.childCount'))
    check('统计完成防抖写盘', mainSrc.includes('const saveSizesTable =') && mainSrc.includes('sizesSaveTimer'))
    check('有 sizes-prewarm 通道', mainSrc.includes("ipcMain.handle('sizes-prewarm'"))
    check('预热并发压到 2', mainSrc.includes('Math.min(2, queue.length)'))
    check('浏览目录后预热子目录', appSrc.includes('window.api.sizesPrewarm?.(subdirs)'))
    check('有 read-text 通道', mainSrc.includes("ipcMain.handle('read-text'"))
    check('文本读取有大小上限', mainSrc.includes('512KB'))
    check('二进制文件被拒绝', mainSrc.includes('EBADMSG'))
    check('预检跳过 InheritOnly 规则', mainSrc.includes('PropagationFlags]::InheritOnly'))
    check('二进制文件被拒绝', mainSrc.includes('EBADMSG'))
    check('大小统计有缓存', mainSrc.includes('dirSizeCache'))
    check('preload 暴露 dirSizes', preloadSrc.includes('dirSizes'))
    check('preload 暴露 sizesPrewarm', preloadSrc.includes('sizesPrewarm'))
    check('preload 暴露 readText', preloadSrc.includes('readText'))
    check('preload 暴露 dirSizes', preloadSrc.includes('dirSizes'))
    check('列表变化触发统计', /watch\(\[sizeMode, displayItems, previewItems, previewMeta\]/.test(appSrc) && appSrc.includes('requestDirSizes'))
    check('相对时间右对齐', appSrc.includes("'time-right': timeMode === 'relative'") && appSrc.includes('.time-right {'))
    // 预览栏增强:文件预览 + 元信息配置 + 后台预热
    check('预览目标含可预览文件', appSrc.includes('isImageFile(one) || isTextFile(one)'))
    check('图片白名单正则', appSrc.includes('IMAGE_FILE_RE') && appSrc.includes('webp'))
    check('文本白名单正则', appSrc.includes('TEXT_FILE_RE') && appSrc.includes('.gitignore'))
    check('图片预览用 file URL', appSrc.includes('previewImageUrl') && appSrc.includes('file:///'))
    check('文本预览读内容', appSrc.includes('window.api.readText(') && appSrc.includes('class="preview-text"'))
    check('文件预览有错误提示', appSrc.includes('previewFileError'))
    check('截断提示与大小脚注', appSrc.includes('preview-text-foot') && appSrc.includes('内容过长已截断'))
    check('预览元信息配置状态', appSrc.includes('const previewMeta = ref({ note: true, size: false, time: false })'))
    check('预览栏可右键唤菜单', appSrc.includes('const onPreviewContextMenu =') && appSrc.includes("@contextmenu.prevent=\"onPreviewContextMenu\""))
    check('元信息三个独立开关', appSrc.includes("'pv-note'") && appSrc.includes("'pv-size'") && appSrc.includes("'pv-time'"))
    check('元信息开关走 toggle-select', appSrc.includes("key.startsWith('pv-')"))
    check('预览条目渲染备注/大小/时间', appSrc.includes('previewItemNote') && appSrc.includes('previewItemSize') && appSrc.includes('previewItemTime'))
    check('预览条目备注超长省略', appSrc.includes('.preview-item-note {') && appSrc.includes('text-overflow: ellipsis'))
    check('预览大小纳入统计', appSrc.includes("previewMeta.value.size && previewTarget.value?.isDirectory"))
    check('相对时间右对齐', appSrc.includes("'time-right': timeMode === 'relative'") && appSrc.includes('.time-right {'))
    check('预检结果有缓存', mainSrc.includes('needsAdminCache'))
    check('preload 暴露 needsAdmin', preloadSrc.includes('needsAdmin'))
    check('菜单打开后异步补盾牌', appSrc.includes('const markAdminShield =') && appSrc.includes('markAdminShield(') && appSrc.includes('window.api.needsAdmin'))
    check('已是管理员不再预检', /const markAdminShield = async[\s\S]{0,200}isAdmin\.value\) return/)
    check('文件和文件夹都能加备注', appSrc.includes('if (!isDrivePath(item.fullPath) && !isComputer(item.fullPath))'))
    check('备注有处理分支', appSrc.includes("case 'note-edit': return editNote(item)"))
    check('初始化读取备注', appSrc.includes('await loadNotes()'))
    check('列表渲染备注', appSrc.includes('class="item-note"'))
    check('预览栏显示备注', appSrc.includes('class="preview-note"'))
    check('备注超长省略样式', /\.item-note \{[\s\S]{0,300}text-overflow: ellipsis/.test(appSrc))
    check('备注悬停显示全文', /class="item-note"[\s\S]{0,80}:title="noteOf\(/.test(appSrc))
    check('备注长度有上限', appSrc.includes('备注最多 500 个字') && mainSrc.includes('NOTE_MAX_LEN = 500'))
    check('改名迁移备注 key', appSrc.includes('nextNotes[newPath] = oldNote'))
    // 主进程备注存储
    check('有 notes-read 通道', mainSrc.includes("ipcMain.handle('notes-read'"))
    check('有 notes-write 通道', mainSrc.includes("ipcMain.handle('notes-write'"))
    check('备注存 notes.json', mainSrc.includes("join(PROGRAM_DIR, 'notes.json')"))
    check('备注写临时文件再改名', mainSrc.includes("const tmp = NOTES_FILE + '.tmp'") && mainSrc.includes('rename(tmp, NOTES_FILE)'))
    check('preload 暴露备注 API', preloadSrc.includes('notesRead') && preloadSrc.includes('notesWrite'))

    // ===== ㉜ 修改时间绝对/相对切换 =====
    console.log('㉜ 修改时间绝对/相对')
    check('有时间模式状态', appSrc.includes("const timeMode = ref('absolute')"))
    check('有绝对时间格式化', appSrc.includes('const formatTimeAbsolute ='))
    check('有相对时间格式化', appSrc.includes('const formatTimeRelative ='))
    check('相对时间有刚刚', appSrc.includes("return '刚刚'"))
    check('相对时间有分钟/小时/天/月/年', appSrc.includes('分钟前') && appSrc.includes('小时前') && appSrc.includes('天前') && appSrc.includes('个月前') && appSrc.includes('年前'))
    check('相对时间定时刷新', appSrc.includes('clockTimer = setInterval') && appSrc.includes('clearInterval(clockTimer)'))
    check('修改时间可切换函数', appSrc.includes('const setTimeMode ='))
    check('列头时间菜单', appSrc.includes('const onTimeModeContextMenu ='))
    check('列头时间按钮绑定', appSrc.includes('class="col-time time-toggle"') && appSrc.includes('@contextmenu.stop.prevent="onTimeModeContextMenu($event)"'))
    check('列头时间按钮也可左键', appSrc.includes('@click.stop="onTimeModeContextMenu($event)"'))
    check('时间菜单两个开关互斥对称', appSrc.includes("label: '绝对时间'") && appSrc.includes("label: '相对时间'") && appSrc.includes("checked: timeMode.value === 'absolute'"))
    check('列头文字保持"修改时间"', appSrc.includes('>修改时间</button>') && !appSrc.includes('修改时间（相对）'))
    check('时间开关点选不关菜单', appSrc.includes('it.toggle.checked = it.key === key') && appSrc.includes('setTimeMode(mode)'))
    check('相对模式悬停显示绝对时间', appSrc.includes("timeMode === 'relative' ? formatTimeAbsolute(item.mtime) : ''"))
    check('时间模式随方案保存', appSrc.includes('timeMode: timeMode.value'))
    check('方案读取时间模式', appSrc.includes("timeMode.value = sh.timeMode === 'relative' ? 'relative' : 'absolute'"))
    check('时间按钮有样式', /\.file-list \.time-toggle \{/.test(appSrc))

    // ===== ⑲ 窗口标题 =====
    console.log('⑲ 窗口标题')
    const htmlSrc = readFileSync('src/renderer/index.html', 'utf8')
    check('标题已改为资源管理器', /<title>资源管理器<\/title>/.test(htmlSrc))
    check('没有残留的默认标题', !htmlSrc.includes('index.html中的title'))

    // ===== 汇总 =====
    console.log('')
    if (failed === 0) {
        console.log('=== 全部通过 ===')
        process.exit(0)
    } else {
        console.log(`=== ${failed} 项失败 ===`)
        process.exit(1)
    }
})()
