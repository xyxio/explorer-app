<script setup>
import { ref, computed, onMounted, nextTick } from 'vue' // ref盒子使Vue可以自动追踪变化
import TreeNode from './TreeNode.vue' // 目录树节点组件
import Modal from './Modal.vue' // 通用模态框(替代原生 prompt/confirm,深色下不割裂)
import ContextMenu from './ContextMenu.vue' // 右键菜单

const items = ref([]) // 文件列表数组(readDir会读取文件夹下所有文件,用.name得到名字后V-for构造列表)
const currentPath = ref('D:\\DSH') // 当前路径
const selectedPath = ref('') // 用于表示选中态
const isRoot = () => currentPath.value.endsWith(':\\')

// ===== 错误与加载状态 =====
const errorMsg = ref('') // 当前要显示的红色错误条,空字符串表示没有错误
const isLoading = ref(false) // 是否正在读目录

// 把各种异常翻译成人能看懂的一句话
// 注意:Error 对象经 IPC 传回渲染进程后,自定义的 code 字段会丢失,
// 只剩 message 里的 'EPERM: ...' 这种前缀,所以错误码要从 message 里抠
const errorCodeOf = e => {
  if (e?.code) return e.code // 本地抛的错(没有过 IPC)直接有 code
  const m = String(e?.message || '')
  const hit = m.match(/\b(EACCES|EPERM|ENOENT|EBUSY|ENOTDIR|EISDIR|EINVAL|UNKNOWN)\b/)
  return hit ? hit[1] : ''
}

const explainError = (e, path) => {
  const code = errorCodeOf(e)
  if (code === 'EACCES' || code === 'EPERM') return `没有权限访问:${path}`
  if (code === 'ENOENT') return `路径不存在(可能已被删除或移动):${path}`
  if (code === 'EBUSY') return `目录被占用,暂时无法读取:${path}`
  if (code === 'ENOTDIR') return `这不是一个文件夹:${path}`
  if (code === 'EISDIR') return `这是一个文件夹,不是文件:${path}`
  return `读取失败:${path}(${e?.message || e})`
}

// 统一的"带错误处理的读目录",失败时返回 null 并设置错误条
const readDirSafe = async path => {
  try {
    return await window.api.readDir(path)
  } catch (e) {
    errorMsg.value = explainError(e, path)
    return null
  }
}

// ===== 目录树相关状态 =====
const drives = ref([]) // 本机所有盘符(树的最顶层),来自主进程 list-drives
const treeOf = ref({}) // 已展开节点的子项,键是目录完整路径。没展开的路径这里就没有记录
const expandedSet = ref(new Set()) // 记录哪些节点是展开的,用 Set 判断"在不在"比数组快

// 加载目录(target指的是完整路径)
const loadDir = async target => {
  if (target) currentPath.value = target // 如果用户点击了新路径(target),将'当前路径'的值更新为新路径(target)
  errorMsg.value = '' // 每次主动切换目录先清掉上一条错误
  isLoading.value = true
  try {
    const list = await readDirSafe(currentPath.value)
    items.value = list || [] // 读失败就清空列表,而不是留着上一个目录的内容骗人
    if (list) await revealPath(currentPath.value) // 读成功了才同步树;失败了树保持原样
  } finally {
    isLoading.value = false
  }
}

// 返回上一级。
// 界面上的"上一级"按钮已经去掉了(树里点父节点就能上去),这个函数保留着,
// 方便以后加键盘快捷键(比如 Backspace 或 Alt+↑)时直接复用。
const goUp = async () => {
  currentPath.value = await window.api.getParentPath(currentPath.value) // 将'当前路径'的值更新为返回上一级后的路径
  await loadDir() // 重新读列表 + 同步树
}

// 打开文件夹
const openItem = async item => {
  if (item.isDirectory)
    loadDir(item.fullPath) // 如果 点击文件夹 就 加载目录(用文件夹完整路径)
  else {
    const err = await window.api.openFile(item.fullPath) // 调用打开的同时接收可能返回的错误信息
    if (err) errorMsg.value = `打开失败:${item.name}(${err})` // 如果能接收到错误信息就报错
  }
}

// 保留选中态
const selectItem = item => {
  selectedPath.value = item.fullPath
}

// ===== 显示格式化 =====
// 字节数转成人看的单位:1536 => '1.5 KB'
// 用 1024 进制(Windows 资源管理器也这样显示),但单位写 KB/MB 而不是 KiB/MiB,
// 因为绝大多数用户习惯前者
const formatSize = bytes => {
  if (bytes === null || bytes === undefined) return '-'
  if (bytes < 1024) return bytes + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = bytes / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024
    i++
  }
  // 小于 10 保留一位小数(1.5 MB),否则取整(234 MB),避免数字太长挤占空间
  return (v < 10 ? v.toFixed(1) : Math.round(v)) + ' ' + units[i]
}

