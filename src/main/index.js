// app 管理生命周期 => app.whenReady
// BrowserWindow 窗口 => const win = new BrowserWindow 
// ipcMain 主进程接收信息 => ipcMain.handle()
// shell 操作系统的命令行外壳
// Menu 应用菜单。不主动设置的话 Electron 会挂上一套默认菜单
// (File/Edit/View/Window),那是给调试用的,不该出现在成品界面里
import {app,BrowserWindow,ipcMain,shell,Menu,clipboard} from 'electron'
// node: 前缀表示这是node内置模块,不用去node_modules里找
// join用于路径拼接
// dirname具体到路径而不是文件名(即取上一级)
// extname 全称extraname,输个名字即可截取拓展名
// basename 只取文件名部分(含扩展名),用于重命名和生成重名副本
import {join, dirname, extname, basename, resolve} from 'node:path' 
import { fileURLToPath } from 'node:url'
import { readdir } from 'node:fs/promises' // 异步读目录,调用后返回的是promise,能被await
import { accessSync, constants, existsSync, statSync, writeFileSync } from 'node:fs'
import { deflateSync } from 'node:zlib' // 同步版本,用于盘符检查(一次判断是否存在,不需要异步)
// 文件操作要用到的异步 API:
// mkdir 建目录, writeFile 写文件, rename 改名/移动, cp 复制(可递归), rm 删除
// stat 查文件信息(判断存在、大小、类型)
import { mkdir, writeFile, readFile, rename, cp, rm, stat } from 'node:fs/promises'

// 调 PowerShell 批量读 Windows 文件属性(隐藏/系统属性 Node 自己拿不到)
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
const execFileAsync = promisify(execFile)

const iconCache = new Map()

// 获取图标,优先读缓存
const getIcon = (filePath, isDirectory) => {
    // 文件夹图标不用系统读取,直接用兜底的emoij
    if (isDirectory) return Promise.resolve('')
    // 生成缓存键,双下划线表示这是特别的, 有拓展名用拓展名,否则用file兜底
    const key = extname(filePath).toLowerCase()  || '__file__'
    if (iconCache.has(key)) return iconCache.get(key) // 缓存命中
    const promise = app.getFileIcon(filePath,{size:'small'}) // 先是成功的Promise<NativeImage>或失败的Promise<NativeImage>
        .then(img => img.toDataURL()) // DataURL是Base64字符串,返回一个Promise.resolve(Base64串)
        .catch(() => '') // 失败时返回空字符串,Promise.resolve('')
    iconCache.set(key,promise) 
    return promise
}


// 注册服务(让函数绑定一个给别的进程调用的名字, 服务名,函数)
// 读取文件夹(包含图标的获取)
// 出错时不吞错:让 rejected Promise 原样传到渲染进程,由界面决定怎么显示。
// 界面需要的是"读失败了"和"为什么",主进程不替它做决定。
// 注:getMeta / getHiddenNames 定义在下面,这里是运行时才调用的,不影响
// show: 三类隐藏文件各自要不要显示,由界面上那排开关传进来
//   { hidden: 显示带 Hidden 属性的, system: 显示带 System 属性的, dot: 显示点开头的 }
// 不传就全隐藏,和以前的行为一致
ipcMain.handle('read-dir',async (e,dirPath,show) =>{ // 首参数e是Electron自动给的事件对象参数,dirPath在调用时自己传入
    const opt = show || {}
    const entries = await readdir(dirPath,{withFileTypes:true}) // with带上,FileTypes表示文件类型
    // 隐藏项的名字先批量查出来(一次 PowerShell 调用),再和条目一起处理
    const [hiddenNames, items] = await Promise.all([
        getHiddenNames(dirPath),
        Promise.all(entries.map(async (entry) => {
            // Promise.all让每一个icon请求同时发出并等待最慢的icon请求完成,最终的Promise<map数组又被外层await解开>
            const isDirectory = entry.isDirectory()
            const fullPath = join(dirPath,entry.name)
            // 大小/时间/子项数:任何一个读不到都不影响列表显示,所以全部兜底成 null
            const meta = await getMeta(fullPath, isDirectory)
            return {
                name: entry.name,
                isDirectory,
                fullPath,
                icon: await getIcon(fullPath,isDirectory),
                ...meta
            }
        }))
    ])
    // 把 Hidden/System 标志挂到条目上:右键菜单要按它决定显示"隐藏"还是"取消隐藏"
    for (const item of items) {
        const rec = hiddenNames.get(item.name)
        item.hidden = rec?.hidden === true
        item.system = rec?.system === true
    }
    // 三类隐藏项各自独立、互斥归类,由三个开关分别控制:
    //   - 点文件:  名字以 . 开头(.git / .gitignore 这类跨平台约定)
    //   - 系统文件:带 System 属性(desktop.ini、pagefile.sys 这类,通常
    //              同时也带 Hidden);或只有 Hidden 属性、但所有者不是
    //              当前用户(SYSTEM / TrustedInstaller / Administrators,
    //              如 Windows、ProgramData、$WinREAgent)
    //   - 隐藏文件:带 Hidden 属性、所有者是当前用户(手动 attrib +H 的那类)
    //   - 其余:    始终显示
    //
    // 为什么互斥而不是"或":以前是任一属性对上开关就显示,结果只开
    // "隐藏文件"时,desktop.ini 这种系统文件也会冒出来;只开"点文件"
    // 时,带隐藏属性的点文件又被当成两类。按唯一类别归类后,每个开关
    // 只显示它自己那一类,不会互相带出别的类。
    const classifyEntry = (name, rec) => {
        if (name.startsWith('.')) return 'dot'
        // System 属性 = 系统文件;只有 Hidden 属性但所有者不是当前用户
        // (SYSTEM / TrustedInstaller / Administrators,如 Windows、
        // ProgramData、$WinREAgent)也按系统文件算;剩下 Hidden 且归属
        // 当前用户的才是"隐藏文件"(手动 attrib +H 的那类)
        if (rec?.system === true) return 'system'
        if (rec?.hidden === true) return rec.hiddenOwnerIsMe === true ? 'hidden' : 'system'
        return 'normal'
    }
    const visible = items.filter(item => {
        const kind = classifyEntry(item.name, hiddenNames.get(item.name))
        if (kind === 'normal') return true
        if (kind === 'dot') return opt.dot === true
        if (kind === 'system') return opt.system === true
        if (kind === 'hidden') return opt.hidden === true
        return false
    })
    return visible.sort((a,b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1: 1
        return a.name.localeCompare(b.name,'zh-CN')
    })
    // 圆括号包对象的箭头函数,直接返回对象
})

// 取一个条目的附加信息:
//   文件 => size 字节数, mtime 修改时间(毫秒时间戳)
//   目录 => childCount 直接子项数量(不递归,递归会在大目录上卡死)
// 任何一项读失败都返回 null,让界面显示成 '-',而不是整个目录读不出来
// 注意:hidden 不在这里算,因为 Node 拿不到 Windows 的 Hidden/System 属性,
// 必须整目录批量查,见 getHiddenNames
const getMeta = async (fullPath, isDirectory) => {
    try {
        const st = await stat(fullPath)
        const mtime = st.mtimeMs
        if (isDirectory) {
            // 只数直接子项,不进子目录
            let childCount = null
            try {
                childCount = (await readdir(fullPath)).length
            } catch {
                // 没权限读子目录(比如 System Volume Information)=> 数量未知
            }
            return { size: null, mtime, childCount }
        }
        return { size: st.size, mtime, childCount: null }
    } catch {
        return { size: null, mtime: null, childCount: null }
    }
}

