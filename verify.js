// 纯 Node 验证脚本 —— 不开任何窗口，不抢焦点。
// 用法：node verify.js
//
// 为什么要有这个脚本：
//   反复启动 Electron 窗口会抢焦点、打断用户。这个项目的大部分逻辑
//   （盘符枚举、路径拆链、错误码提取、字段归一化）都是纯数据变换，
//   完全可以脱离 Electron 在 Node 里验证。
//
// 改完代码先跑这个，通过了再考虑要不要开窗口看效果。

const { dirname } = require('node:path')
const { accessSync, constants } = require('node:fs')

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
const { readFileSync, existsSync } = require('node:fs')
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
}

// ===== 汇总 =====
console.log('')
if (failed === 0) {
    console.log('=== 全部通过 ===')
    process.exit(0)
} else {
    console.log(`=== ${failed} 项失败 ===`)
    process.exit(1)
}