// 时间戳 => '2026-12-13 15:20'
const formatTime = ms => {
  if (!ms) return '-'
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 文件夹显示子项数量,文件显示大小
const sizeLabel = item => {
  if (item.isDirectory) {
    return item.childCount === null || item.childCount === undefined
      ? '-'
      : `${item.childCount} 项`
  }
  return formatSize(item.size)
}

// ===== 可拖拽的列宽 =====
// 名称列用 1fr 自适应剩余空间,大小/时间列用固定像素。
// 拖动"大小"和"修改时间"之间的边界时,这两列此消彼长、总宽不变 ——
// 这样拖列宽不会把名称列挤窄,和 Windows 资源管理器的行为一致。
const COL_MIN = { size: 60, time: 80 }
const COL_DEFAULT = { size: 90, time: 130 }
const COL_STORAGE_KEY = 'explorer.columnWidths'

// 从 localStorage 读上次的列宽。读不到或数据坏了就退回默认值
const loadColumnWidths = () => {
  try {
    const raw = localStorage.getItem(COL_STORAGE_KEY)
    if (!raw) return { ...COL_DEFAULT }
    const saved = JSON.parse(raw)
    const out = { ...COL_DEFAULT }
    for (const k of Object.keys(COL_DEFAULT)) {
      const v = Number(saved[k])
      // 必须校验:存进去的值可能被手改坏,或者旧版本格式不同
      if (Number.isFinite(v) && v >= COL_MIN[k]) out[k] = v
    }
    return out
  } catch {
    return { ...COL_DEFAULT }
  }
}

const columnWidths = ref(loadColumnWidths())

// 计算给 ul 的 grid-template-columns。名称列 1fr 吃掉剩余宽度
const columnStyle = computed(() => ({
  gridTemplateColumns: `1fr ${columnWidths.value.size}px ${columnWidths.value.time}px`
}))

// 正在拖的是哪条边界(null 表示没在拖)
// 目前只有一条边界:大小列和修改时间列之间
const dragColumn = ref(null)

const saveColumnWidths = () => {
  try {
    localStorage.setItem(COL_STORAGE_KEY, JSON.stringify(columnWidths.value))
  } catch {
    // 存不了就算了,不影响使用
  }
}

// 开始拖动"大小 | 修改时间"之间的边界。
// 用 pointer 事件而不是 mouse 事件:pointer 一套代码同时支持鼠标/触摸/手写笔
const startResize = e => {
  dragColumn.value = 'size-time'
  const startX = e.clientX
  const startSize = columnWidths.value.size
  const startTime = columnWidths.value.time
  const total = startSize + startTime
  // 拖动时给 body 加个类,让光标保持成 col-resize(鼠标移出手柄也不会变)
  document.body.classList.add('col-resizing')

  // 关键:pointerdown 时浏览器会把指针"隐式捕获"到当前元素上。
  // 手柄只有 10px 宽,鼠标一拖出去,pointermove 就全派发给手柄自己,
  // 而我们的监听挂在 window 上 —— 事件根本冒泡不上来,表现就是"拖不动"。
  // 显式捕获到 target 上并保证后续事件仍能冒泡到 window,是最稳的做法。
  const captureEl = e.currentTarget
  try {
    captureEl.setPointerCapture?.(e.pointerId)
  } catch {
    // 捕获失败不影响 mouse 兜底
  }

  const onMove = ev => {
    const delta = ev.clientX - startX
    // 先按拖动量算出想要的大小列宽度,再夹到合法区间
    // 上限是 total - COL_MIN.time,保证时间列不会被挤没
    const nextSize = Math.min(
      Math.max(startSize + delta, COL_MIN.size),
      total - COL_MIN.time
    )
    // 时间列吃掉剩下的部分 => 两列总宽恒定,名称列宽度不受影响
    columnWidths.value = { size: nextSize, time: total - nextSize }
  }
  const onUp = () => {
    dragColumn.value = null
    document.body.classList.remove('col-resizing')
    try {
      captureEl.releasePointerCapture?.(e.pointerId)
    } catch {
      // 已经释放过就算了
    }
    window.removeEventListener('pointermove', onMove, true)
    window.removeEventListener('pointerup', onUp, true)
    // 兜底事件也要一起摘掉,否则拖完还挂着监听
    window.removeEventListener('mousemove', onMove, true)
    window.removeEventListener('mouseup', onUp, true)
    saveColumnWidths()
  }
  // 监听挂在 window 上,并用捕获阶段(capture=true)监听:
  // 这样即使事件被手柄捕获、不冒泡,也能在 window 的捕获阶段拿到。
  // pointer 和 mouse 两套都监听:正常情况下浏览器会同时派发两者,
  // 但某些环境只有其中一套,双保险更稳。
  // onMove 是幂等的(每次都按 startX 算绝对位置),重复触发不会累积误差。
  window.addEventListener('pointermove', onMove, true)
  window.addEventListener('pointerup', onUp, true)
  window.addEventListener('mousemove', onMove, true)
  window.addEventListener('mouseup', onUp, true)
}

// ===== 路径输入框 =====
// 平时显示当前路径;点一下进入编辑态,可以手动输入或粘贴路径
const pathInput = ref('') // 编辑中的值
const pathEditing = ref(false) // 是否处于编辑态

// 进入编辑态:把当前路径填进去并选中
const pathInputEl = ref(null)
const startEditPath = async () => {
  pathInput.value = currentPath.value
  pathEditing.value = true
  // 等输入框渲染出来再聚焦并全选,方便直接覆盖输入
  await nextTick()
  if (pathInputEl.value) {
    pathInputEl.value.focus()
    pathInputEl.value.select()
  }
}

// 提交:尝试跳到输入的路径,失败就报错并退出编辑态
const commitPath = async () => {
  const target = pathInput.value.trim()
  pathEditing.value = false
  if (!target || target === currentPath.value) return
  // 用户可能输入不带盘符的相对路径,或者少打反斜杠,这里不做猜测,
  // 直接交给 read-dir 判断:能读就跳,不能读就报错
  const list = await readDirSafe(target)
  if (list === null) return // readDirSafe 已经写好错误提示
  currentPath.value = target
  items.value = list
  await revealPath(target)
}

// 取消编辑
const cancelEditPath = () => {
  pathEditing.value = false
  pathInput.value = currentPath.value
}

// ===== 目录树全展开/全折叠 =====
const treeBusy = ref(false) // 全展开可能读很多目录,期间禁用按钮

// 侧边栏是否收起(整栏隐藏,不是节点折叠)
// 收起后左侧只留一条窄边,点上面的箭头展开
const sidebarCollapsed = ref(false)
const toggleSidebar = () => {
  sidebarCollapsed.value = !sidebarCollapsed.value
}

// 全折叠:清空展开集合
const collapseAll = () => {
  expandedSet.value = new Set()
}

// 全展开:从盘符开始逐层读取所有目录
// 深度限制很关键:C 盘有几万个目录,无限制展开会让界面卡死几十秒
const MAX_EXPAND_DEPTH = 3
// 单次全展开最多读这么多个目录,超过就停下(防止误点造成长时间卡顿)
const MAX_EXPAND_NODES = 400
// 每批并发读多少个目录。一次全发出去会让主进程排队、界面卡住,
// 分批后每批之间让出一次事件循环,界面还能响应
const EXPAND_BATCH = 20

const expandAll = async () => {
  if (treeBusy.value) return
  treeBusy.value = true
  try {
    const nextSet = new Set(expandedSet.value)
    // 只展开当前所在的那块盘。展开所有盘(尤其 C 盘)动辄上万个目录,
    // 用户真正要看的是自己当前在的地方
    const currentDrive = drives.value.find(d => currentPath.value.startsWith(d.path))
    let level = currentDrive
      ? [{ path: currentDrive.path, depth: 0 }]
      : drives.value.map(d => ({ path: d.path, depth: 0 }))
    let visited = 0
    // 广度优先逐层展开
    while (level.length > 0 && visited < MAX_EXPAND_NODES) {
      const currentLevel = level
      level = []
      // 把这一层切成若干批,逐批处理
      for (let i = 0; i < currentLevel.length; i += EXPAND_BATCH) {
        if (visited >= MAX_EXPAND_NODES) break
        const batch = currentLevel.slice(i, i + EXPAND_BATCH)
        const results = await Promise.all(
          batch.map(async node => {
            if (visited >= MAX_EXPAND_NODES) return []
            visited++
            nextSet.add(node.path)
            if (!treeOf.value[node.path]) await loadChildren(node.path)
            if (node.depth + 1 >= MAX_EXPAND_DEPTH) return []
            return childrenOf(node.path).map(c => ({ path: c.path, depth: node.depth + 1 }))
          })
        )
        for (const r of results) level.push(...r)
        // 让出一次事件循环,让界面能刷新(否则整个展开期间界面完全冻结)
        await new Promise(r => setTimeout(r, 0))
        // 每批都更新一次展开集合,用户能看到树在逐批长出来
        expandedSet.value = new Set(nextSet)
      }
    }
    expandedSet.value = nextSet
    // 到达上限时提示一下,让用户知道不是卡住了而是主动停下
    if (visited >= MAX_EXPAND_NODES) {
      errorMsg.value = `已展开 ${visited} 个目录后停止(防止卡顿)。可以手动继续展开需要的部分。`
    }
  } finally {
    treeBusy.value = false
  }
}

// ===== 文件操作 =====
// 统一的操作错误翻译:主进程抛的错经 IPC 过来 code 会丢,只能从 message 抠
const explainOpError = (e, action) => {
  const code = errorCodeOf(e)
  if (code === 'EEXIST') return '同名文件或文件夹已存在'
  if (code === 'EACCES' || code === 'EPERM') return '没有权限执行这个操作'
  if (code === 'ENOENT') return '文件不存在,可能已被移动或删除'
  if (code === 'EBUSY') return '文件正被其它程序占用'
  if (code === 'ENOTEMPTY') return '文件夹不是空的'
  if (code === 'EINVAL') return String(e?.message || '').replace(/^EINVAL:\s*/, '')
  return `${action}失败:${e?.message || e}`
}

// 执行一个文件操作,失败时写进错误条,成功返回 true
const runOp = async (action, fn) => {
  try {
    const r = await fn()
    errorMsg.value = ''
    return r === undefined ? true : r
  } catch (e) {
    errorMsg.value = explainOpError(e, action)
    return false
  }
}

// ---- 右键菜单状态 ----
const menuShow = ref(false)
const menuPos = ref({ x: 0, y: 0 })
const menuTarget = ref(null) // 右键点中的项,null 表示点的是空白(针对当前目录)

// 当前目录的项(点空白时用)
const menuItems = ref([])

// 右键点到某一项
const onItemContextMenu = (e, item) => {
  e.preventDefault()
  e.stopPropagation()
  selectItem(item) // 右键同时选中,符合 Windows 习惯
  menuTarget.value = item
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    { key: 'open', label: item.isDirectory ? '打开' : '用默认程序打开' },
    { separator: true },
    { key: 'rename', label: '重命名' },
    { key: 'copy', label: '复制' },
    { key: 'cut', label: '剪切' },
    { separator: true },
    { key: 'trash', label: '删除(到回收站)', danger: true }
  ]
  menuShow.value = true
}

