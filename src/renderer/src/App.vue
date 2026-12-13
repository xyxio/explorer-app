<script setup>
import { ref, onMounted } from 'vue' // ref盒子使Vue可以自动追踪变化
import TreeNode from './TreeNode.vue' // 目录树节点组件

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
        <p v-else-if="items.length === 0">当前文件夹是空的</p>
        <!-- @click.self点击自己身上的非冒泡触发 =>就是点空白后改变已选择路径为空进行清空  -->
        <ul @click.self="selectedPath = ''">
          <!-- 当selectedPath改变时,让li和自己对比,发现被选中的就是自己,得到类名 -->
          <li
            v-for="item in items"
            :key="item.fullPath"
            :class="{ selected: selectedPath === item.fullPath }"
            @click="selectItem(item)"
            @dblclick="openItem(item)"
          >
            <img v-if="item.icon" :src="item.icon" width="16" height="16" class="icon" />
            <span v-else>{{ item.isDirectory ? '📁' : '📄' }}</span> {{ item.name }}
          </li>
        </ul>
      </div>
    </div>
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
