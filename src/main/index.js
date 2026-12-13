import {app,BrowserWindow,ipcMain} from 'electron'
import {join} from 'node:path'
import { readdir } from 'node:fs/promises'


ipcMain.handle('read-dir',async (event,dirPath) =>{
    const entries = await readdir(dirPath,{withFileTypes:true})
    return entries.map((entry) => ({
        name: entry.name,
        isDirectory: entry.isDirectory()
    }))
})

const createWindow = () => {
    const win = new BrowserWindow({
        width: 1000,
        height: 700,
        webPreferences: {
            preload: join(__dirname,'../preload/index.js')
        }
    })
    // 根据环境是生产or开发主进程
    if(process.env.ELECTRON_RENDERER_URL){
        win.loadURL(process.env.ELECTRON_RENDERER_URL)
    }else {
        win.loadFile(join(__dirname,'../renderer/index.html'))
    }
}

app.whenReady().then(createWindow)