// 右键点到空白处 => 针对当前目录的操作
const onBlankContextMenu = (e) => {
  e.preventDefault()
  menuTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    { key: 'new-folder', label: '新建文件夹' },
    { key: 'new-file', label: '新建文件' },
    { separator: true },
    { key: 'paste', label: '粘贴', disabled: clipboard.value.paths.length === 0 },
    { separator: true },
    { key: 'refresh', label: '刷新' }
  ]
  menuShow.value = true
}

// 右键点到目录树的空白处 => 收起/展开整棵树
// 树的节点自己会 stopPropagation,所以这里只会收到空白处的右键
const onTreeBlankContextMenu = (e) => {
  e.preventDefault()
  menuTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  // 树里有任何一个节点是展开的,就把"收起"放在前面(此时收起更有用);
  // 全都收着的时候,把"展开"放在前面
  const hasExpanded = expandedSet.value.size > 0
  const collapse = { key: 'tree-collapse', label: '收起整个目录树' }
  const expand = { key: 'tree-expand', label: '展开整个目录树', disabled: treeBusy.value }
  menuItems.value = hasExpanded
    ? [collapse, expand]
    : [expand, collapse]
  menuShow.value = true
}

const onMenuSelect = (key) => {
  const item = menuTarget.value
  menuShow.value = false
  switch (key) {
    case 'open': return item.isDirectory ? loadDir(item.fullPath) : openItem(item)
    case 'rename': return askRename(item)
    case 'copy': return setClipboard([item.fullPath], 'copy')
    case 'cut': return setClipboard([item.fullPath], 'move')
    case 'trash': return askTrash([item.fullPath], item.name)
    case 'new-folder': return askCreate('folder')
    case 'new-file': return askCreate('file')
    case 'paste': return doPaste()
    case 'refresh': return loadDir()
    // 树的操作不针对某一项,所以不看 menuTarget
    case 'tree-collapse': return collapseAll()
    case 'tree-expand': return expandAll()
  }
}

