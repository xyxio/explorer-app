// app 管理生命周期 => app.whenReady
// BrowserWindow 窗口 => const win = new BrowserWindow 
// ipcMain 主进程接收信息 => ipcMain.handle()
// shell 操作系统的命令行外壳
import {app,BrowserWindow,ipcMain,shell} from 'electron'
// node: 前缀表示这是node内置模块,不用去node_modules里找
import {join, dirname} from 'node:path' // join用于路径拼接,dirname具体到路径而不是文件名(即取上一级)
import { readdir } from 'node:fs/promises' // 异步读目录,调用后返回的是promise,能被await


// 注册服务(让函数绑定一个给别的进程调用的名字, 服务名,函数)
ipcMain.handle('read-dir',async (e,dirPath) =>{ // 首参数e是Electron自动给的事件对象参数,dirPath在调用时自己传入
    const entries = await readdir(dirPath,{withFileTypes:true}) // with带上,FileTypes表示文件类型
    // 圆括号包对象的箭头函数,直接返回对象
    // map将数组这种可迭代对象拆一层,首个参数为下层单位,然后map函数会把fn的return作为自己的return
    return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory(),
        fullPath: join(dirPath,entry.name),
    })).sort((a,b) => {
        if (a.isDirectory !== b.isDirectory) return a .isDirectory ? -1 : 1 // 类型不同时,-1则a在前,1则a在后,文件夹在前
        return a.name.localeCompare(b.name,'zh-CN')
    })
})

// 注册'上一级'服务
ipcMain.handle('parent-path',(e,dirPath) => {
    return dirname(dirPath)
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