// 递归统计一个目录里所有文件的逻辑大小之和(即资源管理器里的"大小")。
// 为什么不用 PowerShell:Node 的 readdir/stat 一次调用批量处理,小目录毫秒级;
// 大目录(C:\Windows 这种几万文件的)会慢 —— 用两个保险丝:单目录最多算 4 秒、
// 最多遍历 5 万个条目,超了返回 null(界面显示 '-',总比卡死强)。
// 跳过 junction/符号链接,防止循环目录把遍历带进死胡同。
// 结果按路径缓存(value 里带统计时刻),5 分钟内重复请求直接用缓存。
const dirSizeCache = new Map()
const DIR_SIZE_TIMEOUT_MS = 4000
const DIR_SIZE_MAX_ENTRIES = 50000

// 大小表落盘:程序目录的 sizes.json。重启后不用重算,
// 切到"占用大小"模式秒出(除非目录变了)。
// 指纹 = 目录 mtime + 直接子项数:mtime 变了(子项增删/改名)才重算。
// 说明:用户提过"哈希指纹",但对文件夹做真正的递归哈希本身就要走全树,
// 成本和算大小一样,指纹反而多一遍 —— 所以用 mtime+childCount 这个
// 廉价指纹:子项没增删时大概率内容也没变,显示用途足够。
const SIZES_FILE_LAZY = () => join(PROGRAM_DIR, 'sizes.json')
// ===== 拖出窗口用的图标 =====
// webUtils.startDrag 要求 icon 是本地 PNG 文件路径。生成一个"一叠文件"
// 风格的小图标(半透明蓝页+白页错位),只生成一次,存在 userData 下
const crc32Table = (() => {
  const t = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1)
    t[n] = c >>> 0
  }
  return t
})()
const crc32 = (buf) => {
  let c = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i++) c = crc32Table[(c ^ buf[i]) & 0xFF] ^ (c >>> 8)
  return (c ^ 0xFFFFFFFF) >>> 0
}
const pngChunk = (type, data) => {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length)
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body))
  return Buffer.concat([len, body, crc])
}
const writeDragIcon = () => {
  try {
    const W = 48, H = 48
    const raw = Buffer.alloc((W * 4 + 1) * H)
    const px = (x, y, r, g, b, a) => {
      if (x < 0 || y < 0 || x >= W || y >= H) return
      const o = (y * W + x) * 4
      raw[1 + o] = r; raw[2 + o] = g; raw[3 + o] = b; raw[4 + o] = a
    }
    // 后面那张白页(错位)
    for (let y = 10; y < 42; y++) for (let x = 12; x < 40; x++) px(x, y, 235, 238, 242, 190)
    // 前面那张蓝页
    for (let y = 6; y < 38; y++) for (let x = 6; x < 34; x++) px(x, y, 79, 163, 247, 230)
    // 蓝页上的白色横线(示意文字)
    for (let x = 12; x < 28; x++) { px(x, 14, 255, 255, 255, 235); px(x, 20, 255, 255, 255, 235); px(x, 26, 255, 255, 255, 235) }
    for (let y = 0; y < H; y++) raw[1 + y * (W * 4 + 1)] = 0 // 每行开头的 filter 字节
    const ihdr = Buffer.alloc(13)
    ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4)
    ihdr[8] = 8; ihdr[9] = 6 // 8bit RGBA
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
      pngChunk('IHDR', ihdr),
      pngChunk('IDAT', deflateSync(raw)),
      pngChunk('IEND', Buffer.alloc(0))
    ])
    const file = join(app.getPath('userData'), 'drag-icon.png')
    writeFileSync(file, png)
    return file
  } catch {
    return null
  }
}
let dragIconPath = null
ipcMain.on('get-drag-icon-sync', (e) => {
  // 惰性生成并缓存;preload 在 dragstart 里要同步用,只能走 sendSync
  if (!dragIconPath || !existsSync(dragIconPath)) dragIconPath = writeDragIcon()
  e.returnValue = dragIconPath || ''
})
let sizesSaveTimer = null
const loadSizesTable = async () => {
    try {
        const raw = await readFile(SIZES_FILE_LAZY(), 'utf8')
        const data = JSON.parse(raw)
        if (data && typeof data === 'object' && !Array.isArray(data)) {
            for (const [k, v] of Object.entries(data)) {
                if (v && typeof v === 'object' && typeof v.bytes === 'number') {
                    dirSizeCache.set(k, { bytes: v.bytes, at: Date.now(), mtime: v.mtime ?? null, childCount: v.childCount ?? null })
                }
            }
        }
    } catch {}
}
const saveSizesTable = () => {
    // 防抖 3 秒:一批统计完成只写一次盘
    if (sizesSaveTimer) clearTimeout(sizesSaveTimer)
    sizesSaveTimer = setTimeout(async () => {
        sizesSaveTimer = null
        try {
            const out = {}
            for (const [k, v] of dirSizeCache) {
                if (v.bytes !== null && v.bytes !== undefined) {
                    out[k] = { bytes: v.bytes, mtime: v.mtime ?? null, childCount: v.childCount ?? null }
                }
            }
            const tmp = SIZES_FILE_LAZY() + '.tmp'
            await writeFile(tmp, JSON.stringify(out), 'utf8')
            await rename(tmp, SIZES_FILE_LAZY())
        } catch {}
    }, 3000)
}

const computeDirSize = async (dir, deadline) => {
    let total = 0
    let count = 0
    const stack = [dir]
    while (stack.length) {
        if (Date.now() > deadline || count > DIR_SIZE_MAX_ENTRIES) return null
        const cur = stack.pop()
        let entries
        try {
            entries = await readdir(cur, { withFileTypes: true })
        } catch {
            continue // 读不了子目录(权限/被删),跳过继续
        }
        for (const en of entries) {
            count++
            if (count > DIR_SIZE_MAX_ENTRIES || Date.now() > deadline) return null
            const full = join(cur, en.name)
            if (en.isSymbolicLink()) continue // junction/链接不算,防循环
            if (en.isDirectory()) {
                stack.push(full)
            } else {
                try {
                    const st = await stat(full)
                    total += st.size
                } catch {}
            }
        }
    }
    return total
}

const dirSizeWorkers = async (paths) => {
    // 简单并发池:最多同时 4 个递归,避免一次勾选几十个目录把磁盘打满
    const results = {}
    const queue = [...paths]
    const worker = async () => {
        while (queue.length) {
            const p = queue.shift()
            const hit = dirSizeCache.get(p)
            const meta = await getMeta(p, true).catch(() => null)
            // 指纹 = mtime + 直接子项数,两者都没变才直接用旧值
            if (hit && meta && meta.mtime === hit.mtime && meta.childCount === hit.childCount) {
                results[p] = hit.bytes
                continue
            }
            const bytes = await computeDirSize(p, Date.now() + DIR_SIZE_TIMEOUT_MS)
            results[p] = bytes
            if (dirSizeCache.size > 2000) dirSizeCache.clear()
            dirSizeCache.set(p, { bytes, at: Date.now(), mtime: meta ? meta.mtime : null, childCount: meta ? meta.childCount : null })
            saveSizesTable()
        }
    }
    await Promise.all(Array.from({ length: Math.min(4, queue.length) }, worker))
    return results
}