// ---- 应用内剪贴板 ----
// 用应用内剪贴板而不是系统剪贴板:简单可靠,先把流程跑通。
// 代价是不能和系统资源管理器互相复制粘贴,以后可以再扩。
const clipboard = ref({ paths: [], mode: 'copy' }) // mode: 'copy' | 'move'

const setClipboard = (paths, mode) => {
  clipboard.value = { paths: [...paths], mode }
  errorMsg.value = ''
}

// ---- 模态框状态 ----
// 一个模态框组件复用三种用途:输入名字、确认删除、选择冲突处理
const modal = ref({
  show: false,
  kind: '', // 'input' | 'confirm' | 'conflict'
  title: '',
  message: '',
  defaultValue: null,
  confirmText: '确定',
  danger: false,
  // 回调:输入框返回用户填的值,确认框返回 true
  onConfirm: null
})

const closeModal = () => {
  modal.value = { ...modal.value, show: false }
}

const modalConfirm = (value) => {
  const cb = modal.value.onConfirm
  closeModal()
  if (cb) cb(value)
}

// 新建文件夹/文件
const askCreate = kind => {
  const isFolder = kind === 'folder'
  modal.value = {
    show: true,
    kind: 'input',
    title: isFolder ? '新建文件夹' : '新建文件',
    message: `位置:${currentPath.value}`,
    defaultValue: isFolder ? '新建文件夹' : '新建文件.txt',
    confirmText: '创建',
    danger: false,
    onConfirm: async name => {
      if (!name || !name.trim()) return
      const ok = await runOp('创建', () =>
        isFolder
          ? window.api.mkdir(currentPath.value, name)
          : window.api.createFile(currentPath.value, name)
      )
      if (ok) await refreshAfterChange()
    }
  }
}

// 重命名
const askRename = item => {
  modal.value = {
    show: true,
    kind: 'input',
    title: '重命名',
    message: item.name,
    defaultValue: item.name,
    confirmText: '重命名',
    danger: false,
    onConfirm: async newName => {
      if (!newName || !newName.trim() || newName === item.name) return
      const ok = await runOp('重命名', () => window.api.rename(item.fullPath, newName))
      if (ok) await refreshAfterChange()
    }
  }
}

// 删除到回收站
const askTrash = (paths, displayName) => {
  modal.value = {
    show: true,
    kind: 'confirm',
    title: '删除到回收站',
    message: `将删除「${displayName}」。\n删除后会进回收站,可以从回收站还原。`,
    defaultValue: null,
    confirmText: '删除',
    danger: true,
    onConfirm: async () => {
      let allOk = true
      for (const p of paths) {
        const ok = await runOp('删除', () => window.api.trash(p))
        if (!ok) allOk = false
      }
      if (allOk) await refreshAfterChange()
    }
  }
}

// 粘贴
const doPaste = async () => {
  const { paths, mode } = clipboard.value
  if (paths.length === 0) return

  // 先检查目标目录里有没有同名项,有就弹冲突对话框
  const names = paths.map(p => p.split(/[\\/]/).pop())
  let hasConflict = false
  for (const n of names) {
    const exists = await window.api.pathExists(currentPath.value + '\\' + n)
    if (exists) { hasConflict = true; break }
  }

  if (!hasConflict) {
    await doTransfer(paths, mode, 'skip')
    return
  }

  // 冲突对话框:三种选择,没有默认,必须明确选一个
  modal.value = {
    show: true,
    kind: 'conflict',
    title: '目标位置已有同名文件',
    message: `要粘贴的 ${paths.length} 个项目中有重名的。\n请选择处理方式:`,
    defaultValue: null,
    confirmText: '',
    danger: false,
    onConfirm: null
  }
}

// 冲突时用户选了某种策略
const onConflictChoice = async choice => {
  closeModal()
  await doTransfer(clipboard.value.paths, clipboard.value.mode, choice)
}

const doTransfer = async (paths, mode, onConflict) => {
  const r = await runOp(mode === 'move' ? '移动' : '复制', () =>
    window.api.transfer(paths, currentPath.value, mode, onConflict)
  )
  if (!r) return
  // 移动成功后清空剪贴板,避免重复移动
  if (mode === 'move') clipboard.value = { paths: [], mode: 'copy' }

  const parts = []
  if (r.done?.length) parts.push(`${mode === 'move' ? '移动' : '复制'} ${r.done.length} 项`)
  if (r.renamed?.length) parts.push(`重命名 ${r.renamed.length} 项`)
  if (r.skipped?.length) parts.push(`跳过 ${r.skipped.length} 项`)
  if (parts.length) errorMsg.value = parts.join(',')
  await refreshAfterChange()
}

