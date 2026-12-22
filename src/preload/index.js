// 
// IPC = Inter-Process Communication 进程间通信
// ipcMain 在主进程，ipcRenderer 在 preload
// Bridge用于跨进程边界挂东西 ,ipcRenderer 是渲染进程的'对讲机'
import {contextBridge,ipcRenderer,webUtils} from 'electron'

// ===== 拖出窗口 =====
// webUtils.startDrag 把鼠标挂上"OS 拖拽会话",其它程序(QQ/桌面/原生
// 资源管理器)从此收到真实文件引用(CF_HDROP)。
// 时序约定:渲染层用 mousedown/mousemove 自研模拟窗口内拖放(文件夹落点
// 高亮、松手转移);只有当光标到达窗口边缘、即将拖出时才调用这里 ——
// 调用时鼠标必须仍处于按下状态(官方要求 "must be called in a mousedown
// handler context"),调用后 OS 接管,窗口内的模拟拖拽立即停止。
// 图标用 sendSync 同步预取一次并缓存(调用点在 mousemove 处理器里,
// 不能 await)
const beginFileDrag = (files) => {
  try {
    if (!files || !files.length) return
    // 每次都向主进程要路径:主进程有自己的缓存,文件被删会自动重建 ——
    // 渲染层如果缓存路径,文件一旦消失 startDrag 就静默失败(实测踩过)
    const iconPath = ipcRenderer.sendSync('get-drag-icon-sync') || ''
    if (!iconPath) return
    webUtils.startDrag({ files, icon: iconPath })
  } catch (err) {
    console.warn('startDrag failed:', err)
  }
}

// 暴露到渲染进程的window对象(最大对象)上
contextBridge.exposeInMainWorld('api',{
    // 用法详解: window.api.readDir => 接收路径,用ipcRenderer.invoke转发给主进程,请求主进程注册的'read-dir服务' => 最终异步返回invoke的结果即Promise
    // 渲染进程调用暴露名时传 dirPath,preload转发给主进程的对应服务,第二个参数是传参
    // show: 三类隐藏文件各自是否显示 { hidden, system, dot }
    readDir: (dirPath, show) => ipcRenderer.invoke('read-dir',dirPath,show),
    getParentPath: (dirPath) => ipcRenderer.invoke('parent-path',dirPath), 
    openFile: (filePath) => ipcRenderer.invoke('open-file',filePath),
    // 启动时命令行带的路径(来自文件夹右键"用资源管理器打开")
    startupPath: () => ipcRenderer.invoke('startup-path'),
    // 当前是否管理员身份
    isElevated: () => ipcRenderer.invoke('is-elevated'),
    // 以管理员身份重启并自动重试删除:{ openPath, trashPaths }
    restartElevated: (opts) => ipcRenderer.invoke('restart-elevated', opts),
    // 提权重启后带过来的待删除列表(一次性的)
    startupTrash: () => ipcRenderer.invoke('startup-trash'),
    // 提权重启后带过来的待执行隐藏操作(一次性的):{ paths, hidden } 或 null
    startupHidden: () => ipcRenderer.invoke('startup-hidden'),
    // 枚举本机所有可用盘符,无参数
    listDrives: () => ipcRenderer.invoke('list-drives'),

    // ===== 文件操作 =====
    // 新建文件夹/文件,返回新路径
    mkdir: (parentPath, name) => ipcRenderer.invoke('mkdir', parentPath, name),
    createFile: (parentPath, name) => ipcRenderer.invoke('create-file', parentPath, name),
    // 重命名,返回新路径
    rename: (oldPath, newName) => ipcRenderer.invoke('rename', oldPath, newName),
    // 删除到回收站(可恢复)
    trash: (targetPath) => ipcRenderer.invoke('trash', targetPath),
    // 文件夹备注:读/写整张 { 文件夹完整路径: 备注文字 } 表
    notesRead: () => ipcRenderer.invoke('notes-read'),
    notesWrite: (notes) => ipcRenderer.invoke('notes-write', notes),
    // 复制/移动。sources 是路径数组, destDir 是目标目录
    // mode: 'copy' | 'move'    onConflict: 'skip' | 'overwrite' | 'rename'
    transfer: (sources, destDir, mode, onConflict) =>
        ipcRenderer.invoke('transfer', sources, destDir, mode, onConflict),
    // 判断路径是否存在
    pathExists: (targetPath) => ipcRenderer.invoke('path-exists', targetPath),
    // 添加/移除 Hidden 属性:{ paths, hidden }
    setHidden: (paths, hidden) => ipcRenderer.invoke('set-hidden', paths, hidden),
    // 预检一批路径删除/改隐藏属性是否需要管理员:{ trash, hidden }
    needsAdmin: (paths) => ipcRenderer.invoke('needs-admin', paths),
    // 批量递归统计文件夹大小:{ 路径: 字节数或 null(超时/读不了) }
    dirSizes: (paths) => ipcRenderer.invoke('dir-sizes', paths),
    // 后台预热文件夹大小(不等待结果,纯提前算)
    sizesPrewarm: (paths) => ipcRenderer.invoke('sizes-prewarm', paths),
    // 读文本文件给预览栏:{ text, truncated, size }
    readText: (targetPath) => ipcRenderer.invoke('read-text', targetPath),
    // 原生资源管理器:打开文件夹 / 定位并选中文件
    openInExplorer: (targetPath) => ipcRenderer.invoke('open-in-explorer', targetPath),
    revealInExplorer: (targetPath) => ipcRenderer.invoke('reveal-in-explorer', targetPath),
    // 启动系统级文件拖拽(把一组本机文件交给 OS,拖到哪由用户定)。
    // 只应在鼠标接近窗口边缘时调用一次 —— 详见 beginFileDrag 注释
    beginFileDrag: beginFileDrag,
    // 外部拖入的 File 对象 -> 真实磁盘路径(Electron 专属,浏览器没有)
    fileToPath: (file) => webUtils.getPathForFile(file),
    // 系统剪贴板读写(地址栏右键菜单用)。
    // 沙箱化 preload 里没有 clipboard 模块,走主进程 IPC
    clipboardReadText: () => ipcRenderer.invoke('clipboard-read'),
    clipboardWriteText: (text) => ipcRenderer.invoke('clipboard-write', text),

    // ===== 自定义排序方案 =====
    // 一个 json 一套方案,存在项目目录的 orders/ 下
    ordersList: () => ipcRenderer.invoke('orders-list'),
    ordersRead: (name) => ipcRenderer.invoke('orders-read', name),
    ordersWrite: (name, orders, groups, show) => ipcRenderer.invoke('orders-write', name, orders, groups, show),
    ordersDelete: (name) => ipcRenderer.invoke('orders-delete', name),
    ordersOpenDir: () => ipcRenderer.invoke('orders-open-dir')
})