let sizesLoaded = false
ipcMain.handle('dir-sizes', async (e, paths) => {
    if (!sizesLoaded) { await loadSizesTable(); sizesLoaded = true }
    if (!Array.isArray(paths) || paths.length === 0) return {}
    const list = paths.filter(p => typeof p === 'string' && p && !/^[A-Za-z]:[\\/]?$/.test(p) && p !== '::computer')
    return await dirSizeWorkers(list)
})

// 后台预热:把一批文件夹的大小提前算好(不算也不报错)。
// 浏览目录时把它的直接子目录丢进来,等用户切到"占用大小"模式
// 大多已经躺在磁盘缓存表里了,秒出。
let sizesLoadedForPrewarm = false
ipcMain.handle('sizes-prewarm', async (e, paths) => {
    try {
        if (!sizesLoadedForPrewarm) { await loadSizesTable(); sizesLoadedForPrewarm = true }
        if (!Array.isArray(paths) || paths.length === 0) return true
        // 预热并发压到 2,纯后台,不跟主列表抢 IO
        const queue = paths.filter(p => typeof p === 'string' && p && !/^[A-Za-z]:[\\/]?$/.test(p) && p !== '::computer')
        const worker = async () => {
            while (queue.length) {
                const p = queue.shift()
                const hit = dirSizeCache.get(p)
                const meta = await getMeta(p, true).catch(() => null)
                if (hit && meta && meta.mtime === hit.mtime && meta.childCount === hit.childCount) continue
                const bytes = await computeDirSize(p, Date.now() + DIR_SIZE_TIMEOUT_MS)
                dirSizeCache.set(p, { bytes, at: Date.now(), mtime: meta ? meta.mtime : null, childCount: meta ? meta.childCount : null })
                saveSizesTable()
            }
        }
        await Promise.all(Array.from({ length: Math.min(2, queue.length) }, worker))
    } catch {}
    return true
})

// 读文本文件给预览栏用:图片之外的"能预览"文件。
// 上限 200KB,超过截断;前 8KB 出现 NUL 字节按二进制拒掉(乱码没意义)。
ipcMain.handle('read-text', async (e, targetPath) => {
    if (!targetPath || typeof targetPath !== 'string') throw new Error('EINVAL: 路径无效')
    if (/^[A-Za-z]:[\\/]?$/.test(targetPath) || targetPath === '::computer') throw new Error('EINVAL: 路径无效')
    if (!(await exists(targetPath))) throw new Error('ENOENT: 文件不存在,可能已被移动或删除')
    const st = await stat(targetPath)
    if (st.size > 512 * 1024) throw new Error('EFBIG: 文件超过 512KB,不适合直接预览')
    const buf = await readFile(targetPath)
    const head = buf.subarray(0, Math.min(buf.length, 8192))
    if (head.includes(0)) throw new Error('EBADMSG: 这不是文本文件(含二进制内容)')
    // UTF-8 严格解码,解不动(非法字节序列)也按非文本拒掉
    let text
    try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(buf)
    } catch {
        throw new Error('EBADMSG: 不是 UTF-8 文本,预览不了')
    }
    const truncated = text.length > 50000
    return { text: truncated ? text.slice(0, 50000) : text, truncated, size: st.size }
})

// 批量查一个目录里哪些条目带有 Hidden/System 属性,以及 Hidden 项是不是当前用户自己加的。
// 返回 Map<名字, {hidden, system, hiddenOwnerIsMe}>
//
// 为什么不用 Node 的 fs:实测 fs.stat().mode 在 Windows 上恒为 100666,
// 完全不带 Hidden/System 信息,三种属性不同的文件读出来一模一样。
// 所以必须调 Win32 的 GetAttributes,通过 PowerShell 批量做,
// 一次进程调用处理整个目录,比逐个文件查快得多(根目录约 150ms)。
//
// 为什么要查所有者:Windows 的"系统目录"并不都带 System 属性,比如
// C:\Windows、C:\ProgramData、C:\$WinREAgent 只有 Hidden 属性,
// 但它们是系统项(所有者为 SYSTEM / TrustedInstaller / Administrators);
// 而用户手动 attrib +H 的文件,所有者和当前用户一致。
// 所以把"Hidden 且所有者不是当前用户"也归为系统文件,只把
// "Hidden 且所有者是自己"算隐藏文件。
//
// 过滤三种情况:
//   1. Hidden 属性(attrib +H)
//   2. System 属性(attrib +S,如 desktop.ini、System Volume Information)
//   3. 点开头(.git、.gitignore 这类跨平台的隐藏约定)
const getHiddenNames = async (dirPath) => {
    // 用环境变量传路径,避免路径里的引号/中文在命令行拼接时出问题
    const ps = [
        // 强制 UTF8 输出,否则中文文件名会变成乱码
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$ErrorActionPreference = "SilentlyContinue"',
        '$items = [System.IO.Directory]::GetFileSystemEntries($env:EXPLORER_DIR)',
        '$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value',
        'foreach ($p in $items) {',
        '  $a = [System.IO.File]::GetAttributes($p)',
        '  $h = ($a -band [System.IO.FileAttributes]::Hidden) -ne 0',
        '  $s = ($a -band [System.IO.FileAttributes]::System) -ne 0',
        '  $leaf = [System.IO.Path]::GetFileName($p)',
        // H|1|名字 / H|0|名字:1=所有者是自己(手动隐藏),0=所有者是系统/管理员
        // S|名字:带 System 属性
        '  if ($h) {',
        '    $mine = "0"',
        '    try {',
        // 不用 Get-Acl 命令:它是 PowerShell 模块里的 cmdlet,当父进程的
        // PSModulePath 指向 PowerShell 7 的模块目录时,Windows PowerShell 5.1
        // 加载不到它(被 catch 吞掉后所有隐藏项会被误判成系统项)。
        // 直接用 .NET 的 GetAccessControl,不依赖模块加载。
        '      $isDir = ($a -band [System.IO.FileAttributes]::Directory) -ne 0',
        '      if ($isDir) { $acl = [System.IO.Directory]::GetAccessControl($p) } else { $acl = [System.IO.File]::GetAccessControl($p) }',
        '      $owner = $acl.GetOwner([System.Security.Principal.SecurityIdentifier]).Value',
        '      if ($owner -eq $me) { $mine = "1" }',
        '    } catch {}',
        '    "H|" + $mine + "|" + $leaf',
        '  }',
        '  if ($s) { "S|" + $leaf }',
        '}'
    ].join('\n')

    try {
        const { stdout } = await execFileAsync('powershell.exe', [
            '-NoProfile', '-NonInteractive', '-Command', ps
        ], {
            env: { ...process.env, EXPLORER_DIR: dirPath },
            windowsHide: true, // 不弹黑框
            maxBuffer: 10 * 1024 * 1024,
            encoding: 'utf8',
            timeout: 20000 // 超过 20 秒放弃,不让界面卡死(逐项查所有者会稍慢)
        })
        // 聚合成 Map<名字, {hidden, system, hiddenOwnerIsMe}>
        const out = new Map()
        for (const line of stdout.split(/\r?\n/)) {
            const t = line.trim()
            if (!t || t.length < 3 || t[1] !== '|') continue
            const kind = t[0]
            if (kind === 'S') {
                const name = t.slice(2)
                const rec = out.get(name) || { hidden: false, system: false, hiddenOwnerIsMe: false }
                rec.system = true
                out.set(name, rec)
            } else if (kind === 'H') {
                const rest = t.slice(2)
                const sep = rest.indexOf('|')
                if (sep < 0) continue
                const mine = rest.slice(0, sep) === '1'
                const name = rest.slice(sep + 1)
                const rec = out.get(name) || { hidden: false, system: false, hiddenOwnerIsMe: false }
                rec.hidden = true
                rec.hiddenOwnerIsMe = mine
                out.set(name, rec)
            }
        }
        return out
    } catch {
        // PowerShell 调用失败(被策略禁止、超时等)=> 退化成"没有隐藏项",
        // 宁可多显示几个文件,也不要因为过滤失败导致整个目录读不出来
        return new Map()
    }
}