// 文件变动后刷新列表和树(树里缓存了子项,必须清掉对应缓存)
const refreshAfterChange = async () => {
  treeOf.value = {} // 树缓存全部失效,下次展开重新读
  await loadDir()
}

// ===== 目录树逻辑 =====

// 一个路径是不是已经展开
const isExpanded = path => expandedSet.value.has(path)

// 一个路径的子项列表(取不到的说明还没加载过,返回空数组让界面显示成"无子项")
const childrenOf = path => treeOf.value[path] || []

// 读某个目录的子项,只保留文件夹(文件不出现在树里),并缓存起来
// 注意:readDir 返回的字段叫 fullPath,而树节点统一用 path(盘符也是 path),
// 所以在这里做一次归一化,后面的树代码只认 path
const loadChildren = async path => {
  const list = await readDirSafe(path)
  // 读不到(没权限/不存在)就当作没有子项,树照样能继续点,不抛错把整棵树带崩
  treeOf.value[path] = (list || [])
    .filter(item => item.isDirectory)
    .map(item => ({ name: item.name, path: item.fullPath }))
}

// 点展开/折叠箭头
const toggleNode = async path => {
  // Set 不是响应式的"增删即触发更新"类型,所以每次都要整份换新,否则界面不会刷新
  const next = new Set(expandedSet.value)
  if (next.has(path)) {
    next.delete(path) // 已展开 => 折叠
    expandedSet.value = next
    return
  }
  next.add(path) // 未展开 => 展开
  expandedSet.value = next
  // 懒加载:只有第一次展开才真的去读磁盘
  if (!treeOf.value[path]) await loadChildren(path)
}

// 点节点名字本身:进入这个目录(loadDir 会自动把树展开到它)
const openNode = node => {
  loadDir(node.path)
}

// 初始化:先拿盘符,再加载默认路径(loadDir 内部会顺带把树展开到该路径)
onMounted(async () => {
  try {
    drives.value = await window.api.listDrives()
  } catch (e) {
    errorMsg.value = '枚举盘符失败:' + (e?.message || e)
  }
  loadDir()
})

// 让树自动展开到指定路径(当前路径在树里要能看到),逐级往下补子项
const revealPath = async path => {
  // 从盘符根往下拆:'D:\\DSH\\a' => 依次展开 'D:\\'、'D:\\DSH'
  let cursor = path
  const chain = []
  while (true) {
    chain.unshift(cursor) // 插到队首,最后得到从根到目标的顺序
    const parent = await window.api.getParentPath(cursor)
    if (parent === cursor) break // 已经是盘符根,dirname 不再变化
    cursor = parent
  }
  const nextSet = new Set(expandedSet.value)
  for (const p of chain) {
    nextSet.add(p)
    if (!treeOf.value[p]) await loadChildren(p)
  }
  expandedSet.value = nextSet
}
</script>

