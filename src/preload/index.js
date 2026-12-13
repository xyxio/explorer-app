// 
// IPC = Inter-Process Communication 进程间通信
// ipcMain 在主进程，ipcRenderer 在 preload
// Bridge用于跨进程边界挂东西 ,ipcRenderer 是渲染进程的'对讲机'
import {contextBridge,ipcRenderer} from 'electron'

// 暴露到渲染进程的window对象(最大对象)上
contextBridge.exposeInMainWorld('api',{
    // 用法详解: window.api.readDir => 接收路径,用ipcRenderer.invoke转发给主进程,请求主进程注册的'read-dir服务' => 最终异步返回invoke的结果即Promise
    // 渲染进程调用暴露名时传 dirPath,preload转发给主进程的对应服务,第二个参数是传参
    readDir: (dirPath) => ipcRenderer.invoke('read-dir',dirPath),
    getParentPath: (dirPath) => ipcRenderer.invoke('parent-path',dirPath), 
    openFile: (filePath) => ipcRenderer.invoke('open-file',filePath),
    // 枚举本机所有可用盘符,无参数
    listDrives: () => ipcRenderer.invoke('list-drives')
})