// 注册'上一级 '服务
ipcMain.handle('parent-path',(e,dirPath) => {
    return dirname(dirPath)
})

// 注册'枚举盘符'服务 => A-Z 26个字母逐个试,能访问到就算有这块盘
// 用同步的 accessSync 是因为这只是一次"存在与否"的判断,没有内容要读,同步最快最直接
ipcMain.handle('list-drives',() => {
    const drives = []
    for (let i = 65; i <= 90; i++) { // 65是'A',90是'Z'
        const letter = String.fromCharCode(i)
        const root = letter + ':\\' // 盘符根路径必须带反斜杠
        try {
            accessSync(root, constants.F_OK) // F_OK只判断"能不能访问到",不读内容
            drives.push({ name: letter + ':', path: root })
        } catch {
            // 访问不到就是没有这块盘(光驱空、U盘没插、网络盘断线),直接跳过
        }
    }
    return drives
})

// 创建窗口 => 被app.whenReady调用 => 调用后先new Browswer后根据环境决定是调用Broser的loadURL方法还是loadFile方法 
const createWindow = () => {
    const win = new BrowserWindow({
        width: 1000,
        height: 700,
        // 菜单栏由我们自己控制(见下面 setMenu(null)),不让 Electron 自动挂默认菜单
        autoHideMenuBar: true,
        // 指定preload窗口的路径, 用__dirname找main,然后../找out
        webPreferences: {
            preload: join(__dirname,'../preload/index.js')
        }
    })
    // 去掉 Electron 自带的 File/Edit/View/Window 菜单。
    // 那套菜单是给开发调试用的(里面全是 reload、devtools 之类的项),
    // 不该出现在成品界面里。设置菜单之类的 UI 以后自己用页面画。
    // 注意:必须在窗口创建之后调用,而且要传 null 而不是空数组——
    // 传 [] 在部分平台上仍会留一条空的菜单栏占位。
    win.setMenu(null)
    Menu.setApplicationMenu(null)
    // 通过查环境变量表(程序启动时自带的键值对,process.env)是生产or开发主进程
    // 这里的URL是指localhost:5173,当这个端口有服务器时就会按开发模式处理
    if(process.env.ELECTRON_RENDERER_URL){
        win.loadURL(process.env.ELECTRON_RENDERER_URL) // 开发(改Vue文件后可热更新窗口,代码无压缩混淆)
        win.webContents.openDevTools() //打开控制台
    }else {
        win.loadFile(join(__dirname,'../renderer/index.html')) // 生产
    }
}

// 注册'打开文件'服务 
ipcMain.handle('open-file',async (e,filePath) => {
    return await shell.openPath(filePath)
})

// 启动参数里带的路径。
// 资源管理器被当"文件夹关联程序"调用时,Windows 会把要打开的路径放在命令行:
//   "资源管理器.exe" "D:\DSH\某文件夹"
// 也可能是 file:// 形式(DSH 的"在本地打开"走 shell 打开文件夹时,
// Explorer 解析默认关联可能把 file URI 传过来),所以两种都认。
// 取第一个"看起来像路径"的参数。
// 注意:argv[0] 是可执行文件,argv[1] 才可能是路径;开发时 argv[1] 是 "." 之类,要排除。
const normalizeStartupPath = (raw) => {
    if (typeof raw !== 'string' || raw === '') return ''
    let p = raw
    if (/^file:\/\//i.test(p)) {
        try {
            p = fileURLToPath(p)
        } catch {
            return ''
        }
    }
    // 去掉 Windows 命令行常见的外层引号(已经由 argv 拆过一般不会有,防御一下)
    p = p.replace(/^"(.*)"$/, '$1')
    return p
}
const getStartupPath = () => {
    const args = process.argv.slice(1)
    for (const a of args) {
        if (!a || a.startsWith('-')) continue
        // 开发模式下 Electron 会带一个 "." 表示"加载当前目录",那不是用户想打开的路径
        if (a === '.' || a === './') continue
        // 开发模式下 electron <app> 的 app 路径也不是用户想打开的目录
        if (!app.isPackaged) {
            try {
                if (resolve(a) === resolve(app.getAppPath())) continue
            } catch {}
        }
        const p = normalizeStartupPath(a)
        if (!p) continue
        // 只要"存在的目录"或盘符根;不存在就跳过(可能是别的参数)
        try {
            if (existsSync(p)) {
                const st = statSync(p)
                if (st.isDirectory()) return resolve(p) // 转成绝对路径,后面树能对上
            }
        } catch {} // 权限不够之类,当它不是路径
    }
    return ''
}
ipcMain.handle('startup-path', () => getStartupPath())

// ===== 管理员权限(删除受保护文件时用) =====
// 当前进程是否管理员身份。用 whoami /groups 里的完整性级别 SID 判断,
// 不受系统语言影响:S-1-16-12288 = High(已提权),S-1-16-8192 = Medium(普通)。
const isElevated = () => new Promise(resolve => {
    const whoami = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'whoami.exe')
    execFile(whoami, ['/groups'], { windowsHide: true, encoding: 'utf8' }, (err, stdout) => {
        if (err) return resolve(false)
        resolve(/S-1-16-12288/.test(stdout || ''))
    })
})
ipcMain.handle('is-elevated', () => isElevated())

// PowerShell 单引号字符串转义(单引号内双写单引号)
const psQuote = (v) => "'" + String(v).replace(/'/g, "''") + "'"
// Start-Process -ArgumentList 用:带空格/引号的参数要自己包双引号
const psArg = (v) => {
    const str = String(v)
    return /[\s"]/.test(str) ? '"' + str.replace(/"/g, '\\"') + '"' : str
}

// 以管理员身份重新启动本程序。
// 待删除的路径写进临时文件交给新实例(--retry-trash=),新实例启动后自动重试;
// 当前目录用普通位置参数带上,重启后还在原地。
// UAC 只在系统弹一次;重启后整个会话都是管理员,再删除受保护文件不再询问。
let restarting = false
ipcMain.handle('restart-elevated', async (e, opts = {}) => {
    if (restarting) return false
    restarting = true
    try {
        const openPath = typeof opts.openPath === 'string' && opts.openPath && !opts.openPath.startsWith('::')
            ? opts.openPath : ''
        const trashPaths = Array.isArray(opts.trashPaths)
            ? opts.trashPaths.filter(p => typeof p === 'string' && p) : []
        let trashFile = ''
        if (trashPaths.length) {
            trashFile = join(app.getPath('temp'), `explorer-retry-trash-${Date.now()}.json`)
            await writeFile(trashFile, JSON.stringify(trashPaths), 'utf8')
        }
        // 待执行的隐藏操作(改受保护目录的 Hidden 属性失败 -> 提权重试)也用临时文件带过去
        const hiddenPaths = Array.isArray(opts.hiddenPaths)
            ? opts.hiddenPaths.filter(p => typeof p === 'string' && p) : []
        const hiddenFlag = opts.hidden === true
        let hiddenFile = ''
        if (hiddenPaths.length) {
            hiddenFile = join(app.getPath('temp'), `explorer-retry-hidden-${Date.now()}.json`)
            await writeFile(hiddenFile, JSON.stringify({ paths: hiddenPaths, hidden: hiddenFlag }), 'utf8')
        }
        const args = []
        // 开发模式:electron.exe 需要 app 路径作为第一个参数;打包后不需要
        if (!app.isPackaged) args.push(app.getAppPath())
        args.push('--elevated')
        if (trashFile) args.push(`--retry-trash=${trashFile}`)
        if (hiddenFile) args.push(`--retry-hidden=${hiddenFile}`)
        if (openPath) args.push(openPath)
        const ps = `Start-Process -FilePath ${psQuote(process.execPath)} -ArgumentList ${args.map(psArg).map(psQuote).join(',')} -Verb RunAs`
        await new Promise((resolve, reject) => {
            execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps],
                { windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
                    if (err) reject(new Error('ELEVATE_FAILED: ' + (String(stderr || err.message).trim() || '用户取消或权限不足')))
                    else resolve()
                })
        })
        // 新实例已经启动;稍等再退出当前实例,避免用户看到两个窗口同时闪
        setTimeout(() => app.quit(), 400)
        return true
    } catch (err) {
        restarting = false
        throw err
    }
})

