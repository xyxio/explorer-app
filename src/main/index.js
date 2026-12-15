// app 管理生命周期 => app.whenReady
// BrowserWindow 窗口 => const win = new BrowserWindow 
// ipcMain 主进程接收信息 => ipcMain.handle()
// shell 操作系统的命令行外壳
// Menu 应用菜单。不主动设置的话 Electron 会挂上一套默认菜单
// (File/Edit/View/Window),那是给调试用的,不该出现在成品界面里
import {app,BrowserWindow,ipcMain,shell,Menu} from 'electron'
// node: 前缀表示这是node内置模块,不用去node_modules里找
// join用于路径拼接
// dirname具体到路径而不是文件名(即取上一级)
// extname 全称extraname,输个名字即可截取拓展名
// basename 只取文件名部分(含扩展名),用于重命名和生成重名副本
import {join, dirname, extname, basename, resolve} from 'node:path' 
import { fileURLToPath } from 'node:url'
import { readdir } from 'node:fs/promises' // 异步读目录,调用后返回的是promise,能被await
import { accessSync, constants, existsSync, statSync } from 'node:fs' // 同步版本,用于盘符检查(一次判断是否存在,不需要异步)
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
    // 三类隐藏项分别按开关过滤:
    //   1. Windows 的 Hidden 属性(attrib +H)
    //   2. Windows 的 System 属性(attrib +S)
    //   3. 点开头的名字(.git / .gitignore 这种跨平台约定)
    //
    // 注意这里用的是"或":一个文件同时有 Hidden 和 System 属性时
    // (desktop.ini、pagefile.sys、System Volume Information 都是这样),
    // 只要打开其中任意一个开关它就显示。
    // 用"与"的话,开了"系统"却看不到 desktop.ini,很费解 ——
    // 用户开某个开关的意图是"我要看这一类",不是"我要看恰好只属于这一类的"。
    const visible = items.filter(item => {
        const rec = hiddenNames.get(item.name)
        const isHidden = rec?.hidden === true
        const isSystem = rec?.system === true
        const isDot = item.name.startsWith('.')
        // 这条目压根不属于任何隐藏类别 => 一直显示
        if (!isHidden && !isSystem && !isDot) return true
        // 属于某一类 => 对应开关打开就显示
        if (isHidden && opt.hidden) return true
        if (isSystem && opt.system) return true
        if (isDot && opt.dot) return true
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

// 批量查一个目录里哪些条目应该被隐藏,返回名字的 Set
//
// 为什么不用 Node 的 fs:实测 fs.stat().mode 在 Windows 上恒为 100666,
// 完全不带 Hidden/System 信息,三种属性不同的文件读出来一模一样。
// 所以必须调 Win32 的 GetAttributes,通过 PowerShell 批量做,
// 一次进程调用处理整个目录,比逐个文件查快得多(根目录约 150ms)。
//
// 过滤三种情况,与 Windows 资源管理器默认行为一致:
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
        'foreach ($p in $items) {',
        '  $a = [System.IO.File]::GetAttributes($p)',
        '  $h = ($a -band [System.IO.FileAttributes]::Hidden) -ne 0',
        '  $s = ($a -band [System.IO.FileAttributes]::System) -ne 0',
        // 输出 "H|名字" 或 "S|名字",两者都有就输出两行 ——
        // 界面要按类别分别开关,不能只给一个"是隐藏"的布尔值
        '  if ($h) { "H|" + [System.IO.Path]::GetFileName($p) }',
        '  if ($s) { "S|" + [System.IO.Path]::GetFileName($p) }',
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
            timeout: 10000 // 超过 10 秒放弃,不让界面卡死
        })
        // 聚合成 Map<名字, {hidden, system}>
        const out = new Map()
        for (const line of stdout.split(/\r?\n/)) {
            const t = line.trim()
            if (!t || t.length < 3 || t[1] !== '|') continue
            const kind = t[0]
            const name = t.slice(2)
            const rec = out.get(name) || { hidden: false, system: false }
            if (kind === 'H') rec.hidden = true
            else if (kind === 'S') rec.system = true
            out.set(name, rec)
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

// 删除到回收站(可恢复)
ipcMain.handle('trash', async (e, targetPath) => {
    // 盘符根和虚拟节点不是可删除的文件:交给回收站只会得到一句
    // "Failed to perform delete operation",不如直接拒绝说清楚。
    if (!targetPath || typeof targetPath !== 'string') {
        throw new Error('EINVAL: 路径无效')
    }
    if (/^[A-Za-z]:[\\/]?$/.test(targetPath) || targetPath === '::computer') {
        throw new Error('EINVAL: 不能删除盘符,请对盘里的具体文件或文件夹操作')
    }
    // shell.trashItem 是 Electron 的回收站接口,比 rm 安全
    await shell.trashItem(targetPath)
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