<template>
  <div class="app">
    <!-- 错误条:有任何错误就横在最上面,带一个关闭按钮 -->
    <div v-if="errorMsg" class="error-bar">
      <span>⚠ {{ errorMsg }}</span>
      <button class="close" @click="errorMsg = ''">×</button>
    </div>

    <!-- 下面是左右两栏:左边目录树,右边文件列表 -->
    <!-- 注:原来的盘符按钮条已去掉。树的最顶层就是盘符,功能完全重合,
         留着只是占一行高度 -->
    <div class="body">
      <!-- 第二层:侧边栏(目录树)。可以整栏收起,收起后留一条窄边 -->
      <!-- 右键树空白处可以收起/展开整棵树(节点层面,不是整栏) -->
      <div class="tree" :class="{ collapsed: sidebarCollapsed }">
        <!-- 展开状态:顶部一条标题栏,右边是收起按钮 -->
        <div v-if="!sidebarCollapsed" class="tree-head">
          <span class="tree-title">目录树</span>
          <button class="tree-toggle" title="收起侧边栏" @click="toggleSidebar">‹</button>
        </div>

        <template v-if="!sidebarCollapsed">
          <ul class="tree-list" @contextmenu.self="onTreeBlankContextMenu">
            <li v-for="drive in drives" :key="drive.path">
              <TreeNode
                :node="drive"
                :depth="0"
                :current-path="currentPath"
                :is-expanded="isExpanded"
                :children-of="childrenOf"
                @toggle="toggleNode"
                @open="openNode"
              />
            </li>
          </ul>
          <!-- 节点之外的大片空白也要能右键 -->
          <div class="tree-blank" @contextmenu.prevent="onTreeBlankContextMenu"></div>
        </template>

        <!-- 收起状态:只剩一条窄边,上面一个展开按钮 -->
        <button
          v-else
          class="tree-expand-btn"
          title="展开侧边栏"
          @click="toggleSidebar"
        >
          ›
        </button>
      </div>

      <!-- 第三层:文件列表 -->
      <div class="list">
        <!-- 路径栏:平时显示路径,点一下变输入框,回车跳转 -->
        <div class="path-bar">
          <span class="path-label">路径</span>
          <input
            v-if="pathEditing"
            v-model="pathInput"
            class="path-input"
            type="text"
            @keydown.enter="commitPath"
            @keydown.esc="cancelEditPath"
            @blur="cancelEditPath"
            ref="pathInputEl"
            autofocus
          />
          <div v-else class="path-text" @click="startEditPath" title="点击编辑路径">
            {{ currentPath }}
          </div>
        </div>

        <div class="toolbar">
          <span v-if="isLoading" class="loading">读取中…</span>
          <!-- 剪贴板里还有东西时提示一下,免得忘了自己复制过什么 -->
          <span v-if="clipboard.paths.length" class="clip-hint">
            已{{ clipboard.mode === 'move' ? '剪切' : '复制' }} {{ clipboard.paths.length }} 项,可右键粘贴
          </span>
        </div>

        <p v-if="!isLoading && items.length === 0">当前文件夹是空的</p>
        <!-- 空白处右键 => 针对当前目录的操作;点空白 => 清空选中 -->
        <!-- 列宽由 columnStyle 动态给出,拖动列头之间的手柄即可调整 -->
        <ul
          class="file-list"
          :style="columnStyle"
          @click.self="selectedPath = ''"
          @contextmenu.self="onBlankContextMenu"
        >
          <!-- 列头:名称 / 大小 / 修改时间。
               名称列是 1fr 自适应,没有手柄;
               大小列和时间列之间有一条边界可以拖,两列此消彼长、总宽不变。
               手柄必须挂在 li 上、用绝对定位贴到列边界 ——
               挂在 .col-size 里面会和右对齐的文字重叠(线会压在"大小"两个字上)。 -->
          <li v-if="items.length" class="col-head">
            <span class="col-name">名称</span>
            <span class="col-size">
              大小
              <!-- 手柄放在大小列内部,但绝对定位到它的右边缘之外,
                   这样位置永远跟着列宽走,不用在外面算公式 -->
              <span
                class="col-resizer"
                :class="{ dragging: dragColumn === 'size-time' }"
                @pointerdown.prevent="startResize"
              ></span>
            </span>
            <span class="col-time">修改时间</span>
          </li>
          <!-- 当selectedPath改变时,让li和自己对比,发现被选中的就是自己,得到类名 -->
          <li
            v-for="item in items"
            :key="item.fullPath"
            :class="{ selected: selectedPath === item.fullPath }"
            @click="selectItem(item)"
            @dblclick="openItem(item)"
            @contextmenu="onItemContextMenu($event, item)"
          >
            <span class="col-name">
              <img v-if="item.icon" :src="item.icon" width="16" height="16" class="icon" />
              <span v-else class="icon-emoji">{{ item.isDirectory ? '📁' : '📄' }}</span>
              <span class="name-text">{{ item.name }}</span>
            </span>
            <span class="col-size">{{ sizeLabel(item) }}</span>
            <span class="col-time">{{ formatTime(item.mtime) }}</span>
          </li>
        </ul>
        <!-- 列表区域大片空白也要能右键,所以给 ul 加一个撑满高度的容器 -->
        <div class="blank-filler" @contextmenu.prevent="onBlankContextMenu"></div>
      </div>
    </div>

    <!-- 右键菜单:fixed 定位,不会被 overflow 裁掉 -->
    <ContextMenu
      :show="menuShow"
      :x="menuPos.x"
      :y="menuPos.y"
      :items="menuItems"
      @select="onMenuSelect"
      @close="menuShow = false"
    />

    <!-- 通用模态框:输入名字 / 确认删除 / 选择冲突处理 -->
    <Modal
      :show="modal.show"
      :title="modal.title"
      :message="modal.message"
      :default-value="modal.defaultValue"
      :confirm-text="modal.confirmText"
      :danger="modal.danger"
      @confirm="modalConfirm"
      @cancel="closeModal"
    >
      <!-- 冲突处理:插在模态框底部,三个选择 -->
      <template v-if="modal.kind === 'conflict'">
        <div class="conflict-choices">
          <button @click="onConflictChoice('rename')">全部自动重命名(安全)</button>
          <button @click="onConflictChoice('skip')">全部跳过</button>
          <button class="danger" @click="onConflictChoice('overwrite')">全部覆盖(会丢数据)</button>
          <button @click="closeModal">取消</button>
        </div>
      </template>
    </Modal>
  </div>
</template>

<style>
/* ===== 主题变量 =====
   注意这个 style 块没有 scoped,变量要定义在 :root 上,
   这样 TreeNode.vue 的 scoped 样式也能读到同一套变量。
   深色跟随系统设置,用 prefers-color-scheme 自动切换。 */
:root {
  /* 浅色(默认) */
  --bg: #ffffff;
  /* 悬停:极浅的灰,只是"鼠标经过"的提示 */
  --bg-hover: #f2f2f2;
  /* 选中:比悬停明显深一档的灰。
     不用蓝色 —— 蓝色(尤其 #cfe3ff 这类)和系统选中文字的高亮几乎一样,
     会让人误以为文字被选中了。灰色是桌面软件里最不容易误解的选中色。 */
  --bg-selected: #dcdcdc;
  --text: #1f1f1f;
  --text-dim: #888;
  --border: #ddd;
  --btn-bg: #f5f5f5;
  --btn-text: #1f1f1f;
  --err-bg: #fde8e8;
  --err-text: #a11;
  --err-border: #f5b5b5;
  /* 危险操作(删除/覆盖)的前景色,红底白字 */
  --danger-text: #ffffff;
  /* 树节点的展开三角。比 --text-dim 深一点,浅色背景上要看得清 */
  --arrow: #6b6b6b;
  /* 强调色:用于需要"变色提示"的地方(如路径栏悬停)。
     注意这不是背景色,不能和 --bg-selected 混用。 */
  --accent: #0a6ed1;
  color-scheme: light;
}

/* 系统是深色时自动换一套 */
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1e1e1e;
    /* 悬停:比背景亮一点点 */
    --bg-hover: #2d2d2d;
    /* 选中:比悬停再明显深一档的灰。
       不用 #094771 那种深蓝 —— 那是 VS Code 选中文字的颜色,会让人误解。 */
    --bg-selected: #3d3d3d;
    --text: #d4d4d4;
    --text-dim: #8a8a8a;
    --border: #3c3c3c;
    --btn-bg: #2d2d2d;
    --btn-text: #d4d4d4;
    --err-bg: #3a1d1d;
    --err-text: #f48771;
    --err-border: #5a2a2a;
    --danger-text: #ffffff;
    /* 深色背景上三角要亮一些才看得清 */
    --arrow: #b0b0b0;
    /* 深色下强调色要亮一些,否则在深底上看不见 */
    --accent: #4fa3f7;
    color-scheme: dark;
  }
}