// 提权重启后带过来的待删除列表。只读一次:读完清掉临时文件,
// 之后的调用一律返回空,避免页面重载时把已经删掉的文件再删一遍。
let startupTrashRead = false
ipcMain.handle('startup-trash', async () => {
    if (startupTrashRead) return []
    startupTrashRead = true
    const arg = process.argv.find(a => a.startsWith('--retry-trash='))
    if (!arg) return []
    const file = arg.slice('--retry-trash='.length)
    let list = []
    try {
        const parsed = JSON.parse(await readFile(file, 'utf8'))
        if (Array.isArray(parsed)) list = parsed.filter(p => typeof p === 'string' && p)
    } catch {}
    try { await rm(file, { force: true }) } catch {}
    return list
})

// 提权重启带来的待执行隐藏操作。只读一次,读完清掉临时文件,
// 避免页面重载时把同一个操作执行两遍。
let startupHiddenRead = false
ipcMain.handle('startup-hidden', async () => {
    if (startupHiddenRead) return null
    startupHiddenRead = true
    const arg = process.argv.find(a => a.startsWith('--retry-hidden='))
    if (!arg) return null
    const file = arg.slice('--retry-hidden='.length)
    let payload = null
    try {
        const parsed = JSON.parse(await readFile(file, 'utf8'))
        if (parsed && Array.isArray(parsed.paths) && parsed.paths.length) {
            payload = {
                paths: parsed.paths.filter(p => typeof p === 'string' && p),
                hidden: parsed.hidden === true
            }
        }
    } catch {}
    try { await rm(file, { force: true }) } catch {}
    return payload
})

// 修改一组文件/文件夹的 Hidden 属性(右键"隐藏/取消隐藏"用)。
// 用 .NET 的 GetAttributes/SetAttributes 保留其它属性位(只动 Hidden 位);
// 不用 attrib.exe:中文路径/特殊字符在命令行里更容易出问题,用临时 JSON 传列表最稳。
ipcMain.handle('set-hidden', async (e, paths, hidden) => {
    if (!Array.isArray(paths) || paths.length === 0) {
        throw new Error('EINVAL: 没有要修改的项')
    }
    if (paths.some(p => typeof p !== 'string' || !p)) {
        throw new Error('EINVAL: 路径无效')
    }
    if (paths.some(p => /^[A-Za-z]:[\\/]?$/.test(p) || p === '::computer')) {
        throw new Error('EINVAL: 不能修改盘符的隐藏属性')
    }
    const file = join(app.getPath('temp'), `explorer-set-hidden-${process.pid}-${Date.now()}.json`)
    await writeFile(file, JSON.stringify(paths), 'utf8')
    const ps = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$ErrorActionPreference = "Stop"',
        '$list = Get-Content -LiteralPath $env:EXPLORER_ATTR_FILE -Raw -Encoding UTF8 | ConvertFrom-Json',
        '$hide = $env:EXPLORER_ATTR_HIDDEN -eq "1"',
        '$flag = [int][System.IO.FileAttributes]::Hidden',
        'foreach ($p in $list) {',
        '  $a = [int][System.IO.File]::GetAttributes($p)',
        '  if ($hide) { $n = $a -bor $flag } else { $n = $a -band (-bnot $flag) }',
        '  [System.IO.File]::SetAttributes($p, [System.IO.FileAttributes]$n)',
        '}'
    ].join('\n')
    try {
        await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
            env: { ...process.env, EXPLORER_ATTR_FILE: file, EXPLORER_ATTR_HIDDEN: hidden ? '1' : '0' },
            windowsHide: true,
            encoding: 'utf8',
            timeout: 20000
        })
    } catch (err) {
        const raw = String(err?.stderr || err?.message || err || '')
        // 拒绝访问是"需要管理员"的明确信号:给人一句能行动的话,
        // 不要把 PowerShell 的原始报错甩到界面上
        if (/访问被拒绝|Access is denied|UnauthorizedAccess/i.test(raw)) {
            throw new Error('EACCES: 没有权限修改隐藏属性(需要管理员权限)')
        }
        const detail = raw.trim().slice(0, 120)
        throw new Error('EINVAL: 修改隐藏属性失败' + (detail ? '(' + detail + ')' : ''))
    } finally {
        try { await rm(file, { force: true }) } catch {}
    }
    return true
})

// 预检一批路径"删除 / 改隐藏属性"是否需要管理员权限。
// 右键菜单打开时异步调,需要的话给菜单项加 UAC 盾牌提前提醒 --
// 比点完失败再弹提权确认少一步意外。
//
// 判定分两层:
// 1. UAC 保护位置(PICSCheck): Program Files / Windows / ProgramData 这类
//    目录,即使 ACL 给了 Users Modify 权限,非提权进程写入仍会被系统拒绝。
//    ACL 判不出来这种"位置级"保护,只能列位置:在保护目录*里面*的项,
//    删除/改属性一律判"需要管理员"。命中即短路,不用跑 ACL。
// 2. ACL 检查:其余路径用 .NET GetAccessControl 看当前用户有没有
//    Delete / WriteAttributes 的 Allow 规则(排除 deny-only 的
//    Administrators,泛型位先映射成具体权限)。
// 读不到 ACL 的按"需要"处理 —— 保守提醒。预检不准还有失败后提权兜底。
const needsAdminCache = new Map()

