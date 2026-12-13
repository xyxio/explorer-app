import {contextBridge,ipcRenderer} from 'electron'

contextBridge.exposeInMainWorld('api',{
    readDir: (dirPath) => ipcRenderer.invoke('read-dir',dirPath)
})