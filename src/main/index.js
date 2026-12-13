// app 管理生命周期 => app.whenReady
// BrowserWindow 窗口 => const win = new BrowserWindow 
// ipcMain 主进程接收信息 => ipcMain.handle()
// shell 操作系统的命令行外壳
import {app,BrowserWindow,ipcMain,shell} from 'electron'
// node: 前缀表示这是node内置模块,不用去node_modules里找
// join用于路径拼接
// dirname具体到路径而不是文件名(即取上一级)
// extname 全称extraname,输个名字即可截取拓展名
import {join, dirname,extname} from 'node:path' 
import { readdir } from 'node:fs/promises' // 异步读目录,调用后返回的是promise,能被await
import { accessSync, constants } from 'node:fs' // 同步版本,用于盘符检查(一次判断是否存在,不需要异步)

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
ipcMain.handle('read-dir',async (e,dirPath) =>{ // 首参数e是Electron自动给的事件对象参数,dirPath在调用时自己传入
    const entries = await readdir(dirPath,{withFileTypes:true}) // with带上,FileTypes表示文件类型
    const items = await Promise.all(entries.map(async (entry) => {
        // Promise.all让每一个icon请求同时发出并等待最慢的icon请求完成,最终的Promise<map数组又被外层await解开>
        const isDirectory = entry.isDirectory()
        const fullPath = join(dirPath,entry.name)
        return {
            name: entry.name,
            isDirectory,
            fullPath,
            icon: await getIcon(fullPath,isDirectory)
        }
    }))
    return items.sort((a,b) => {
        if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1: 1
        return a.name.localeCompare(b.name,'zh-CN')
    })
    // 圆括号包对象的箭头函数,直接返回对象
})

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
        // 指定preload窗口的路径, 用__dirname找main,然后../找out
        webPreferences: {
            preload: join(__dirname,'../preload/index.js')
        }
    })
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

// app.whenReady => 返回Promise.resolve() => resolve函数将Promise状态从pending=>fulfilled => .then被执行 => .then内的createWindow函数被执行
app.whenReady().then(createWindow)