// UAC 保护的安装目录(目录本身或其内部的项,非提权一律动不了)
const UAC_PROTECTED = ['C:\\Program Files', 'C:\\Program Files (x86)', 'C:\\Windows', 'C:\\ProgramData']
const isUnderUacProtected = (p) => {
    const norm = String(p || '').replace(/\//g, '\\').toLowerCase()
    return UAC_PROTECTED.some(d => {
        const dd = d.toLowerCase()
        return norm === dd || norm.startsWith(dd + '\\')
    })
}

ipcMain.handle('needs-admin', async (e, paths) => {
    if (!Array.isArray(paths) || paths.length === 0) return { trash: false, hidden: false }
    if (paths.some(p => typeof p !== 'string' || !p)) return { trash: false, hidden: false }
    const key = paths.join('|')
    // 结果缓存 10 秒:右键同一批路径反复打开菜单时省掉重复的 PowerShell。
    // 带时间戳,过期重算 —— ACL 改了/提权了都能在几秒内反映出来
    const cached = needsAdminCache.get(key)
    if (cached && Date.now() - cached.at < 10000) {
        return { trash: cached.trash, hidden: cached.hidden }
    }
    // 第一层:UAC 保护位置直接判需要,不跑 PowerShell
    const inProtected = paths.some(p => isUnderUacProtected(p))
    if (inProtected) {
        const result = { trash: true, hidden: true }
        if (needsAdminCache.size > 300) needsAdminCache.clear()
        needsAdminCache.set(key, { ...result, at: Date.now() })
        return result
    }
    // 第二层:ACL 检查
    const file = join(app.getPath('temp'), `explorer-needs-admin-${process.pid}-${Date.now()}.json`)
    await writeFile(file, JSON.stringify(paths), 'utf8')
    const ps = [
        '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8',
        '$ErrorActionPreference = "Continue"',
        '$id = [System.Security.Principal.WindowsIdentity]::GetCurrent()',
        '$userSid = $id.User.Value',
        '# deny-only 令牌下 $id.Groups 不含 Administrators(deny-only),',
        '# 但含 Users/Everyone 等真实启用组 —— 正好:有效权限就该按它算',
        '$groups = @($id.Groups | ForEach-Object { $_.Value })',
        '# 普通权限(Medium)下 ACL 里的 Administrators 规则对当前会话无效,',
        '# 不能算作有权限,要排除掉;提权后(High)它真实生效,照常参与判定。',
        '$elevated = $groups -contains "S-1-16-12288"',
        '$adminSid = "S-1-5-32-544"',
        '$list = Get-Content -LiteralPath $env:EXPLORER_ACL_FILE -Raw -Encoding UTF8 | ConvertFrom-Json',
        '$needTrash = $false; $needHidden = $false',
        '$FR = [System.Security.AccessControl.FileSystemRights]',
        '# 泛型位(GenericAll = 0x10000000 等)不能直接 -band 具体权限,',
        '# 要先按 Win32 的标准映射转成具体权限,否则会误判成有权限。',
        '# GR=0x80000000 / GW=0x40000000 / GE=0x20000000 / GA=0x10000000',
        'function Convert-Generic([int]$rights) {',
        '  if ($rights -ge 0) { return $rights }',
        '  $map = 0',
        '  if (($rights -band 0x10000000) -ne 0) { $map = $map -bor [int]$FR::FullControl }',
        '  if (($rights -band 0x20000000) -ne 0) { $map = $map -bor ([int]$FR::ExecuteFile -bor [int]$FR::ReadAttributes -bor [int]$FR::ReadPermissions) }',
        '  if (($rights -band 0x40000000) -ne 0) { $map = $map -bor ([int]$FR::WriteData -bor [int]$FR::AppendData -bor [int]$FR::WriteAttributes -bor [int]$FR::WriteExtendedAttributes -bor [int]$FR::ReadPermissions) }',
        '  if (($rights -band 0x80000000) -ne 0) { $map = $map -bor ([int]$FR::ReadData -bor [int]$FR::ReadAttributes -bor [int]$FR::ReadExtendedAttributes -bor [int]$FR::ReadPermissions) }',
        '  return $map',
        '}',
        'foreach ($p in $list) {',
        '  # trash 预检:ACL 判定(删除/DeleteChild 的 ACE 还能看)',
        '  $okTrash = $false',
        '  try {',
        '    $it = Get-Item -LiteralPath $p -Force',
        '    if ($it.PSIsContainer) { $sec = [System.IO.Directory]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]::Access) }',
        '    else { $sec = [System.IO.File]::GetAccessControl($p, [System.Security.AccessControl.AccessControlSections]::Access) }',
        '    $rules = $sec.GetAccessRules($true, $true, [System.Security.Principal.SecurityIdentifier])',
        '    foreach ($r in $rules) {',
        '      $rights = Convert-Generic ([int]$r.FileSystemRights)',
        '      if ($rights -eq 0) { continue }',
        '      # (IO) = InheritOnly:规则只对子对象生效,对本对象无效,必须跳过。',
        '      if (($r.PropagationFlags -band [System.Security.AccessControl.PropagationFlags]::InheritOnly) -ne 0) { continue }',
        '      if ($r.AccessControlType -ne [System.Security.AccessControl.AccessControlType]::Allow) { continue }',
        '      $sid = $r.IdentityReference.Value',
        '      if ($sid -eq $adminSid -and -not $elevated) { continue }',
        '      if ($sid -ne $userSid -and -not ($groups -contains $sid)) { continue }',
        '      if (($rights -band [int]$FR::Delete) -eq [int]$FR::Delete -or ($rights -band [int]$FR::Modify) -eq [int]$FR::Modify -or ($rights -band [int]$FR::FullControl) -eq [int]$FR::FullControl) { $okTrash = $true }',
        '      # 注意:这里是"包含"语义(ACE 必须完整含 Delete/Modify/FullControl 才算可删),',
        '      # 不能用"有公共位" —— WD(只写数据)和 Modify 有公共位但根本删不了',
        '      # (Public 的 INTERACTIVE:(RX,WD,AD) 实测踩过)',
        '    }',
        '  } catch { $okTrash = $false }',
        '  # hidden 预检:不猜 ACL —— 直接探测。把当前属性原样写回(写入=现值,',
        '  # 没有实际变化),这是真实系统检查,和真正操作走同一条访问检查路径;',
        '  # ACL 对系统特殊文件夹(C:\\Users\\Public 实测)会给出"看起来有权限"',
        '  # 却被系统额外拦截的答案,纯 ACE 判定天生不可靠',
        '  $okHidden = $false',
        '  try {',
        '    $a = [int][System.IO.File]::GetAttributes($p)',
        '    [System.IO.File]::SetAttributes($p, [System.IO.FileAttributes]$a)',
        '    $okHidden = $true',
        '  } catch { $okHidden = $false }',
        '  if (-not $okTrash) { $needTrash = $true }',
        '  if (-not $okHidden) { $needHidden = $true }',
        '}',
        'Write-Output "$needTrash|$needHidden"'
    ].join('\n')
    let out = ''
    try {
        // promisify(execFile) 解析出 { stdout, stderr },只要 stdout
        const r = await execFileAsync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', ps], {
            env: { ...process.env, EXPLORER_ACL_FILE: file },
            windowsHide: true,
            encoding: 'utf8',
            timeout: 15000
        })
        out = r.stdout
    } catch (err) {
        out = String((err && err.stdout) || '')
        console.log('[needs-admin] exec failed:', err && err.message)
    } finally {
        try { await rm(file, { force: true }) } catch {}
    }
    const m = String(out).trim().split('\n').pop().split('|')
    const result = { trash: m[0] === 'True', hidden: m[1] === 'True' }
    // 缓存有上限,满了整表清掉(防异常路径把内存撑爆)
    if (needsAdminCache.size > 300) needsAdminCache.clear()
    needsAdminCache.set(key, { ...result, at: Date.now() })
    return result
})

// 读/写系统剪贴板(地址栏右键菜单用)
ipcMain.handle('clipboard-read', () => clipboard.readText())
ipcMain.handle('clipboard-write', (e, text) => {
    clipboard.writeText(String(text ?? ''))
    return true
})