/* 全局底色和文字色:让窗口本身不再是刺眼的白 */
html,
body {
  margin: 0;
  background: var(--bg);
  color: var(--text);
  font-family: "Microsoft YaHei UI", "Segoe UI", sans-serif;
  font-size: 14px;
  /* 整个应用默认不许选中文字。
     这是桌面软件不是网页:在树里按下鼠标往外拖,浏览器会在容器层产生选区,
     只在节点上设 user-select: none 挡不住这种跨元素的拖选。
     需要能选中的地方(输入框、路径)单独开回来,见下面 input/textarea 的规则。 */
  user-select: none;
  -webkit-user-select: none;
}

/* 输入框必须能选中,否则没法复制粘贴 */
input,
textarea {
  user-select: text;
  -webkit-user-select: text;
}

/* 按钮统一走变量,否则深色下系统默认按钮会是白底黑字 */
button {
  background: var(--btn-bg);
  color: var(--btn-text);
  border: 1px solid var(--border);
  border-radius: 3px;
  padding: 2px 10px;
  cursor: pointer;
}
button:hover:not(:disabled) {
  background: var(--bg-hover);
}
button:disabled {
  opacity: 0.5;
  cursor: default;
}

/* 滚动条也跟着主题走,否则深色下右侧会挂一条刺眼的浅灰条 */
::-webkit-scrollbar {
  width: 10px;
  height: 10px;
}
::-webkit-scrollbar-track {
  background: var(--bg);
}
::-webkit-scrollbar-thumb {
  background: var(--border);
  border-radius: 5px;
}
::-webkit-scrollbar-thumb:hover {
  background: var(--text-dim);
}
</style>

<style scoped>
/* 错误条:红色背景,横在最上面,不挡住内容 */
.error-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding: 6px 10px;
  background: var(--err-bg);
  color: var(--err-text);
  border-bottom: 1px solid var(--err-border);
  font-size: 13px;
}
.error-bar .close {
  border: none;
  background: transparent;
  color: var(--err-text);
  cursor: pointer;
  font-size: 16px;
  line-height: 1;
}
/* 读取中的提示,灰色小字 */
.loading {
  color: var(--text-dim);
  font-size: 13px;
}
/* 剪贴板提示 */
.clip-hint {
  margin-left: 8px;
  color: var(--text-dim);
  font-size: 12px;
}
/* 列表下方的空白填充区,让整个列表区域都能右键 */
.blank-filler {
  flex: 1;
  width: 100%;
  min-height: 80px;
}
/* 冲突处理按钮组 */
.conflict-choices {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-bottom: 4px;
}
.conflict-choices button {
  text-align: left;
  padding: 6px 10px;
}
.conflict-choices .danger {
  background: #c42b1c;
  border-color: #c42b1c;
  color: var(--danger-text);
}
/* 布局:错误条(可选)在最上面,下面是左右两栏 */
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
}
/* 盘符按钮条已去掉:树的最顶层就是盘符,功能完全重合 */
.body {
  display: flex;
  flex: 1;
  min-height: 0;
}
/* 目录树固定宽度,超出滚动 */
.tree {
  width: 260px;
  overflow: auto;
  border-right: 1px solid var(--border);
  flex-shrink: 0;
  /* 让树的空白区域撑满,右键点空白处能触发收起/展开菜单 */
  display: flex;
  flex-direction: column;
}
/* 收起后只留一条窄边,不占地方但还能点开 */
.tree.collapsed {
  width: 28px;
  overflow: hidden;
  align-items: center;
  padding-top: 6px;
}
/* 侧边栏顶部标题栏 */
.tree-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 6px 6px 4px 10px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.tree-title {
  font-size: 12px;
  color: var(--text-dim);
  user-select: none;
}
/* 收起按钮:小而低调,不抢注意力 */
.tree-toggle {
  padding: 0;
  width: 20px;
  height: 20px;
  line-height: 1;
  font-size: 15px;
  border-radius: 3px;
}
/* 收起后窄边上的展开按钮 */
.tree-expand-btn {
  padding: 0;
  width: 20px;
  height: 20px;
  line-height: 1;
  font-size: 15px;
  border-radius: 3px;
}
/* 树节点之外剩下的空白,用于接收右键 */
.tree-blank {
  flex: 1;
  min-height: 40px;
}
/* 文件列表占满剩余空间,超出滚动 */
.list {
  flex: 1;
  overflow: auto;
  padding: 0 8px;
  display: flex;
  flex-direction: column;
  /* 不让子元素被拉伸成整行宽(否则按钮会横贯整个窗口) */
  align-items: flex-start;
}
/* 列表本身要占满宽度,只有工具栏保持内容宽度 */
.list > ul {
  width: 100%;
}

/* ===== 路径栏 ===== */
.path-bar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin: 6px 0;
  padding: 4px 6px;
  box-sizing: border-box;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: var(--bg);
}
.path-label {
  color: var(--text-dim);
  font-size: 12px;
  flex-shrink: 0;
}
.path-text {
  flex: 1;
  cursor: text;
  padding: 2px 0;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  user-select: none;
}
.path-text:hover {
  /* 悬停时文字变色提示可点。
     这里不能用 --bg-selected —— 那是背景色,当文字色用会变成灰字看不清。
     单独用强调色。 */
  color: var(--accent);
}
.path-input {
  flex: 1;
  background: var(--bg);
  color: var(--text);
  border: none;
  outline: none;
  font-size: 14px;
  font-family: inherit;
}

/* ===== 工具栏 ===== */
.toolbar {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  margin-bottom: 6px;
}

