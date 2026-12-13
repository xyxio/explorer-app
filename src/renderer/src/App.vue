<script setup>
import { ref, onMounted } from 'vue' // ref盒子使Vue可以自动追踪变化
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

// 返回上一级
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

    <!-- 第一层:盘符按钮条 -->
    <div class="drives">
      <button
        v-for="drive in drives"
        :key="drive.path"
        :class="{ active: currentPath === drive.path }"
        @click="loadDir(drive.path)"
      >
        {{ drive.name }}
      </button>
    </div>

    <!-- 下面是左右两栏:左边目录树,右边文件列表 -->
    <div class="body">
      <!-- 第二层:目录树。作用是递归,节点自己渲染自己 -->
      <div class="tree">
        <ul>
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
      </div>

      <!-- 第三层:文件列表 -->
      <div class="list">
        <p>当前路径:{{ currentPath }}</p>
        <button @click="goUp()" :disabled="isRoot()">上一级</button>
        <button @click="loadDir()">刷新</button>
        <span v-if="isLoading" class="loading">读取中…</span>
        <!-- 剪贴板里还有东西时提示一下,免得忘了自己复制过什么 -->
        <span v-if="clipboard.paths.length" class="clip-hint">
          已{{ clipboard.mode === 'move' ? '剪切' : '复制' }} {{ clipboard.paths.length }} 项,可右键粘贴
        </span>
        <p v-if="!isLoading && items.length === 0">当前文件夹是空的</p>
        <!-- 空白处右键 => 针对当前目录的操作;点空白 => 清空选中 -->
        <ul @click.self="selectedPath = ''" @contextmenu.self="onBlankContextMenu">
          <!-- 当selectedPath改变时,让li和自己对比,发现被选中的就是自己,得到类名 -->
          <li
            v-for="item in items"
            :key="item.fullPath"
            :class="{ selected: selectedPath === item.fullPath }"
            @click="selectItem(item)"
            @dblclick="openItem(item)"
            @contextmenu="onItemContextMenu($event, item)"
          >
            <img v-if="item.icon" :src="item.icon" width="16" height="16" class="icon" />
            <span v-else>{{ item.isDirectory ? '📁' : '📄' }}</span> {{ item.name }}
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
  --bg-hover: #f0f0f0;
  --bg-selected: #cfe3ff;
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
  color-scheme: light;
}

/* 系统是深色时自动换一套 */
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #1e1e1e;
    --bg-hover: #2d2d2d;
    --bg-selected: #094771;
    --text: #d4d4d4;
    --text-dim: #8a8a8a;
    --border: #3c3c3c;
    --btn-bg: #2d2d2d;
    --btn-text: #d4d4d4;
    --err-bg: #3a1d1d;
    --err-text: #f48771;
    --err-border: #5a2a2a;
    --danger-text: #ffffff;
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
/* 布局:盘符条在最上面,下面是左右两栏 */
.app {
  display: flex;
  flex-direction: column;
  height: 100vh;
}
.drives {
  padding: 4px;
  border-bottom: 1px solid var(--border);
}
.drives button {
  margin-right: 4px;
}
.drives button.active {
  background: var(--bg-selected);
}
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
ul {
  margin: 0;
  padding: 0;
}
li {
  list-style: none;
  cursor: pointer;
  user-select: none;
  padding: 4px 8px;
}
li .icon {
    vertical-align: middle;
    margin-right: 2px;
}
li:hover {
  background: var(--bg-hover);
}   
li.selected {
  background: var(--bg-selected);
}
li.selected:hover {
  background: var(--bg-selected);
}
/* 树的节点行:箭头和名字平分点击区域,互不干扰 */
.node {
  display: flex;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
}
.node .arrow {
  width: 12px;
  display: inline-block;
  color: var(--text-dim);
}
.node span.active {
  background: var(--bg-selected);
}
</style>