// 在原生资源管理器中打开一个文件夹(shell.openPath 会调起 explorer.exe)
ipcMain.handle('open-in-explorer', async (e, targetPath) => {
    if (!targetPath || typeof targetPath !== 'string') throw new Error('EINVAL: 路径无效')
    if (targetPath === '::computer') throw new Error('EINVAL: 此电脑没有对应的文件夹')
    if (!(await exists(targetPath))) throw new Error('ENOENT: 路径不存在,可能已被移动或删除')
    const err = await shell.openPath(targetPath)
    if (err) throw new Error('EINVAL: ' + err)
    return true
})

// 在原生资源管理器中打开文件所在位置并选中它(showItemInFolder)
ipcMain.handle('reveal-in-explorer', (e, targetPath) => {
    if (!targetPath || typeof targetPath !== 'string') throw new Error('EINVAL: 路径无效')
    if (targetPath === '::computer') throw new Error('EINVAL: 此电脑没有对应的文件夹')
    if (!existsSync(targetPath)) throw new Error('ENOENT: 文件不存在,可能已被移动或删除')
    shell.showItemInFolder(targetPath)
    return true
})

// ==================== 文件操作 ====================
// 设计原则:
// 1. 所有参数在主进程再校验一次(渲染进程传来的一切都不可信)
// 2. 出错不吞,原样抛给界面,由界面翻译成中文提示
// 3. 删除一律走回收站(shell.trashItem),不做永久删除

// 判断路径是否已经存在(文件或目录都算)
const exists = async (p) => {
    try {
        await stat(p)
        return true
    } catch {
        return false
    }
}

// 校验名字是否合法:不能为空、不能含路径分隔符、不能是 . 或 ..
// 这几个限制是防止用户用名字把文件写到别的目录去(路径穿越)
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

// 新建文件夹
ipcMain.handle('mkdir', async (e, parentPath, name) => {
    assertValidName(name)
    const target = join(parentPath, name.trim())
    // mkdir 的 recursive:false => 已存在时抛 EEXIST,让界面提示"已存在"
    await mkdir(target)
    return target
})

// 新建空文件
ipcMain.handle('create-file', async (e, parentPath, name) => {
    assertValidName(name)
    const target = join(parentPath, name.trim())
    // flag 'wx' => 独占创建,文件已存在时抛 EEXIST,不会覆盖已有文件
    await writeFile(target, '', { flag: 'wx' })
    return target
})

// 重命名(同目录内改名)
ipcMain.handle('rename', async (e, oldPath, newName) => {
    assertValidName(newName)
    const parent = dirname(oldPath)
    const target = join(parent, newName.trim())
    // 新名字和旧名字一样 => 什么都不用做
    if (target === oldPath) return target
    // 目标已存在就拒绝,避免 rename 静默覆盖同名文件
    if (await exists(target)) {
        throw new Error('EEXIST: 同名文件已存在')
    }
    await rename(oldPath, target)
    return target
})

// 静音回收站:用 SHFileOperation 把一项移进回收站。
// 为什么不用 Electron 的 shell.trashItem:它在 Windows 上遇到"拒绝访问"
// 会弹出系统自带的"文件访问被拒绝"对话框并一直挂着,直到用户手动关掉才
// 返回失败。我们需要的是一声不吭地失败,好让界面自己决定"要不要提权重试"。
// FOF_ALLOWUNDO(回收站) | FOF_NOCONFIRMATION | FOF_SILENT | FOF_NOERRORUI
// 屏蔽所有对话框;返回码 0 成功,120(0x78) 表示源访问被拒绝。
const SILENT_TRASH_PS = `
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public class DshSilentRecycle {
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    private struct SHFILEOPSTRUCT {
        public IntPtr hwnd;
        public uint wFunc;
        public IntPtr pFrom;
        public IntPtr pTo;
        public ushort fFlags;
        public int fAnyOperationsAborted;
        public IntPtr hNameMappings;
        public IntPtr lpszProgressTitle;
    }
    [DllImport("shell32.dll", CharSet = CharSet.Unicode)]
    private static extern int SHFileOperation(ref SHFILEOPSTRUCT op);
    public static int Recycle(string path) {
        var op = new SHFILEOPSTRUCT();
        op.wFunc = 3; // FO_DELETE
        op.pFrom = Marshal.StringToHGlobalUni(path + "\\0");
        op.fFlags = 0x40 | 0x10 | 0x4 | 0x400;
        int r = SHFileOperation(ref op);
        Marshal.FreeHGlobal(op.pFrom);
        return r;
    }
}
'@
exit [DshSilentRecycle]::Recycle($env:DSH_TRASH_TARGET)
`
const runSilentTrash = (targetPath) => new Promise((resolve, reject) => {
    const encoded = Buffer.from(SILENT_TRASH_PS, 'utf16le').toString('base64')
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        { windowsHide: true, env: { ...process.env, DSH_TRASH_TARGET: targetPath } }, (err) => {
            if (!err) return resolve(true)
            const code = typeof err.code === 'number' ? err.code : null
            if (code === 120) return reject(new Error('EACCES: 没有权限移入回收站'))
            if (code === 0x75) return reject(new Error('EINVAL: 已取消'))
            reject(new Error('EPERM: 无法移入回收站(错误码 ' + (code === null ? err.message : code) + ')'))
        })
})

// 删除到回收站(可恢复)
ipcMain.handle('trash', async (e, targetPath) => {
    // 盘符根和虚拟节点不是可删除的文件:直接拒绝说清楚。
    if (!targetPath || typeof targetPath !== 'string') {
        throw new Error('EINVAL: 路径无效')
    }
    if (/^[A-Za-z]:[\\/]?$/.test(targetPath) || targetPath === '::computer') {
        throw new Error('EINVAL: 不能删除盘符,请对盘里的具体文件或文件夹操作')
    }
    if (!(await exists(targetPath))) {
        throw new Error('ENOENT: 路径不存在,可能已被移动或删除')
    }
    await runSilentTrash(targetPath)
    return true
})

// 复制或移动到目标目录
// mode: 'copy' 复制 / 'move' 移动
// onConflict: 'skip' 跳过 / 'overwrite' 覆盖 / 'rename' 自动改名
ipcMain.handle('transfer', async (e, sources, destDir, mode, onConflict) => {
    if (!Array.isArray(sources) || sources.length === 0) {
        throw new Error('EINVAL: 没有要操作的文件')
    }
    const result = { done: [], skipped: [], renamed: [] }

    for (const src of sources) {
        const name = basename(src)
        let target = join(destDir, name)

        // 移动到自己所在的目录 => 无意义,直接跳过
        if (mode === 'move' && dirname(src) === destDir) {
            result.skipped.push({ name, reason: '源和目标是同一个目录' })
            continue
        }

        // 目标已存在,按冲突策略处理
        if (await exists(target)) {
            if (onConflict === 'skip') {
                result.skipped.push({ name, reason: '目标已存在' })
                continue
            }
            if (onConflict === 'rename') {
                target = await findFreeName(destDir, name)
                result.renamed.push({ from: name, to: basename(target) })
            } else if (onConflict === 'overwrite') {
                // 覆盖前先删掉目标,否则 cp 到已存在的目录会拷进子目录里去
                await rm(target, { recursive: true, force: true })
            } else {
                throw new Error('EINVAL: 未知的冲突处理方式')
            }
        }

        if (mode === 'copy') {
            // cp 的 recursive:true 让目录也能整棵复制
            await cp(src, target, { recursive: true })
        } else {
            try {
                await rename(src, target)
            } catch (err) {
                // 跨盘移动时 rename 会抛 EXDEV,降级为"复制后删除"
                if (err.code === 'EXDEV') {
                    await cp(src, target, { recursive: true })
                    await rm(src, { recursive: true, force: true })
                } else {
                    throw err
                }
            }
        }
        result.done.push(basename(target))
    }
    return result
})