/* ===== 文件列表的三列布局 ===== */
/* 用 grid 让名称/大小/时间对齐。
   grid-template-columns 不写死在这里 —— 由 :style="columnStyle" 动态给出,
   这样拖动列头手柄才能改变列宽。这里只兜一个默认值,防止 JS 没跑起来时布局塌掉。 */
.file-list li {
  display: grid;
  grid-template-columns: 1fr 90px 130px;
  gap: 8px;
  align-items: center;
}
.file-list .col-name {
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
  display: flex;
  align-items: center;
  min-width: 0;
}
/* 名字单独包一层,才能在 flex 里正确省略而不是把图标挤走 */
.file-list .name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.file-list .col-size {
  color: var(--text-dim);
  font-size: 12px;
  text-align: right;
  white-space: nowrap;
}
.file-list .col-time {
  color: var(--text-dim);
  font-size: 12px;
  white-space: nowrap;
}
/* 列头不可点、不参与选中 */
.file-list li.col-head {
  color: var(--text-dim);
  font-size: 12px;
  border-bottom: 1px solid var(--border);
  cursor: default;
  padding-bottom: 4px;
}
.file-list li.col-head:hover {
  background: transparent;
}
.file-list .col-head .col-size {
  text-align: right;
}
/* 图标和 emoji 统一占位,保证名字左对齐 */
.file-list .icon-emoji {
  display: inline-block;
  width: 16px;
  text-align: center;
  margin-right: 2px;
  font-size: 12px;
}
ul {
  margin: 0;
  padding: 0;
}
/* 这些规则只针对文件列表的行。
   树的 li 是纯结构容器(里面再包 TreeNode),不能给它加内边距和光标,
   否则每层缩进会额外多出 8px,而且鼠标在树里会变成手型。 */
.file-list li {
  list-style: none;
  cursor: pointer;
  user-select: none;
  padding: 4px 8px;
}
.file-list li .icon {
    vertical-align: middle;
    margin-right: 2px;
}
/* 树的顶层 ul/li 只做结构,不要列表符号、不要内边距 */
.tree-list,
.tree-list > li {
  list-style: none;
}

/* ===== 列宽拖拽手柄 ===== */
/* 手柄挂在 .col-size 里面,绝对定位到这一列的右边缘之外。
   这样它的位置永远跟着"大小列"的实际宽度走,不需要在外面用公式推算
   (推算过一次,因为 padding box / grid gap 的口径差 20px,对不上)。

   .col-size 是 text-align: right,文字贴着右边。
   手柄用 right: -13px 推到列外(负值 = 往右超出),正好落在
   大小列和时间列之间的间隙上,不会压住"大小"两个字。 */
.file-list li.col-head .col-size {
  /* 给绝对定位的手柄做基准 */
  position: relative;
}
.file-list .col-resizer {
  position: absolute;
  /* 往右推出列外,让手柄中心落在"大小列右边界"上。
     gap 是 8px,手柄宽 10px:
     right: -13px 会让手柄左边缘在列尾内 3px、右边缘探出 7px,
     视觉上线贴着"大小"的右边太紧、又蹭到"修改时间"。
     改成 -9px:手柄左边缘在列尾内 4px、右边缘探出 1px,
     线更靠近两列正中间,两边都留出空隙。 */
  right: -9px;
  top: 50%;
  transform: translateY(-50%);
  width: 10px;
  height: 20px; /* 比列头文字高一点,好点中 */
  cursor: col-resize;
  z-index: 2;
}
/* 分隔线常驻显示,鼠标移上去变成蓝色。
   之前只在 hover 时显形,结果界面上完全看不出哪里能拖 ——
   资源管理器是一直有一条浅色分隔线的,这样用户才知道边界在哪。
   颜色和透明度都调过:1px + 0.45 透明度在深色背景上实测几乎看不见,
   所以线宽给 1.5px、透明度 0.7,保证深浅主题下都能一眼看到边界。 */
.file-list .col-resizer::after {
  content: '';
  position: absolute;
  top: 2px;
  bottom: 2px;
  left: 50%;
  width: 1.5px;
  margin-left: -0.75px;
  background: var(--text-dim);
  opacity: 0.7;
  transition: background-color 0.1s ease, opacity 0.1s ease, width 0.1s ease;
}
/* 鼠标靠近或正在拖动时,分隔线变成强调色 */
.file-list .col-resizer:hover::after,
.file-list .col-resizer.dragging::after {
  background: var(--accent);
  opacity: 1;
  /* 悬停时线加粗一点,更好点中 */
  width: 2px;
  margin-left: -1px;
}
/* 拖动期间:整个窗口保持 col-resize 光标,并禁止选中文字。
   否则鼠标移出列头后光标会跳回箭头,手感很割裂。 */
body.col-resizing {
  cursor: col-resize !important;
  user-select: none !important;
}
body.col-resizing * {
  cursor: col-resize !important;
}
/* 文件列表的行悬停。
   注意这里必须排除树的 li —— 树节点自己也包在 li 里,
   如果全局给 li 上色,鼠标悬浮时整行都会被涂满,
   看起来像"高亮命中了整个盘符",而不是只包住名字。 */
.file-list li:hover {
  background: var(--bg-hover);
}
/* 选中态同理,只作用于文件列表 */
.file-list li.selected {
  background: var(--bg-selected);
}
.file-list li.selected:hover {
  background: var(--bg-selected);
}
/* 注意:树的 .node / .arrow 样式全部在 TreeNode.vue 的 scoped 块里。
   这里曾经也有一份旧的,会和组件里的冲突(比如 display 被覆盖成 flex,
   导致悬停高亮横贯整行)。已删除,不要在 App.vue 里重复定义。 */
</style>