// 在目标目录里找一个不冲突的名字:报告.txt => 报告 (2).txt => 报告 (3).txt ...
const findFreeName = async (dir, name) => {
    const ext = extname(name)          // '.txt',目录是 ''
    const stem = ext ? name.slice(0, -ext.length) : name  // '报告'
    let i = 2
    while (true) {
        const candidate = join(dir, `${stem} (${i})${ext}`)
        if (!(await exists(candidate))) return candidate
        i++
        if (i > 9999) throw new Error('EEXIST: 无法生成不冲突的名称')
    }
}

// 判断路径是否存在(界面用来做粘贴前的预检)
ipcMain.handle('path-exists', async (e, targetPath) => {
    return await exists(targetPath)
})

// app.whenReady => 返回Promise.resolve() => resolve函数将Promise状态从pending=>fulfilled => .then被执行 => .then内的createWindow函数被执行
app.whenReady().then(createWindow)

// ===== 自定义排序方案 =====
// 排序数据存在"exe 所在目录"的 orders/ 下,一个 json 一套方案。
// 为什么不放浏览器的本地存储:那是跟窗口用户目录走的,清缓存/换机器/重装就没了。
// 放 exe 旁边,备份程序目录就等于备份了排序,也能同时留多套。
//
// 三种运行形态要分别找"程序真正所在的位置":
//   1. 开发时      -> app.getAppPath() 是项目根
//   2. portable 版 -> electron-builder 注入 PORTABLE_EXECUTABLE_DIR,
//                     指向**真正的 exe 所在目录**
//                     (portable exe 运行时会把内容解压到 %TEMP%,
//                      process.execPath 指向临时目录 —— 不能拿它当程序位置,
//                      否则 orders 会写进临时目录,关掉就丢)
//   3. 其它打包形态 -> process.execPath 的目录
const PROGRAM_DIR = process.env.PORTABLE_EXECUTABLE_DIR
    ? process.env.PORTABLE_EXECUTABLE_DIR
    : app.isPackaged
        ? dirname(process.execPath)
        : app.getAppPath()
const ORDERS_DIR = join(PROGRAM_DIR, 'orders')
// 文件名就是方案名。限定字符集,免得用户输入 / \\ : 之类把路径搞坏
const SCHEME_RE = /^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5 \-]{0,39}$/

// 确保 orders 目录存在(第一次运行时没有)
const ensureOrdersDir = async () => {
    await mkdir(ORDERS_DIR, { recursive: true })
}

// 列出所有方案。返回方案名数组,按名字排序
ipcMain.handle('orders-list', async () => {
    await ensureOrdersDir()
    let names = []
    try {
        const entries = await readdir(ORDERS_DIR, { withFileTypes: true })
        names = entries
            .filter(x => x.isFile() && x.name.toLowerCase().endsWith('.json'))
            .map(x => basename(x.name, '.json'))
    } catch {
        return []
    }
    return names.sort((a, b) => a.localeCompare(b, 'zh'))
})

// 读一套方案。文件坏了不能把整个应用带崩,返回 null 让界面提示
ipcMain.handle('orders-read', async (e, name) => {
    if (!SCHEME_RE.test(name)) throw new Error('EINVAL: 方案名不合法')
    const file = join(ORDERS_DIR, `${name}.json`)
    try {
        const raw = await readFile(file, 'utf8')
        const data = JSON.parse(raw)
        // 防御:orders 必须是普通对象,不是的话当空处理
        if (!data || typeof data !== 'object' || !data.orders || typeof data.orders !== 'object') {
            return { version: 1, name, orders: {}, groups: {}, show: {} }
        }
        // groups 也要带出来。老方案文件没有这个字段,给个空对象兜底
        const groups = data.groups && typeof data.groups === 'object' ? data.groups : {}
        const show = data.show && typeof data.show === 'object' ? data.show : {}
        return { version: data.version || 1, name, orders: data.orders, groups, show }
    } catch (err) {
        if (err.code === 'ENOENT') return null // 文件不在,是正常情况
        throw err
    }
})

// 写一套方案。先写临时文件再改名,避免写到一半断电留下半个 json
ipcMain.handle('orders-write', async (e, name, orders, groups, show) => {
    if (!SCHEME_RE.test(name)) throw new Error('EINVAL: 方案名不合法')
    await ensureOrdersDir()
    const file = join(ORDERS_DIR, `${name}.json`)
    const tmp = file + '.tmp'
    const data = { version: 1, name, orders, groups: groups || {}, show: show || {} }
    await writeFile(tmp, JSON.stringify(data, null, 2), 'utf8')
    await rename(tmp, file)
})

// 删一套方案
ipcMain.handle('orders-delete', async (e, name) => {
    if (!SCHEME_RE.test(name)) throw new Error('EINVAL: 方案名不合法')
    const file = join(ORDERS_DIR, `${name}.json`)
    await rm(file, { force: true })
})

// 打开 orders 目录,方便用户自己看/自己放文件
ipcMain.handle('orders-open-dir', async () => {
    await ensureOrdersDir()
    await shell.openPath(ORDERS_DIR)
})

// ===== 文件夹备注 =====
// 备注放在程序目录的 notes.json 里(不能放 orders/ 下:orders 里每个 *.json
// 都会被当成一套排序方案)。key 是文件夹完整路径,value 是备注文字。
// 独立于排序方案 —— 切换方案后文件夹备注应该还在。
const NOTES_FILE = join(PROGRAM_DIR, 'notes.json')
const NOTE_MAX_LEN = 500

// 读备注。文件不存在/坏了都返回空对象,不让应用崩
ipcMain.handle('notes-read', async () => {
    try {
        const raw = await readFile(NOTES_FILE, 'utf8')
        const data = JSON.parse(raw)
        if (!data || typeof data !== 'object' || Array.isArray(data)) return {}
        const out = {}
        for (const [k, v] of Object.entries(data)) {
            if (typeof k === 'string' && k && typeof v === 'string' && v.trim()) out[k] = v.trim()
        }
        return out
    } catch {
        return {}
    }
})

// 写备注。写临时文件再改名,避免写一半留下坏 json
ipcMain.handle('notes-write', async (e, notes) => {
    if (!notes || typeof notes !== 'object' || Array.isArray(notes)) {
        throw new Error('EINVAL: 备注数据无效')
    }
    const clean = {}
    for (const [k, v] of Object.entries(notes)) {
        if (typeof k !== 'string' || !k) throw new Error('EINVAL: 备注路径无效')
        if (typeof v !== 'string') throw new Error('EINVAL: 备注内容必须是文本')
        const text = v.trim()
        if (!text) continue
        if (text.length > NOTE_MAX_LEN) throw new Error('EINVAL: 备注最多 ' + NOTE_MAX_LEN + ' 个字')
        clean[k] = text
    }
    const tmp = NOTES_FILE + '.tmp'
    await writeFile(tmp, JSON.stringify(clean, null, 2), 'utf8')
    await rename(tmp, NOTES_FILE)
    return true
})
