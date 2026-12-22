<script setup>
import { ref, computed, watch, onMounted, onUnmounted, nextTick } from 'vue' // ref盒子使Vue可以自动追踪变化
import TreeNode from './TreeNode.vue' // 目录树节点组件
import Modal from './Modal.vue' // 通用模态框(替代原生 prompt/confirm,深色下不割裂)
import ContextMenu from './ContextMenu.vue' // 右键菜单

// "此电脑"是个虚拟目录,没有真实路径。
// 用一个不可能出现在文件系统里的标记当它的路径,判断时认这个标记。
// 界面上的表现:点它 -> 右侧列表列出所有盘符,双击盘符进去。
const COMPUTER = '::computer'
const isComputer = (p) => p === COMPUTER

const items = ref([]) // 文件列表数组(readDir会读取文件夹下所有文件,用.name得到名字后V-for构造列表)
// 默认停在"此电脑"(盘符列表)。启动时如果命令行带了路径(右键用资源管理器打开),
// onMounted 里会用那个路径覆盖它 —— 见 loadDir(startup || COMPUTER)
const currentPath = ref(COMPUTER) // 当前路径
// 选中的项。用 Set 而不是数组:框选时每一帧都要判断"这一项选没选中",
// Set 的 has 是 O(1),数组的 includes 是 O(n),几十项框选会明显卡顿。
// 用 fullPath 而不是 name 做键,重名文件也不会串。
const selectedPaths = ref(new Set())
const isRoot = () => currentPath.value.endsWith(':\\')

// ===== 错误与加载状态 =====
const errorMsg = ref('') // 当前要显示的红色错误条,空字符串表示没有错误
const isLoading = ref(false) // 是否正在读目录
// 当前进程是否管理员身份(重启提权后为 true)
const isAdmin = ref(false)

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

// ===== 隐藏文件显示开关 =====
// 三类隐藏项各自独立控制,默认都关(保持"只看到普通文件"的清爽视图)。
// 全局生效而不是按文件夹记:用户想"我现在要看看隐藏的东西",
// 这个意图和具体在哪个目录没关系。
const showFlags = ref({ hidden: false, system: false, dot: false })
// "修改时间"列的显示方式:绝对时间(2026-12-16 00:40)或 GitHub 风格的相对时间(3 天前)
const timeMode = ref('absolute') // 'absolute' | 'relative'
// "大小"列的显示方式:文件夹显示直接子项数量(项数)或递归统计的占用大小
const sizeMode = ref('count') // 'count' | 'bytes'
// 文件夹大小统计结果:{ 路径: 字节数或 null }。null = 超时/读不了,显示 '-'
const dirSizes = ref({})

// 统一的"带错误处理的读目录",失败时返回 null 并设置错误条
const readDirSafe = async path => {
  try {
    // 把三个开关一起传过去,由主进程按类别过滤
    return await window.api.readDir(path, {
      hidden: showFlags.value.hidden,
      system: showFlags.value.system,
      dot: showFlags.value.dot
    })
  } catch (e) {
    errorMsg.value = explainError(e, path)
    return null
  }
}

// 切换某一类隐藏项的显示,然后重读当前目录
const toggleShow = async (kind) => {
  showFlags.value = { ...showFlags.value, [kind]: !showFlags.value[kind] }
  // 开关状态跟着方案存,下次打开还是这个样子
  saveScheme()
  // 树里缓存的是过滤后的子项,开关变了要清掉重新读,否则树和列表对不上
  treeOf.value = {}
  await loadDir()
}

// ===== 排序 =====
// 排序方式现在只有 'custom' 一种 —— 自定义排序是这个应用的立身之本,
// 界面上不再提供切换(原来的"名称"按钮已去掉)。
// 保留 sortMode 而不写死:displayItems 里那条分支还在,
// 以后真要加别的排序方式,改这里的判断就行,不用再动列表渲染。
const sortMode = ref('custom')

// 排序数据存在项目目录 orders/ 下的 json 文件里,一个文件一套方案。
// 为什么不放浏览器的本地存储:那是跟着窗口用户目录走的,清缓存/换机器/重装就没了,
// 而且只能存一套。放项目目录里,备份项目就等于备份了排序,还能同时留多套。
//
// 方案数据结构:
//   { version, name,
//     orders: { "D:\\DSH": ["备份", "笔记软件", ...] },
//     groups: { "D:\\DSH": [ { id, name, color, items: [...] } ] },
//     show: { hidden, system, dot } }
// 键是文件夹完整路径,值是名字数组。存名字不存完整路径:更短、更好读,
// 文件夹整个改名/挪走时顺序虽然对不上,但不会串到别的目录去。
const schemeList = ref([]) // 所有可用方案名
const schemeName = ref('默认') // 当前用的方案名
const schemeOrders = ref({}) // 当前方案的 { 文件夹路径: [名字...] }
const schemeGroups = ref({}) // 当前方案的 { 文件夹路径: [{id,name,color,items}] }
// 文件夹备注:{ 文件夹完整路径: 备注文字 }。独立于排序方案,切换方案后备注还在
const notes = ref({})

// 当前文件夹的自定义顺序数组(没有就是空数组)
const currentOrder = computed(() => schemeOrders.value[currentPath.value] || [])
// 当前文件夹的分组数组
const currentGroups = computed(() => schemeGroups.value[currentPath.value] || [])

// 分组配色。建组时自动挑一个没被占用的,挑完了再循环。
// 挑色偏中高亮度:深色主题下要看得清,浅色主题下也不扎眼。
const GROUP_COLORS = ['#4a9eff', '#4ec9b0', '#d7a040', '#c586c0', '#e06c75', '#5fb3d4']

// 选一个当前文件夹还没用过的颜色
const pickGroupColor = () => {
  const used = new Set(currentGroups.value.map(g => g.color))
  const free = GROUP_COLORS.find(c => !used.has(c))
  return free || GROUP_COLORS[currentGroups.value.length % GROUP_COLORS.length]
}

// 保存当前方案到磁盘。写文件是异步的,这里不等结果 —— 排版操作要即时反馈,
// 等磁盘 IO 会让按钮卡一下。写失败由主进程抛错,界面上提示一下即可。
const saveScheme = async () => {
  try {
    // 同 newScheme:响应式代理不能直接过 IPC,先转成普通对象
    const orders = JSON.parse(JSON.stringify(schemeOrders.value || {}))
    const groups = JSON.parse(JSON.stringify(schemeGroups.value || {}))
    const show = { ...showFlags.value, timeMode: timeMode.value, sizeMode: sizeMode.value, previewMeta: { ...previewMeta.value } }
    await window.api.ordersWrite(schemeName.value, orders, groups, show)
  } catch (e) {
    errorMsg.value = `保存排序失败:${explainError(e)}`
  }
}

// 读一套方案进内存
const loadScheme = async (name) => {
  try {
    const data = await window.api.ordersRead(name)
    if (data === null) {
      // 文件不在了(被手动删了/改名了)。当成空方案,不报错
      schemeOrders.value = {}
      schemeGroups.value = {}
      timeMode.value = 'absolute'
      sizeMode.value = 'count'
      previewMeta.value = { note: true, size: false, time: false }
    } else {
      // 防御:值必须是字符串数组
      const clean = {}
      for (const [k, v] of Object.entries(data.orders || {})) {
        if (Array.isArray(v)) clean[k] = v.filter(x => typeof x === 'string')
      }
      schemeOrders.value = clean
      // 分组同样要防坏数据:必须是数组,每项要有 id/name/items
      const gclean = {}
      for (const [k, v] of Object.entries(data.groups || {})) {
        if (!Array.isArray(v)) continue
        const list = v
          .filter(g => g && typeof g === 'object' && typeof g.name === 'string')
          .map((g, i) => ({
            id: typeof g.id === 'string' ? g.id : `g${i}`,
            name: g.name,
            color: typeof g.color === 'string' ? g.color : GROUP_COLORS[i % GROUP_COLORS.length],
            items: Array.isArray(g.items) ? g.items.filter(x => typeof x === 'string') : [],
            collapsed: g.collapsed === true
          }))
        if (list.length) gclean[k] = list
      }
      schemeGroups.value = gclean
      // 显示开关:老方案文件没有这个字段,全部当 false(全隐藏)
      const sh = data.show && typeof data.show === 'object' ? data.show : {}
      showFlags.value = {
        hidden: sh.hidden === true,
        system: sh.system === true,
        dot: sh.dot === true
      }
      // 时间显示方式也随方案存(老方案没有这个字段 → 绝对时间)
      timeMode.value = sh.timeMode === 'relative' ? 'relative' : 'absolute'
      // 大小显示方式同理 → 项数
      sizeMode.value = sh.sizeMode === 'bytes' ? 'bytes' : 'count'
      // 预览栏元信息配置(老方案没有 → 默认只显示备注)
      const pm = sh.previewMeta && typeof sh.previewMeta === 'object' ? sh.previewMeta : {}
      previewMeta.value = { note: pm.note !== false, size: pm.size === true, time: pm.time === true }
    }
    schemeName.value = name
  } catch (e) {
    errorMsg.value = `读取排序方案失败:${explainError(e)}`
    schemeOrders.value = {}
    schemeGroups.value = {}
    showFlags.value = { hidden: false, system: false, dot: false }
    timeMode.value = 'absolute'
    sizeMode.value = 'count'
    previewMeta.value = { note: true, size: false, time: false }
    schemeName.value = name
  }
}

// 刷新方案列表。优先保持当前选中的方案,不存在了就用第一个
const refreshSchemes = async (prefer) => {
  try {
    const names = await window.api.ordersList()
    schemeList.value = names
    // 一个都没有时建一个"默认"空方案,免得界面上一片空白
    if (names.length === 0) {
      schemeList.value = ['默认']
      await window.api.ordersWrite('默认', {}, {}, {})
      await loadScheme('默认')
      return
    }
    const want = prefer || schemeName.value
    const pick = names.includes(want) ? want : names[0]
    await loadScheme(pick)
  } catch (e) {
    errorMsg.value = `读取排序方案列表失败:${explainError(e)}`
  }
}

// ===== 文件夹备注 =====
// 备注存在程序目录的 notes.json(和排序方案分开),切换方案后备注仍然在。
const loadNotes = async () => {
  try {
    const raw = await window.api.notesRead()
    const clean = {}
    if (raw && typeof raw === 'object') {
      for (const [k, v] of Object.entries(raw)) {
        if (typeof k === 'string' && k && typeof v === 'string' && v.trim()) clean[k] = v.trim()
      }
    }
    notes.value = clean
  } catch (e) {
    errorMsg.value = explainOpError(e, '读取备注')
  }
}

// 保存整张备注表:写成功才更新内存,写失败保留旧值并提示
const saveNotes = async (next) => {
  try {
    await window.api.notesWrite(next)
    notes.value = next
    errorMsg.value = ''
    return true
  } catch (e) {
    errorMsg.value = explainOpError(e, '保存备注')
    return false
  }
}

// 某个文件夹/文件的备注(没有就空串)
const noteOf = item => (item && typeof item.fullPath === 'string' ? notes.value[item.fullPath] || '' : '')

// 右键文件夹/文件 -> 备注:弹输入框,留空保存 = 清除备注
const editNote = item => {
  if (!item || typeof item.fullPath !== 'string') return
  const old = noteOf(item)
  askInput('备注', old, async (value) => {
    const text = (value || '').trim()
    const next = { ...notes.value }
    if (text) next[item.fullPath] = text
    else delete next[item.fullPath]
    await saveNotes(next)
  }, `备注会显示在「${item.name}」的名字旁边（留空保存可清除）`, (value) => {
    if ((value || '').trim().length > 500) return '备注最多 500 个字'
    return null
  })
}

// 切换方案。排序方式恒为自定义,所以这里只换数据。
const switchScheme = async (name) => {
  if (name !== schemeName.value) await loadScheme(name)
}

// 新建一套方案:输入名字,把当前方案的排序复制过去当起点
const newScheme = () => {
  askInput('输入新排序方案的名字(英文/中文/数字/空格/短横线，最多 40 字)', '', async (name) => {
    const n = (name || '').trim()
    if (!n) return
    // 前端先挡一次,主进程还会再校验
    if (!/^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5 -]{0,39}$/.test(n)) {
      errorMsg.value = '方案名只能用中英文、数字、空格、短横线,且不能以空格开头'
      return
    }
    if (schemeList.value.includes(n)) {
      errorMsg.value = `已经有叫"${n}"的方案了`
      return
    }
    try {
      // 复制当前方案,新方案从同一套顺序起步。
      // 必须用 JSON 深拷贝转成普通对象再发:schemeOrders 是 Vue 的响应式代理,
      // 直接塞进 IPC 会在结构化克隆那一步失败(代理对象不能跨进程传)。
      const plain = JSON.parse(JSON.stringify(schemeOrders.value || {}))
      const gplain = JSON.parse(JSON.stringify(schemeGroups.value || {}))
      await window.api.ordersWrite(n, plain, gplain, { ...showFlags.value, timeMode: timeMode.value, sizeMode: sizeMode.value, previewMeta: { ...previewMeta.value } })
      await refreshSchemes(n)
    } catch (e) {
      errorMsg.value = `新建方案失败:${explainError(e)}`
    }
  })
}

// 按名字删一套方案。删除入口只有右键方案按钮弹出的菜单 ——
// 工具栏上不再放"－"按钮,少一个容易误点的控件。
const deleteSchemeByName = (name) => {
  if (!name) return
  if (schemeList.value.length <= 1) {
    errorMsg.value = '至少要保留一套排序方案'
    return
  }
  askConfirm(`删除排序方案"${name}"？文件夹本身不会动,只是这套顺序记录没了。`, async () => {
    try {
      await window.api.ordersDelete(name)
      await refreshSchemes()
      await loadDir()
    } catch (e) {
      errorMsg.value = `删除方案失败:${explainError(e)}`
    }
  })
}

// 右键方案按钮:改名 + 删除。
// 菜单里内嵌输入框,和组名/颜色的做法一致 —— 不为一次改名开弹窗。
const schemeEditTarget = ref('')
const onSchemeContextMenu = (e, name) => {
  e.preventDefault()
  e.stopPropagation()
  schemeEditTarget.value = name
  menuTarget.value = null
  groupTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    {
      key: 'scheme-edit',
      form: {
        submitText: '改名',
        fields: [{ key: 'name', label: '方案名', value: name, placeholder: '中英文/数字/空格/短横线' }],
        validate: (v) => {
          const n = (v.name || '').trim()
          if (!n) return '方案名不能为空'
          if (!SCHEME_NAME_RE.test(n)) return '只能用中英文、数字、空格、短横线,不能以空格开头'
          if (n !== name && schemeList.value.includes(n)) return `已经有叫"${n}"的方案了`
          return null
        }
      }
    },
    { separator: true },
    {
      key: 'scheme-delete',
      label: '删除这个方案',
      note: schemeList.value.length <= 1 ? '至少保留一套' : '',
      disabled: schemeList.value.length <= 1,
      danger: true
    }
  ]
  menuShow.value = true
}

// 方案改名的合法字符集。和主进程那边的 SCHEME_RE 保持一致 ——
// 前端先挡一次,免得写文件时才报错
const SCHEME_NAME_RE = /^[\w\u4e00-\u9fa5][\w\u4e00-\u9fa5 \-]{0,39}$/

// 改方案名 = 用新名字写一份,再删掉旧的。
// 没有"重命名文件"的 IPC,用写+删两步实现,效果一样。
// 注意顺序:先写新的再删旧的 —— 反过来的话中途失败就把方案弄丢了。
const renameScheme = async (oldName, newName) => {
  if (oldName === newName) return
  try {
    const orders = JSON.parse(JSON.stringify(schemeOrders.value || {}))
    const groups = JSON.parse(JSON.stringify(schemeGroups.value || {}))
    await window.api.ordersWrite(newName, orders, groups, { ...showFlags.value, timeMode: timeMode.value, sizeMode: sizeMode.value, previewMeta: { ...previewMeta.value } })
    await window.api.ordersDelete(oldName)
    await refreshSchemes(newName)
    await loadDir()
  } catch (e) {
    errorMsg.value = `方案改名失败:${explainError(e)}`
  }
}

// 把同组的项拉到一起,让它们在列表里连续。
// 为什么要这一步:组的定义是"占一个排序位置",必须连续显示成一个框。
// 但顺序数据可能出现同组成员被别项隔开的情况 ——
// 比如先建了组,后来又单独把组里某一项挪出去过,或者手改过 json。
// 不聚拢的话,界面上会裂成两个同名的框,看着像出了 bug。
//
// 做法:保持"每个组第一次出现的位置"不变,把该组散落在后面的其他成员
// 拉到那个位置后面。散项的相对顺序不受影响。
// 带 groups 参数是为了让预览栏也能用:它算的是"另一个文件夹"的组。
const pullGroupsFor = (sorted, groups) => {
  if (!groups.length) return sorted
  const groupOfName = new Map()
  for (const g of groups) for (const n of g.items) groupOfName.set(n, g)

  const out = []
  const placed = new Set() // 已经安置过的组 id
  for (const it of sorted) {
    const g = groupOfName.get(it.name)
    if (!g) {
      out.push(it)
      continue
    }
    if (placed.has(g.id)) continue // 这个组的成员在前面已经统一放过了
    // 该组所有在列表里的成员,按原有相对顺序收进来
    for (const m of sorted) if (groupOfName.get(m.name)?.id === g.id) out.push(m)
    placed.add(g.id)
  }
  return out
}

// 当前文件夹的整理(用 currentGroups)
const pullGroupsTogether = (sorted) => pullGroupsFor(sorted, currentGroups.value)

// 真正展示给列表的数组。
// 名称模式:原样返回主进程给的顺序。
// 自定义模式:按记下的名字顺序重排;没记过的新项(新建的文件、刚拷进来的)
// 一律追加到末尾 —— 这样不会打乱已经排好的部分。
const displayItems = computed(() => {
  const list = items.value
  if (sortMode.value !== 'custom') return list
  const order = currentOrder.value
  if (order.length === 0) return list // 这个文件夹还没自定义过,就按默认顺序
  const rank = new Map()
  order.forEach((name, i) => rank.set(name, i))
  const sorted = [...list].sort((a, b) => {
    const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER
    if (ra !== rb) return ra - rb
    // 两个都没在自定义顺序里(都是新项):保持主进程给的相对顺序
    return 0
  })
  return pullGroupsTogether(sorted)
})

// 把当前展示顺序写进当前方案。
// 用在一个文件夹"还没排过"的时候:先落一份基线,
// 这样用户第一次按上移时,交换的是他正在看的那个顺序,而不是名称序。
// 排过的文件夹不会被覆盖 —— 覆盖过一次,表现为"自定义排序切走再切回就没了"。
const syncOrderFromDisplay = () => {
  const names = displayItems.value.map(x => x.name)
  if (names.length === 0) return
  schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: names }
  saveScheme()
}

// ===== 分组 =====
// 一组是一批项目共享同一个排序位置:它们在顺序数组里连续排列,
// 组在列表里显示成一个带颜色的框,框头是组名。
//
// 项目属于哪个组,靠名字查:
const groupOfName = computed(() => {
  const map = new Map()
  for (const g of currentGroups.value) for (const n of g.items) map.set(n, g)
  return map
})

// 某一项属于哪个组(没有就是 undefined)
const groupOf = (item) => groupOfName.value.get(item.name)

// 把扁平列表切成一串"渲染块",给模板用。
// 每块要么是一个组(连续的几项 + 组名 + 颜色),要么是单个散项。
// 为什么不在模板里直接判断"上一项是不是同组":模板里做这种状态记忆
// 很难写清楚,先算好再渲染更直白。
//
// 抽成带参数的函数而不是只算当前文件夹:预览栏也要用同一套逻辑,
// 它算的是"另一个文件夹"的块结构。两个地方共用一份,行为才不会跑偏。
const buildBlocks = (list, groups) => {
  const groupOfIt = (item) => {
    for (const g of groups) if (g.items.includes(item.name)) return g
    return undefined
  }
  const blocks = []
  let i = 0
  while (i < list.length) {
    const g = groupOfIt(list[i])
    if (!g) {
      blocks.push({ type: 'item', item: list[i] })
      i++
      continue
    }
    // 连续的同一组的项合成一块
    const items = []
    while (i < list.length && groupOfIt(list[i])?.id === g.id) {
      items.push(list[i])
      i++
    }
    blocks.push({ type: 'group', group: g, items })
  }
  return blocks
}

// 当前文件夹的块结构
const displayBlocks = computed(() => buildBlocks(displayItems.value, currentGroups.value))


// 写分组到当前方案并落盘
const setGroups = (list) => {
  schemeGroups.value = { ...schemeGroups.value, [currentPath.value]: list }
  saveScheme()
}

// 把选中的项归为一组。
// 位置取选中项在当前顺序里的最小下标 —— 组插到"最先出现的那项"的位置,
// 用户的直觉是"我框中的那块地方变成一个组",不是跳到列表末尾去。
const makeGroup = (name) => {
  const picked = selectedItems.value
  if (picked.length === 0) return null
  const n = (name || '').trim()
  if (!n) return null
  // 重名组在界面上分不清,直接拒绝(输入框校验之外再兜一次)
  if (currentGroups.value.some(g => g.name === n)) return null

  // 排序基线先落一份,否则后面算位置时 currentOrder 是空的
  if (currentOrder.value.length === 0) syncOrderFromDisplay()

  const names = picked.map(x => x.name)
  // 新项(建档后才新建的文件等)不在顺序数组里 —— 必须先按当前显示顺序
  // 补进去,否则下面 inOrder = order.filter(选中的名字) 会把它们漏掉,
  // 表现为"选了一堆,但组里只有几个"
  let order = currentOrder.value.slice()
  const missing = names.filter(nm => !order.includes(nm))
  if (missing.length) {
    const displayNames = displayItems.value.map(x => x.name)
    for (const nm of displayNames) if (missing.includes(nm) && !order.includes(nm)) order.push(nm)
    for (const nm of names) if (!order.includes(nm)) order.push(nm)
  }
  // 找到选中项里在顺序中最靠前的那个下标
  let pos = order.length
  for (const nm of names) {
    const i = order.indexOf(nm)
    if (i >= 0 && i < pos) pos = i
  }

  // 把这些名字从原位置摘掉,再整体插到 pos 处 —— 组内保持原有的相对顺序
  const rest = order.filter(x => !names.includes(x))
  const inOrder = order.filter(x => names.includes(x))
  const insertAt = Math.min(pos, rest.length)
  rest.splice(insertAt, 0, ...inOrder)

  // 新组:同一批名字不能同时属于两个组,先把它从旧组里摘掉
  const cleaned = currentGroups.value.map(g => ({
    ...g,
    items: g.items.filter(x => !names.includes(x))
  })).filter(g => g.items.length > 0)

  const group = {
    id: `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
    name: n,
    color: pickGroupColor(),
    items: inOrder
  }

  schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: rest }
  setGroups([...cleaned, group])
  return group
}

// ===== 组成员增删 =====

// 把选中的项加进一个已有的组。
// 新成员追加到组末尾,组整体位置不变 ——
// 用户的心智是"这几项现在归属这个组",不是"组要挪位置"。
const addToGroup = (targetGroup) => {
  const picked = selectedItems.value
  if (picked.length === 0 || !targetGroup) return
  const names = picked.map(x => x.name)
  if (currentOrder.value.length === 0) syncOrderFromDisplay()

  // 已经在目标组里的不用重复加;同时在别的组里的要先摘出来
  const alreadyIn = new Set(targetGroup.items)
  const toAdd = names.filter(n => !alreadyIn.has(n))
  if (toAdd.length === 0) return

  // 其它组里如果有这些名字,先摘掉(一个名字不能同时属于两个组)
  let groups = currentGroups.value.map(g =>
    g.id === targetGroup.id ? g : { ...g, items: g.items.filter(x => !toAdd.includes(x)) }
  ).filter(g => g.items.length > 0)

  // 目标组:在末尾追加上新成员
  groups = groups.map(g =>
    g.id === targetGroup.id ? { ...g, items: [...g.items, ...toAdd] } : g
  )

  // 顺序数组也要把新成员挪到组末尾,否则它们会散在别处 ——
  // 组必须连续,这是"组占一个排序位置"的实现方式
  const order = currentOrder.value.slice()
  const g = groups.find(x => x.id === targetGroup.id)
  const rest = order.filter(n => !g.items.includes(n))
  const membersInOrder = order.filter(n => g.items.includes(n))
  // 组在顺序里的第一个位置
  const firstIdx = order.findIndex(n => g.items.includes(n))
  const beforeG = firstIdx < 0 ? rest.length : order.slice(0, firstIdx).filter(n => !g.items.includes(n)).length
  rest.splice(beforeG, 0, ...membersInOrder)

  schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: rest }
  setGroups(groups)
}

// 把某一项从组里移出来,留在原位变成普通项。
// 顺序数组不动 —— 它原来就在那个位置,只是不再属于组了。
const removeFromGroup = (group, item) => {
  if (!group || !item) return
  const groups = currentGroups.value
    .map(g => (g.id === group.id ? { ...g, items: g.items.filter(n => n !== item.name) } : g))
    // 组里最后一项被移走后,这个组就空了,直接删掉
    .filter(g => g.items.length > 0)
  setGroups(groups)
}

// 解散一个组:组成员留在原地,只是不再归组

const ungroup = (group) => {
  setGroups(currentGroups.value.filter(g => g.id !== group.id))
}

// 16 进制颜色校验。接受 #rgb / #rrggbb,大小写都行
const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

// 进了某个文件夹,如果它还没有自定义顺序,就把当前顺序记下来当基线
const ensureOrderBaseline = () => {
  if (currentOrder.value.length > 0) return
  syncOrderFromDisplay()
}

// ===== 排列模式 =====
// 进入后可以按住文件拖动改变位置,松手插入。
// 拖拽手柄:每个文件项/组头右边有一个小抓手(⋮⋮)。
// 按住它拖才调整顺序 —— 不靠"模式开关"区分,靠"按在哪"区分:
// 普通点击行是选中/打开,按在手柄上才是拖。这样不用记"先进入排列模式"。
//
// 拖动的是什么:
//   - 散项           -> 拖它自己
//   - 组成员/组头    -> 拖整个组(整组一起动,组不能拆开)
// 拖到哪:
//   - 散项可以插到列表任意位置(但插不进组内部,那段是组的私有区间)
//   - 组成员只能插到同一组内部的其他位置

// 当前正在拖的东西:
//   - 'group': 整组(组头手柄)
//   - 'member': 组内某个成员(组内行手柄,只能在该组内换位)
//   - 'item': 散项
const dragPayload = ref(null)
// 插入线的位置:在哪个块前面插入。null 表示不在拖动
const dropIndex = ref(null)
// 组内拖拽的落点:{ groupId, index }(index 是插到组内第几个可见成员之前)
const memberDrop = ref(null)

// ===== 拖文件:窗口内落到文件夹 + 出窗口交给系统(像原生资源管理器) =====
// 不用 HTML5 draggable —— startDrag(OS 会话)一旦启动,窗口内的
// dragover/drop 全部失效,两者抢鼠标。改为和排序手柄同一套 mousedown
// 模拟:按下记录起点,移动超 4px 进入拖拽;拖动中命中文件夹行就高亮,
// 松手转移(同盘=移动,跨盘=复制);光标到达窗口边缘(24px 内)时
// 调 beginFileDrag 启动 OS 会话 —— 鼠标还按着,合法;出界后 QQ/桌面
// 收到真实文件引用,窗口内的模拟拖拽随 OS 接管自动停止。
// 虚拟节点(此电脑/盘符)不可拖。
const DRAG_EXIT_ZONE = 24

// 模拟拖拽状态:{ item, paths, startX, startY, moved }
const simDrag = ref(null)
// 当前悬停的文件夹落点(完整路径);'' = 没有落点
const dropTargetPath = ref('')
// 外部拖入(从别的程序拖文件进来):dragover 里标记
const externalDragging = ref(false)

// 取父目录(与 Node path.dirname 行为一致,只用于本文件内部比较)
const dirname = p => {
  const idx = Math.max(p.lastIndexOf('\\'), p.lastIndexOf('/'))
  return idx > 0 ? p.slice(0, idx) : p
}

const isVirtualDragItem = item => !item
  || (item.isDirectory && isDrivePath(item.fullPath))
  || isComputer(item.fullPath)

// 收集本次拖拽要带走的路径:多选时整批一起,单选就是自己。
// 拖哪行就把哪行(含它所在的选中集)带上,和原生资源管理器一致
const collectDragPaths = (item) => {
  if (!item) return []
  if (selectedPaths.value.has(item.fullPath)) {
    const list = displayItems.value.filter(x => selectedPaths.value.has(x.fullPath))
    return list.map(x => x.fullPath)
  }
  // 拖的行不在选中集里:原生行为是把选中变成它自己
  selectItem(item, { button: 0, ctrlKey: false, metaKey: false, shiftKey: false })
  return [item.fullPath]
}

// 按下文件行:记录候选(还不知道是单击、框选还是拖拽)
// 单击/双击的选中逻辑在 click/dblclick 里,这里只记起点
const onRowMouseDown = (e, item) => {
  if (e.button !== 0) return
  if (isVirtualDragItem(item)) return
  simDrag.value = { paths: null, startX: e.clientX, startY: e.clientY, moved: false, item }
}

// 移动中:进入拖拽状态后持续更新落点;接近窗口边缘则启动 OS 会话
const onSimDragMove = (e) => {
  const sd = simDrag.value
  if (!sd) return
  if (!sd.moved) {
    if (Math.abs(e.clientX - sd.startX) < 4 && Math.abs(e.clientY - sd.startY) < 4) return
    // 判定为拖拽:收集路径(整批选中集)
    sd.paths = collectDragPaths(sd.item)
    sd.moved = true
  }
  e.preventDefault()
  // 接近窗口边缘:把拖拽升级成 OS 会话(文件交给系统,QQ/桌面可收)
  const x = e.clientX, y = e.clientY
  const w = window.innerWidth, h = window.innerHeight
  const nearEdge = x <= DRAG_EXIT_ZONE || x >= w - DRAG_EXIT_ZONE
    || y <= DRAG_EXIT_ZONE || y >= h - DRAG_EXIT_ZONE
  if (nearEdge) {
    simDrag.value = null
    dropTargetPath.value = ''
    window.api.beginFileDrag(sd.paths)
    return
  }
  // 窗口内:更新文件夹落点(命中文件夹行才高亮)
  dropTargetPath.value = dropFolderAt(x, y)
}

// 光标处的文件夹行(不含正在拖的文件自己/自己的子孙)
const dropFolderAt = (x, y) => {
  const el = document.elementFromPoint(x, y)
  if (!el) return ''
  const row = el.closest('.file-list li[data-path], .group-items .row[data-path]')
  const path = row?.getAttribute('data-path') || ''
  if (!path) return ''
  return dragPathsSelfCheck(path) ? path : ''
}

// path 必须是文件夹、不是拖拽源自己/自己的子孙
const dragPathsSelfCheck = (path) => {
  const sd = simDrag.value
  if (!sd?.paths?.length) return false
  const it = displayItems.value.find(x => x.fullPath === path)
  if (!it?.isDirectory || isDrivePath(path) || isComputer(path)) return false
  const src = sd.paths[0]
  if (path === src || path.startsWith(src + '\\')) return false
  return true
}

// 松手:窗口内落点转移;无落点 = 取消(不改文件系统)
const onSimDragUp = async () => {
  const sd = simDrag.value
  simDrag.value = null
  const target = dropTargetPath.value
  dropTargetPath.value = ''
  if (!sd?.moved || !sd.paths?.length || !target) return
  await dropIntoFolder(sd.paths, target)
}

// 文件夹行的落点高亮:内部模拟拖拽由 dropTargetPath 驱动;
// 外部拖入(没有 mousedown 起点)仍走浏览器 dragover
const onRowDragOver = (e, item) => {
  if (simDrag.value) return
  if (!item?.isDirectory || isDrivePath(item.fullPath) || isComputer(item.fullPath)) return
  const types = Array.from(e.dataTransfer?.types || [])
  if (!types.includes('Files')) return
  e.preventDefault()
  if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  dropTargetPath.value = item.fullPath
}

const onRowDragLeave = (e, item) => {
  if (dropTargetPath.value === item?.fullPath) dropTargetPath.value = ''
}

// 行上松手(外部拖入):File 对象 -> 真实路径 -> 转移进文件夹
// (同盘=移动,跨盘=复制;拿不到真实路径时退回"进入该文件夹")
const onRowDrop = async (e, item) => {
  if (!item?.isDirectory || isDrivePath(item.fullPath) || isComputer(item.fullPath)) return
  e.preventDefault()
  const target = item.fullPath
  dropTargetPath.value = ''
  externalDragging.value = false
  const files = Array.from(e.dataTransfer?.files || [])
  const paths = files.map(f => window.api.fileToPath(f)).filter(Boolean)
  if (paths.length) {
    await dropIntoFolder(paths, target)
  } else {
    await loadDir(target)
  }
}

// 内部拖拽落进文件夹:同盘=移动,跨盘=复制(原生规则)。
// 冲突沿用粘贴的对话框:有同名就问用户
const dropIntoFolder = async (paths, targetDir) => {
  // 剔除"从目标文件夹里往外拖再拖回来"的无意义操作
  const real = paths.filter(p => dirname(p) !== targetDir && p !== targetDir)
  if (!real.length) return
  let mode = 'move'
  try {
    const driveOf = p => (p.match(/^[a-zA-Z]:/) || [''])[0].toLowerCase()
    if (driveOf(real[0]) !== driveOf(targetDir)) mode = 'copy'
  } catch { mode = 'move' }
  // 检查同名冲突(和 doPaste 一样)
  const names = real.map(p => p.split(/[\\/]/).pop())
  let hasConflict = false
  for (const n of names) {
    if (await window.api.pathExists(targetDir + '\\' + n)) { hasConflict = true; break }
  }
  const onConflict = hasConflict ? 'rename' : 'skip'
  const r = await runOp(mode === 'move' ? '移动' : '复制', () =>
    window.api.transfer(real, targetDir, mode, onConflict)
  )
  if (!r) return
  const parts = []
  if (r.done?.length) parts.push(`${mode === 'move' ? '移动' : '复制'} ${r.done.length} 项`)
  if (r.renamed?.length) parts.push(`重命名 ${r.renamed.length} 项`)
  if (r.skipped?.length) parts.push(`跳过 ${r.skipped.length} 项`)
  if (parts.length) errorMsg.value = parts.join(',')
  await refreshAfterChange()
}

// 拖入防护 + 外部拖入识别:Electron 默认会把"拖进窗口的文件"当导航
// 目标,不拦的话从别的窗口拖文件进来会整页跳到那个文件。
// dragover 统一 preventDefault(允许 drop,同时挡掉导航),
// 并记录"外部正在拖入"供落点高亮用;drop 吃掉默认行为
const onWindowDragOver = (e) => {
  e.preventDefault()
  if (e.dataTransfer) {
    const types = Array.from(e.dataTransfer.types || [])
    if (types.includes('Files')) {
      externalDragging.value = true
      e.dataTransfer.dropEffect = 'copy'
    }
  }
}
// 鼠标带着外部拖拽离开窗口(relatedTarget 为空 = 窗口外),落点清掉
const onWindowDragLeave = (e) => {
  if (!e.relatedTarget) {
    dropTargetPath.value = ''
    externalDragging.value = false
  }
}
const onWindowDrop = (e) => {
  e.preventDefault()
  externalDragging.value = false
  dropTargetPath.value = ''
}

// 按下成员/散项手柄:开始拖
const onHandleDragStart = (e, item) => {
  e.preventDefault()
  const g = groupOf(item)
  if (g) {
    // 组内的行:只改组内顺序,不整组移动(整组要从组头横幅的手柄拖)
    dragPayload.value = { type: 'member', name: item.name, groupId: g.id }
  } else {
    dragPayload.value = { type: 'item', name: item.name }
  }
  // 记下起点,真正的拖动判定在 document 的 mousemove 里做
  dragStart.value = { x: e.clientX, y: e.clientY, moved: false }
}

// 按下组头横幅的手柄:拖整个组
// 折叠/展开组:点击组头的折叠按钮。状态存在组的定义里(collapsed 字段),
// 随方案保存 —— 重启后保持。折叠只是把成员行藏起来,组块还在,
// 整组拖动/右键菜单/大小统计都不受影响
const toggleGroupCollapsed = (group) => {
  if (!group) return
  setGroups(currentGroups.value.map(x => (x.id === group.id ? { ...x, collapsed: !x.collapsed } : x)))
}

const onGroupHeadDragStart = (e, group) => {
  e.preventDefault()
  dragPayload.value = { type: 'group', groupId: group.id, groupName: group.name }
  dragStart.value = { x: e.clientX, y: e.clientY, moved: false }
}

// 组内所有成员行(只取当前可见的 DOM 行,顺序和显示一致)
const memberRowsOf = (groupId) => {
  const bi = displayBlocks.value.findIndex(b => b.type === 'group' && b.group.id === groupId)
  if (bi < 0) return []
  const box = blockEls[bi]
  return box ? Array.from(box.querySelectorAll('.group-items > .row')) : []
}

// 组内落点:鼠标在组内第几个成员的中线上方 -> 插到它前面
const calcMemberDropIndex = (groupId, clientY) => {
  const rows = memberRowsOf(groupId)
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i].getBoundingClientRect()
    if (clientY < r.top + r.height / 2) return i
  }
  return rows.length
}

// 松手:把成员挪到组内新位置。只改组内成员的先后,组整体位置不变。
const dropMemberAt = (groupId, insertIdx) => {
  const from = dragPayload.value
  if (!from || from.type !== 'member' || from.groupId !== groupId) return
  const g = currentGroups.value.find(x => x.id === groupId)
  if (!g) return
  const order = currentOrder.value.slice()
  // 顺序数组里缺的成员(新建项等)按当前显示顺序补上,避免算丢
  const missing = g.items.filter(n => !order.includes(n))
  if (missing.length) {
    const displayNames = displayItems.value.map(x => x.name)
    for (const nm of displayNames) if (missing.includes(nm) && !order.includes(nm)) order.push(nm)
    for (const nm of g.items) if (!order.includes(nm)) order.push(nm)
  }
  const members = order.filter(n => g.items.includes(n))
  const curIdx = members.indexOf(from.name)
  if (curIdx < 0) return
  // 落点是"组内第几个可见成员之前"(被隐藏开关藏起来的成员不参与 DOM 测量)
  const vis = displayItems.value.filter(x => g.items.includes(x.name)).map(x => x.name)
  let targetIdx
  if (insertIdx <= 0) targetIdx = 0
  else if (insertIdx >= vis.length) targetIdx = members.length
  else targetIdx = members.indexOf(vis[insertIdx])
  if (targetIdx < 0) targetIdx = members.length
  // 插到自己前后 = 没变化
  if (targetIdx === curIdx || targetIdx === curIdx + 1) return
  if (targetIdx > curIdx) targetIdx -= 1
  const nextMembers = members.slice()
  nextMembers.splice(curIdx, 1)
  nextMembers.splice(Math.max(0, Math.min(targetIdx, nextMembers.length)), 0, from.name)
  // 把整组(连续)放回顺序数组里的原位置
  const firstIdx = order.findIndex(n => g.items.includes(n))
  const beforeCount = firstIdx < 0 ? 0 : order.slice(0, firstIdx).filter(n => !g.items.includes(n)).length
  const rest = order.filter(n => !g.items.includes(n))
  rest.splice(Math.max(0, Math.min(beforeCount, rest.length)), 0, ...nextMembers)
  schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: rest }
  setGroups(currentGroups.value.map(x => (x.id === g.id ? { ...x, items: nextMembers } : x)))
}

// 拖动起点。moved 用来区分"点一下"和"真的拖了"——
// 没拖动就不该改变顺序,否则点一下就乱序很烦人
const dragStart = ref(null)

// 块级元素在视口里的上边界,给插入线定位用
const blockEls = {}
const bindBlock = (bi) => (el) => {
  if (el) blockEls[bi] = el
}

// 根据鼠标位置算出应该插到第几个块之前。
// 用块的垂直中线判断:鼠标在中线上方 -> 插到这块之前,否则之后。
const calcDropIndex = (clientY) => {
  const blocks = displayBlocks.value
  for (let i = 0; i < blocks.length; i++) {
    const el = blockEls[i]
    if (!el) continue
    const r = el.getBoundingClientRect()
    if (clientY < r.top + r.height / 2) return i
  }
  return blocks.length // 拖到最后面
}

// 拖到某个位置能不能成立。不能的话不显示插入线,松手也不动
const canDropAt = (from, to) => {
  if (!from) return false
  const blocks = displayBlocks.value
  if (from.type === 'group') {
    // 组只能整块挪,插到任意非自身位置都行
    const myBlockIdx = blocks.findIndex(b => b.type === 'group' && b.group.id === from.groupId)
    if (myBlockIdx < 0) return false
    // 插到自己身上(前或后)不算变化
    return to !== myBlockIdx && to !== myBlockIdx + 1
  }
  // 散项:不能插到组内部(组是连续区间,插进去等于拆组)
  const myBlockIdx = blocks.findIndex(b => b.type === 'item' && b.item.name === from.name)
  if (myBlockIdx < 0) return false
  if (to === myBlockIdx || to === myBlockIdx + 1) return false
  // 没有别的限制。
  // 注意:组在 blocks 里是"一个块",所以 to 指向组块 = "插到组前面",
  // 同样是组外部的位置,合法。
  // 之前写成"to 那块是组就拒绝"是错的 —— 组在列表顶层时,
  // 拖任何散项到最上面都会被拒(最顶端对应的插入点恰好是组块本身)。
  return true
}

// 松手:把拖的东西落到目标位置
const dropAt = (to) => {
  const from = dragPayload.value
  if (!from || !canDropAt(from, to)) return

  const blocks = displayBlocks.value
  const order = currentOrder.value.slice()

  if (from.type === 'group') {
    // 整组搬移:把组占的那一串名字整体摘出来,插到目标块的位置
    const g = currentGroups.value.find(x => x.id === from.groupId)
    if (!g) return
    const members = order.filter(n => g.items.includes(n))
    const rest = order.filter(n => !g.items.includes(n))
    // 算插入点在 rest 里的下标:目标块之前的所有名字数量
    let insertAt = 0
    for (let i = 0; i < to; i++) {
      const b = blocks[i]
      if (b.type === 'item') insertAt++
      else insertAt += b.items.length
    }
    // 目标块在组自己后面时,摘掉组会让下标前移,要减掉组占的长度
    const myBlockIdx = blocks.findIndex(b => b.type === 'group' && b.group.id === from.groupId)
    if (to > myBlockIdx) insertAt -= members.length
    rest.splice(Math.max(0, Math.min(insertAt, rest.length)), 0, ...members)
    schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: rest }
    saveScheme()
    return
  }

  // 散项搬移
  const g = groupOfName.value.get(from.name)
  if (g) return // 组成员走上面的分支,不该到这
  const rest = order.filter(n => n !== from.name)
  let insertAt = 0
  for (let i = 0; i < to; i++) {
    const b = blocks[i]
    if (b.type === 'item') insertAt++
    else insertAt += b.items.length
  }
  const myBlockIdx = blocks.findIndex(b => b.type === 'item' && b.item.name === from.name)
  if (to > myBlockIdx) insertAt -= 1
  rest.splice(Math.max(0, Math.min(insertAt, rest.length)), 0, from.name)
  schemeOrders.value = { ...schemeOrders.value, [currentPath.value]: rest }
  saveScheme()
}

// 拖动中的 document 级监听(挂 window,拖出窗口边界也收得到)
const onArrangeMove = (e) => {
  if (!dragPayload.value || !dragStart.value) return
  // 移动超过 4px 才算真的在拖,避免按一下就把顺序改了
  if (!dragStart.value.moved) {
    const dx = Math.abs(e.clientX - dragStart.value.x)
    const dy = Math.abs(e.clientY - dragStart.value.y)
    if (dx < 4 && dy < 4) return
    dragStart.value = { ...dragStart.value, moved: true }
  }
  e.preventDefault()
  const from = dragPayload.value
  if (from.type === 'member') {
    // 组内成员:只在组内找落点,不参与块级插入
    const idx = calcMemberDropIndex(from.groupId, e.clientY)
    const g = currentGroups.value.find(x => x.id === from.groupId)
    const vis = g ? displayItems.value.filter(x => g.items.includes(x.name)).map(x => x.name) : []
    const curIdx = vis.indexOf(from.name)
    memberDrop.value = curIdx >= 0 && (idx === curIdx || idx === curIdx + 1)
      ? null
      : { groupId: from.groupId, index: idx }
    dropIndex.value = null
    return
  }
  memberDrop.value = null
  const to = calcDropIndex(e.clientY)
  dropIndex.value = canDropAt(from, to) ? to : null
}

const onArrangeUp = () => {
  if (dragStart.value?.moved) {
    if (memberDrop.value) dropMemberAt(memberDrop.value.groupId, memberDrop.value.index)
    else if (dropIndex.value !== null) dropAt(dropIndex.value)
  }
  dragPayload.value = null
  dragStart.value = null
  dropIndex.value = null
  memberDrop.value = null
}

// 插入线的样式:定位到目标块的上边界,左右范围跟列表对齐
const dropLineStyle = computed(() => {
  const md = memberDrop.value
  if (!md && dropIndex.value === null) return null
  const blocks = displayBlocks.value
  // 左右范围取列表的实际位置 —— 侧边栏收/展时宽度会变,写死会错位
  const listRect = listEl.value ? listEl.value.getBoundingClientRect() : null
  const left = listRect ? Math.round(listRect.left) + 'px' : '0'
  const width = listRect ? Math.round(listRect.width) + 'px' : '100%'

  // 组内成员拖拽:线画在组内成员行之间(贴目标行的上边界/最后一行下边界)
  if (md) {
    const rows = memberRowsOf(md.groupId)
    if (!rows.length) return null
    const top = md.index >= rows.length
      ? rows[rows.length - 1].getBoundingClientRect().bottom
      : rows[md.index].getBoundingClientRect().top
    return { top: top + 'px', left, width }
  }

  // 插在最后:贴最后一个块的下边界
  if (dropIndex.value >= blocks.length) {
    const last = blockEls[blocks.length - 1]
    if (!last) return null
    const r = last.getBoundingClientRect()
    return { top: r.bottom + 'px', left, width }
  }
  const el = blockEls[dropIndex.value]
  if (!el) return null
  const r = el.getBoundingClientRect()
  return { top: r.top + 'px', left, width }
})


// ===== 目录树相关状态 =====
const drives = ref([]) // 本机所有盘符(树的最顶层),来自主进程 list-drives
const treeOf = ref({}) // 已展开节点的子项,键是目录完整路径。没展开的路径这里就没有记录
const expandedSet = ref(new Set()) // 记录哪些节点是展开的,用 Set 判断"在不在"比数组快

// 加载目录(target指的是完整路径)
const loadDir = async target => {
  if (target) currentPath.value = target // 如果用户点击了新路径(target),将'当前路径'的值更新为新路径(target)
  if (renamingPath.value) cancelRename() // 换目录时未完成的改名直接取消
  errorMsg.value = '' // 每次主动切换目录先清掉上一条错误
  isLoading.value = true
  try {
    // "此电脑"没有真实目录可读,直接把盘符列表当内容。
    // 用和 read-dir 返回一样的结构(isDirectory/name/mtime),列表渲染不用分支。
    if (isComputer(currentPath.value)) {
      items.value = drives.value.map(d => ({
        fullPath: d.path,
        name: d.name || d.path,
        isDirectory: true,
        size: null,
        mtime: null
      }))
      return
    }
    const list = await readDirSafe(currentPath.value)
    items.value = list || [] // 读失败就清空列表,而不是留着上一个目录的内容骗人
    if (list) await revealPath(currentPath.value) // 读成功了才同步树;失败了树保持原样
    // 新目录第一次进来时落一份排序基线,让第一次上移/下移有据可依
    if (list && list.length) ensureOrderBaseline()
    // 后台预热:把直接子目录的大小提前算好(磁盘缓存表,并发 2 不抢 IO)。
    // 等用户切到"占用大小"模式时大多已经算完,秒出
    if (list && list.length) {
      const subdirs = list.filter(x => x.isDirectory && !isDrivePath(x.fullPath)).map(x => x.fullPath)
      if (subdirs.length) window.api.sizesPrewarm?.(subdirs).catch(() => {})
    }
  } finally {
    isLoading.value = false
  }
}

// 返回上一级。
// 界面上的"上一级"按钮已经去掉了(树里点父节点就能上去),这个函数保留着,
// 方便以后加键盘快捷键(比如 Backspace 或 Alt+↑)时直接复用。
const goUp = async () => {
  // 盘符根的上一级是"此电脑"
  if (isRoot()) {
    await loadDir(COMPUTER)
    return
  }
  if (isComputer(currentPath.value)) return // 已经在最顶上了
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

// ===== 选中相关 =====
// 上一次点中的项,Shift 连选要靠它确定区间起点
const lastClickedPath = ref('')

// 清空选中
const clearSelection = () => {
  selectedPaths.value = new Set()
  lastClickedPath.value = ''
}

// 点中某一项。Ctrl 加选/减选,Shift 连选,都不按就是单选。
// 和 Windows 资源管理器一致的行为。
const selectItem = (item, e) => {
  const path = item.fullPath
  const list = displayItems.value
  const next = new Set(selectedPaths.value)

  if (e && e.shiftKey && lastClickedPath.value) {
    // 连选:从上次点的那项到这次点的这项,整段都选上
    const from = list.findIndex(x => x.fullPath === lastClickedPath.value)
    const to = list.findIndex(x => x.fullPath === path)
    if (from >= 0 && to >= 0) {
      const [a, b] = from <= to ? [from, to] : [to, from]
      for (let i = a; i <= b; i++) next.add(list[i].fullPath)
      selectedPaths.value = next
      return
    }
    // 上次点的那项已经不在列表里了(比如刚删掉),退化成单选
  }

  if (e && (e.ctrlKey || e.metaKey)) {
    // Ctrl:选中的取消,没选中的加上
    if (next.has(path)) next.delete(path)
    else next.add(path)
    selectedPaths.value = next
    lastClickedPath.value = path
    return
  }

  // 普通单击:只选这一个
  selectedPaths.value = new Set([path])
  lastClickedPath.value = path
}

// 当前选中的项对象数组。右键菜单、批量操作都从这里取
const selectedItems = computed(() =>
  displayItems.value.filter(x => selectedPaths.value.has(x.fullPath))
)

// ===== 右侧预览栏 =====
// 选中"恰好一个文件夹"时显示它里面的内容(可选带备注/大小/时间);
// 选中的是"图片或文本文件"时直接预览内容;其它二进制格式不预览,
// 多选时隐藏 —— 与其显示一堆信息不如让出空间。
const previewItems = ref([]) // 预览文件夹里的条目
const previewLoading = ref(false)
const previewError = ref('')

// 哪些文件能预览:图片直接渲染;文本按扩展名白名单 + 内容校验
const IMAGE_FILE_RE = /\.(png|jpe?g|gif|bmp|webp|ico|svg)$/i
import { renderMarkdown } from './markdown'

const TEXT_FILE_RE = /\.(txt|md|markdown|json|js|mjs|cjs|ts|jsx|tsx|vue|html?|css|scss|less|xml|yml|yaml|csv|ini|cfg|conf|log|py|java|c|h|cpp|hpp|cs|go|rs|rb|php|sh|bat|ps1|psm1|sql|toml|properties|env|gitignore|lrc|srt)$/i
// Markdown 文档:预览栏里先渲染再显示
const MARKDOWN_FILE_RE = /\.(md|markdown|mdown|mkd|mdx)$/i
const isMarkdownFile = it => it && !it.isDirectory && MARKDOWN_FILE_RE.test(it.name)
const isImageFile = it => it && !it.isDirectory && IMAGE_FILE_RE.test(it.name)
const isTextFile = it => it && !it.isDirectory && TEXT_FILE_RE.test(it.name)

// 当前要预览的项:唯一选中,且是文件夹或可预览文件,才给值
const previewTarget = computed(() => {
  if (selectedPaths.value.size !== 1) return null
  const one = selectedItems.value[0]
  if (!one) return null
  if (one.isDirectory || isImageFile(one) || isTextFile(one)) return one
  return null
})

// 文件预览的内容状态
const previewText = ref('') // 文本内容
const previewTextInfo = ref(null) // { truncated, size }
const previewTextLoading = ref(false)
const previewFileError = ref('')

// Markdown 渲染结果:md 文件按渲染后的 HTML 显示,其余文本仍旧原样
const previewMarkdownHtml = computed(() => {
  const one = previewTarget.value
  if (!one || !isMarkdownFile(one)) return ''
  try {
    // 相对链接/图片按 md 文件所在目录解析成本机绝对路径
    const dir = one.fullPath.replace(/[\\/][^\\/]*$/, '')
    return renderMarkdown(previewText.value, { baseDir: dir })
  } catch (e) {
    return '<p class="md-p">' + (previewText.value || '') + '</p>'
  }
})

// 图片的 file:// 地址(页面本身是 file://,同源加载没问题)
const previewImageUrl = computed(() => {
  if (!previewTarget.value || !isImageFile(previewTarget.value)) return null
  return encodeURI('file:///' + previewTarget.value.fullPath.replace(/\\/g, '/'))
})

// 文本文件:选中项变化时读内容(主进程有大小/二进制校验)
watch(
  () => previewTarget.value?.fullPath,
  async (p) => {
    previewText.value = ''
    previewTextInfo.value = null
    previewFileError.value = ''
    const one = previewTarget.value
    if (!p || !one || !isTextFile(one)) return
    previewTextLoading.value = true
    try {
      const r = await window.api.readText(p)
      if (previewTarget.value?.fullPath === p) {
        previewText.value = r.text
        previewTextInfo.value = { truncated: r.truncated, size: r.size }
      }
    } catch (e) {
      if (previewTarget.value?.fullPath === p) {
        previewFileError.value = explainOpError(e, '预览')
      }
    } finally {
      if (previewTarget.value?.fullPath === p) previewTextLoading.value = false
    }
  }
)

// 预览文件夹自己的分组(来自方案文件的 groups[目标路径])
// 和它的排序一样,跟着方案走 —— 切方案时预览里的分组也会跟着变
const previewGroups = computed(() => {
  const p = previewTarget.value?.fullPath
  if (!p) return []
  return schemeGroups.value[p] || []
})

// 预览文件夹的排序顺序:优先用方案里记的自定义顺序,没有就保持读出来的顺序
const previewSortedItems = computed(() => {
  const list = previewItems.value
  const p = previewTarget.value?.fullPath
  const order = p ? schemeOrders.value[p] || [] : []
  if (order.length === 0) return list
  const rank = new Map()
  order.forEach((name, i) => rank.set(name, i))
  const sorted = [...list].sort((a, b) => {
    const ra = rank.has(a.name) ? rank.get(a.name) : Number.MAX_SAFE_INTEGER
    const rb = rank.has(b.name) ? rank.get(b.name) : Number.MAX_SAFE_INTEGER
    return ra - rb
  })
  // 同组成员拉到一起,和主列表的整理逻辑一致
  return pullGroupsFor(sorted, previewGroups.value)
})

// 预览的块结构:组和主列表一样显示成彩色框
const previewBlocks = computed(() => buildBlocks(previewSortedItems.value, previewGroups.value))

// 选中项变了就重新读预览目录。
// 用 watch 而不是在 selectItem 里调:框选、Ctrl 点击、右键选中
// 都会改 selectedPaths,统一在这里响应最省事。
watch(
  () => previewTarget.value?.fullPath,
  async (p) => {
    previewError.value = ''
    if (!p) {
      previewItems.value = []
      return
    }
    previewLoading.value = true
    try {
      // 预览用和主列表一样的过滤开关,免得两边显示的东西对不上
      const list = await window.api.readDir(p, {
        hidden: showFlags.value.hidden,
        system: showFlags.value.system,
        dot: showFlags.value.dot
      })
      // 异步回来时选中项可能已经换了,确认还是同一个才写入
      if (previewTarget.value?.fullPath === p) previewItems.value = list || []
    } catch {
      // 预览失败不弹错误条 —— 它只是个辅助信息,不值得打断用户
      if (previewTarget.value?.fullPath === p) {
        previewItems.value = []
        previewError.value = '读不到这个文件夹'
      }
    } finally {
      if (previewTarget.value?.fullPath === p) previewLoading.value = false
    }
  }
)

// 预览条目要显示哪些附加信息:备注/大小/修改时间,右键预览栏切换。
// 默认只显示备注(存在时);配置随方案存,和 timeMode/sizeMode 一套机制
const previewMeta = ref({ note: true, size: false, time: false })

// 右键预览栏:三个独立开关
const onPreviewContextMenu = (e) => {
  e.preventDefault()
  e.stopPropagation()
  menuTarget.value = null
  groupTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    { key: 'pv-note', toggle: { label: '显示备注', checked: previewMeta.value.note === true } },
    { key: 'pv-size', toggle: { label: '显示大小', checked: previewMeta.value.size === true } },
    { key: 'pv-time', toggle: { label: '显示修改时间', checked: previewMeta.value.time === true } }
  ]
  menuShow.value = true
}

// 预览条目的元信息文字(按配置拼,没有就不显示)
const previewItemNote = it => (previewMeta.value.note ? noteOf(it) : '')
const previewItemSize = it => {
  if (!previewMeta.value.size) return ''
  if (it.isDirectory) return sizeLabel(it)
  return it.size === null || it.size === undefined ? '-' : formatSize(it.size)
}
const previewItemTime = it => (previewMeta.value.time ? formatTime(it.mtime) : '')

// ===== 框选 =====
// 在列表空白处按下左键拖拽,画一个矩形,和矩形相交的项就选中。
// 和资源管理器一样:按住 Ctrl 起框是"追加",不按 Ctrl 是"重新框"。
const listEl = ref(null) // 整个列表容器,用来量每一项的位置
const marquee = ref(null) // { x1, y1, x2, y2 } 当前框的坐标,单位是视口坐标;null 表示没在框
const marqueeBase = ref(new Set()) // 起框时已经选中的项(Ctrl 追加模式要保留它们)

// 框选时每一项的位置是相对视口的,框的坐标也是视口的,直接比就行。
// 用 getBoundingClientRect 而不是 offsetTop:列表可能滚动,offsetTop 是相对父元素的,
// 滚动后还要自己加 scrollTop,容易算错。
const rectsIntersect = (a, b) => !(a.right < b.left || a.left > b.right || a.bottom < b.top || a.top > b.bottom)

const applyMarquee = () => {
  const m = marquee.value
  if (!m || !listEl.value) return
  const box = {
    left: Math.min(m.x1, m.x2),
    right: Math.max(m.x1, m.x2),
    top: Math.min(m.y1, m.y2),
    bottom: Math.max(m.y1, m.y2)
  }
  // 框太小就当没框,避免点一下空白就把全部项选上
  if (box.right - box.left < 3 && box.bottom - box.top < 3) return

  const next = new Set(marqueeBase.value)
  const rows = listEl.value.querySelectorAll('.file-list li[data-path], .file-list .row[data-path]')
  for (const li of rows) {
    if (rectsIntersect(li.getBoundingClientRect(), box)) next.add(li.dataset.path)
  }
  selectedPaths.value = next
}

// 在空白处按下左键:开始框选。
// 只有 target 就是容器本身(空白)才起框 —— 在文件上按下是"拖文件",不是框选。
const onListMouseDown = e => {
  if (e.button !== 0) return
  const t = e.target
  // 点在列表项、列头、滚动条上都不起框
  if (t !== listEl.value && !t.classList?.contains('blank-filler') && !t.classList?.contains('file-list')) return
  // 空白填充区不在 .file-list 里面,但同属列表容器,也算空白
  marqueeBase.value = e.ctrlKey || e.metaKey ? new Set(selectedPaths.value) : new Set()
  marquee.value = { x1: e.clientX, y1: e.clientY, x2: e.clientX, y2: e.clientY }
  if (!e.ctrlKey && !e.metaKey) clearSelection()
}

// 拖动中:更新框,顺便重算选中。
// 挂在 window 上而不是容器上 —— 鼠标拖出窗口边界时事件仍然要收到,
// 否则框会卡在边界上不动。
const onWindowMouseMove = e => {
  if (!marquee.value) return
  marquee.value = { ...marquee.value, x2: e.clientX, y2: e.clientY }
  applyMarquee()
}

const onWindowMouseUp = () => {
  if (!marquee.value) return
  // 框太小(基本等于单击空白)就只清选中,不留框
  const m = marquee.value
  marquee.value = null
  marqueeBase.value = new Set()
  if (Math.abs(m.x2 - m.x1) < 3 && Math.abs(m.y2 - m.y1) < 3) {
    clearSelection()
  }
}

onMounted(() => {
  // 用捕获阶段,避免被其他元素的 stopPropagation 挡住
  window.addEventListener('mousemove', onWindowMouseMove, true)
  window.addEventListener('mouseup', onWindowMouseUp, true)
  // 排列模式的拖拽也挂 window:拖出列表区域(甚至拖出窗口)时仍然要跟手
  window.addEventListener('mousemove', onArrangeMove, true)
  window.addEventListener('mouseup', onArrangeUp, true)
  // 文件拖拽模拟(窗口内拖到文件夹行/拖出窗口)
  window.addEventListener('mousemove', onSimDragMove, true)
  window.addEventListener('mouseup', onSimDragUp, true)
  // 拖入防护:挡掉"拖文件进窗口导致整页跳转"
  window.addEventListener('dragover', onWindowDragOver)
  window.addEventListener('drop', onWindowDrop)
  window.addEventListener('dragleave', onWindowDragLeave)
  // 相对时间每 30 秒刷新一次(只影响显示,不做 IO)
  clockTimer = setInterval(() => { nowTick.value = Date.now() }, 30000)
})
onUnmounted(() => {
  window.removeEventListener('mousemove', onWindowMouseMove, true)
  window.removeEventListener('mouseup', onWindowMouseUp, true)
  window.removeEventListener('mousemove', onArrangeMove, true)
  window.removeEventListener('mouseup', onArrangeUp, true)
  window.removeEventListener('mousemove', onSimDragMove, true)
  window.removeEventListener('mouseup', onSimDragUp, true)
  window.removeEventListener('dragover', onWindowDragOver)
  window.removeEventListener('drop', onWindowDrop)
  window.removeEventListener('dragleave', onWindowDragLeave)
  if (clockTimer) { clearInterval(clockTimer); clockTimer = null }
})

// 框选矩形的样式(位置和大小),直接绑到 style 上
const marqueeStyle = computed(() => {
  const m = marquee.value
  if (!m) return null
  return {
    left: Math.min(m.x1, m.x2) + 'px',
    top: Math.min(m.y1, m.y2) + 'px',
    width: Math.abs(m.x2 - m.x1) + 'px',
    height: Math.abs(m.y2 - m.y1) + 'px'
  }
})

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

// 绝对时间:'2026-12-13 15:20'
const formatTimeAbsolute = ms => {
  if (!ms) return '-'
  const d = new Date(ms)
  const p = n => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

// 相对时间(GitHub 风格):刚刚 / N 分钟前 / N 小时前 / N 天前 / N 个月前 / N 年前。
// nowTick 每 30 秒推一次:模板里调用时会依赖它,时间文字能自动更新,
// 不会停在上次渲染时的"3 分钟前"。
const nowTick = ref(Date.now())
let clockTimer = null
const formatTimeRelative = ms => {
  if (!ms) return '-'
  const diff = Math.max(0, nowTick.value - ms)
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return '刚刚'
  const min = Math.floor(sec / 60)
  if (min < 60) return `${min} 分钟前`
  const hour = Math.floor(min / 60)
  if (hour < 24) return `${hour} 小时前`
  const day = Math.floor(hour / 24)
  if (day < 30) return `${day} 天前`
  const month = Math.floor(day / 30)
  if (month < 12) return `${month} 个月前`
  return `${Math.floor(day / 365)} 年前`
}

// 按当前模式格式化修改时间(模板里只调这一个)
const formatTime = ms => {
  if (!ms) return '-'
  return timeMode.value === 'relative' ? formatTimeRelative(ms) : formatTimeAbsolute(ms)
}

// 切换修改时间显示方式;随方案一起存
const setTimeMode = (mode) => {
  const next = mode === 'relative' ? 'relative' : 'absolute'
  if (timeMode.value === next) return
  timeMode.value = next
  saveScheme()
}

// 右键/点击"修改时间"列头:切换绝对/相对时间
const onTimeModeContextMenu = (e) => {
  e.preventDefault()
  e.stopPropagation()
  menuTarget.value = null
  groupTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  // 两个互斥的开关按钮:当前方式亮蓝,点另一个就切过去,菜单不关
  menuItems.value = [
    { key: 'time-absolute', toggle: { label: '绝对时间', checked: timeMode.value === 'absolute', title: '按 2026-12-16 01:00 这样的具体时间显示' } },
    { key: 'time-relative', toggle: { label: '相对时间', checked: timeMode.value === 'relative', title: '按 3 分钟前 这样的相对时间显示' } }
  ]
  menuShow.value = true
}

// 列表里某个图标槽位该用什么。
// 盘符和普通文件夹在列表里都显示成文件夹,但"此电脑"下面那些盘符
// 用硬盘图标更贴切 —— 和左边的树保持一致。
const isDrivePath = (p) => /^[A-Za-z]:\\$/.test(p || '')

// "大小"列的显示:文件夹按当前模式显示"项数"或"占用大小",文件一律显示大小。
// 文件夹大小是异步递归统计的:没算完显示 '…',超时/读不了显示 '-'
const sizeLabel = item => {
  if (item.isDirectory) {
    if (sizeMode.value !== 'bytes') {
      return item.childCount === null || item.childCount === undefined
        ? '-'
        : `${item.childCount} 项`
    }
    if (Object.prototype.hasOwnProperty.call(dirSizes.value, item.fullPath)) {
      const bytes = dirSizes.value[item.fullPath]
      return bytes === null ? '-' : formatSize(bytes)
    }
    return '…' // 统计中
  }
  return formatSize(item.size)
}

// "占用大小"模式下,把当前列表(以及开了"显示大小"的预览列表)里
// 还没统计过的文件夹送去主进程递归统计
const pendingSizeDirs = new Set() // 防抖:同一批别重复发
const requestDirSizes = async () => {
  const wantBytes = sizeMode.value === 'bytes' || (previewMeta.value.size && previewTarget.value?.isDirectory)
  if (!wantBytes) return
  const candidates = [...displayItems.value]
  if (previewMeta.value.size && previewTarget.value?.isDirectory) candidates.push(...previewItems.value)
  const need = candidates
    .filter(x => x.isDirectory && isDrivePath(x.fullPath) === false && isComputer(x.fullPath) === false)
    .map(x => x.fullPath)
    .filter(p => !Object.prototype.hasOwnProperty.call(dirSizes.value, p) && !pendingSizeDirs.has(p))
  if (!need.length) return
  for (const p of need) pendingSizeDirs.add(p)
  try {
    const r = await window.api.dirSizes(need)
    const next = { ...dirSizes.value, ...r }
    dirSizes.value = next
  } catch {
    // 统计失败:标记成 null 显示 '-',别让界面一直转圈
    const next = { ...dirSizes.value }
    for (const p of need) if (!(p in next)) next[p] = null
    dirSizes.value = next
  } finally {
    for (const p of need) pendingSizeDirs.delete(p)
  }
}

// 模式切到 bytes / 列表变化(切目录、刷新、预览项变化)时触发统计
watch([sizeMode, displayItems, previewItems, previewMeta], () => { requestDirSizes() }, { immediate: false })

// 切换"大小"显示方式;随方案一起存
const setSizeMode = (mode) => {
  const next = mode === 'bytes' ? 'bytes' : 'count'
  if (sizeMode.value === next) return
  sizeMode.value = next
  saveScheme()
}

// 右键/点击"大小"列头:切换项数 / 占用大小
const onSizeModeContextMenu = (e) => {
  e.preventDefault()
  e.stopPropagation()
  menuTarget.value = null
  groupTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  // 两个互斥的开关按钮:当前方式亮蓝,点另一个就切过去,菜单不关
  menuItems.value = [
    { key: 'size-count', toggle: { label: '项数', checked: sizeMode.value === 'count', title: '文件夹显示直接子项数量' } },
    { key: 'size-bytes', toggle: { label: '占用大小', checked: sizeMode.value === 'bytes', title: '文件夹递归统计包含的所有文件大小' } }
  ]
  menuShow.value = true
}

// ===== 面包屑路径切分 =====
// 把 "D:\DSH\个性化资源管理器软件" 拆成可点的一段段:
//   [{ label: 'D:', path: 'D:\\' },
//    { label: 'DSH', path: 'D:\\DSH' },
//    { label: '个性化资源管理器软件', path: 'D:\\DSH\\个性化资源管理器软件' }]
// 每一段都带着自己对应的完整路径,点哪段就跳到哪段。
// 关键点:必须从完整路径一点点拼回去,不能靠字符串截取 ——
// 否则遇到 D:\ 这种根目录或者名字里带反斜杠的文件夹就会拼错。
const pathSegments = computed(() => {
  const full = currentPath.value
  if (!full) return []
  // "此电脑"是虚拟目录,没有真实路径,地址栏只显示这一段
  if (isComputer(full)) return [{ label: '此电脑', path: COMPUTER }]
  // 普通目录前面也补一段"此电脑":它是整棵树的根,
  // 有了这一段就能一键退回盘符列表,不用先跑到树里去点。
  const head = { label: '此电脑', path: COMPUTER }
  // 统一成正斜杠再切,Windows 两种都认,这样切分逻辑不用关心用户怎么输入的
  const norm = full.replace(/\//g, '\\')
  const parts = norm.split('\\').filter(Boolean) // 去掉空串(根目录后面的那个反斜杠会产生空串)
  const out = [head]
  let acc = ''
  for (const p of parts) {
    // 第一段是盘符(C:),后面要补反斜杠变成 C:\;其余段直接接在后面
    acc = acc === '' ? `${p}\\` : `${acc}${acc.endsWith('\\') ? '' : '\\'}${p}`
    out.push({ label: p, path: acc })
  }
  return out
})

// 点面包屑的某一段 => 跳过去。
// 复用 loadDir:它会读目录、出错时给提示、同步目录树,和点树节点是同一条路径
const gotoSegment = async seg => {
  if (seg.path === currentPath.value) return // 点的就是当前目录,不用动
  await loadDir(seg.path)
}

// ===== 路径输入框 =====
// 平时显示面包屑;点右侧空白处进入编辑态,可以手动输入或粘贴路径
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

// ---- 地址栏右键菜单(剪切/复制/粘贴/全选) ----
// 输入框的 blur 会取消编辑态,而点菜单项必然先失焦 ——
// 所以右键打开菜单时挂一个标志,失焦处理看到标志就先不取消;
// 菜单关闭时:执行过动作的把焦点还回输入框,没执行过的当"点外面"取消编辑。
const pathMenuOpen = ref(false)
const pathMenuActed = ref(false)

// 右键地址栏输入框
const onPathContextMenu = (e) => {
  const el = pathInputEl.value
  if (!el) return
  e.preventDefault()
  e.stopPropagation()
  const hasSel = el.selectionStart !== el.selectionEnd
  pathMenuOpen.value = true
  pathMenuActed.value = false
  menuTarget.value = null
  groupTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    { key: 'path-cut', label: '剪切', disabled: !hasSel },
    { key: 'path-copy', label: '复制', disabled: !hasSel },
    { key: 'path-paste', label: '粘贴' },
    { key: 'path-selectall', label: '全选', disabled: !el.value }
  ]
  menuShow.value = true
  // 剪贴板是异步读的:菜单先弹出,内容回来后再置灰"粘贴"(空剪贴板没意义)
  window.api.clipboardReadText().then(text => {
    if (!menuShow.value) return
    const it = menuItems.value.find(x => x.key === 'path-paste')
    if (it) it.disabled = !text
  }).catch(() => {})
}

// 把文本替换进输入框当前选区,并把光标落在替换内容之后
const splicePathInput = (text) => {
  const el = pathInputEl.value
  if (!el) return
  const start = el.selectionStart ?? el.value.length
  const end = el.selectionEnd ?? start
  const v = el.value
  pathInput.value = v.slice(0, start) + text + v.slice(end)
  nextTick(() => {
    el.focus()
    const pos = start + text.length
    el.setSelectionRange(pos, pos)
  })
}

// 失焦:菜单开着就先不取消编辑态(见 onPathContextMenu 的说明)
const onPathBlur = () => {
  if (pathMenuOpen.value) return
  cancelEditPath()
}

// ===== 目录树全展开/全折叠 =====
const treeBusy = ref(false) // 全展开可能读很多目录,期间禁用按钮

// 侧边栏是否收起(整栏隐藏,不是节点折叠)
// 收起后左侧只留一条窄边,点上面的箭头展开。
// 默认收起:绝大多数操作都在右边列表里完成,树只在跳目录时才用得上,
// 一打开就占着一大块宽度不划算。
const sidebarCollapsed = ref(true)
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
// Error 对象过一次 IPC 会带上 "Error invoking remote method 'xxx': Error: "
// 这样的包装前缀,直接显示就是一坨英文。剥掉前缀只留人写的部分
const cleanIpcMessage = e => {
  let m = String(e?.message || e || '')
  m = m.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/, '')
  m = m.replace(/^Error:\s*/, '')
  return m
}

const explainOpError = (e, action) => {
  const code = errorCodeOf(e)
  if (code === 'EEXIST') return '同名文件或文件夹已存在'
  if (code === 'EACCES' || code === 'EPERM') {
    // 主进程给人写的中文错误(如"没有权限修改隐藏属性")直接用;
    // 系统级的英文错误保持笼统翻译
    const m = cleanIpcMessage(e).replace(/^(EACCES|EPERM):\s*/, '').trim()
    return /[\u4e00-\u9fa5]/.test(m) ? m : '没有权限执行这个操作'
  }
  if (code === 'ENOENT') return '文件不存在,可能已被移动或删除'
  if (code === 'EBUSY') return '文件正被其它程序占用'
  if (code === 'ENOTEMPTY') return '文件夹不是空的'
  if (code === 'EINVAL') return cleanIpcMessage(e).replace(/^EINVAL:\s*/, '')
  // Electron 的 shell.trashItem 在 Windows 上失败只会给一句笼统的英文,
  // 没有错误码可分辨。实际原因几乎都是这几类:权限不够(C:\ 根目录、
  // 系统保护项)、文件正被占用、超过回收站容量,或者所在盘没有回收站。
  const msg = String(e?.message || e || '')
  if (/Failed to perform delete operation/i.test(msg)) {
    return '无法移到回收站:可能是权限不足(如 C:\\ 根目录或系统保护文件,可尝试以管理员身份运行),或文件正被占用,或文件超过回收站容量'
  }
  return `${action}失败:${msg}`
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
const groupTarget = ref(null) // 右键时涉及的组,菜单里点"改名/换色/解散"靠它找

// 当前目录的项(点空白时用)
const menuItems = ref([])

// 预检当前菜单涉及的路径"删除 / 改隐藏属性"要不要管理员权限,
// 需要的话给对应菜单项加 UAC 盾牌。异步跑,结果回来就地更新菜单 ——
// 菜单先显示(不卡右键),盾牌几十毫秒后出现,和 Windows 原生菜单一致。
// 预检不准没关系:失败后还有"提权重启自动重试"兜底。
const markAdminShield = async (paths, { trash = false, hidden = false } = {}) => {
  if (isAdmin.value) return // 已是管理员身份,一般不会失败,不打扰
  if (!trash && !hidden) return
  try {
    const need = await window.api.needsAdmin(paths)
    if (!menuShow.value) return // 菜单已经关了就不用改
    for (const it of menuItems.value) {
      if (trash && need.trash && (it.key === 'trash' || it.key === 'trash-many')) it.shield = true
      if (hidden && need.hidden && it.toggle && (it.key === 'toggle-hidden' || it.key === 'toggle-hidden-many')) it.toggle.shield = true
    }
  } catch {
    // 预检失败就当不需要,菜单照常;真失败还有提权兜底
  }
}

// 右键点到某一项
const onItemContextMenu = (e, item) => {
  e.preventDefault()
  e.stopPropagation()
  // 右键的这项如果已经在选中集合里,就保留整个选区(准备批量操作);
  // 否则说明右键的是个"圈外"项,改成只选它一个。和资源管理器一致。
  if (!selectedPaths.value.has(item.fullPath)) {
    selectedPaths.value = new Set([item.fullPath])
    lastClickedPath.value = item.fullPath
  }
  menuTarget.value = item
  menuPos.value = { x: e.clientX, y: e.clientY }

  const picked = selectedItems.value
  // 当前文件夹里有哪些已存在的组 —— 有组才给"加入现有分组"入口
  const groups = currentGroups.value

  // 选中多个时走批量菜单。单文件才有的动作(打开/重命名/上移下移)对多选没意义
  if (picked.length > 1) {
    const n = picked.length
    const items = [
      // 分组:框选/多选的主要用途之一,放最上面。
      // 已在一组里的多选也允许"再归一组",相当于把这几项拆出去 —— 比不给入口好
      { key: 'make-group', label: `把选中的 ${n} 项归为一组` }
    ]
    // 已经有组了才给"加入现有分组"。点进去再选哪个组(二级列表)
    if (groups.length > 0) {
      items.push({ key: 'add-to-group', label: `把选中的 ${n} 项加入分组` })
    }
    // 盘符/此电脑不能改隐藏属性;其余选中项可批量隐藏/取消隐藏
    const actionable = picked.filter(x => !isDrivePath(x.fullPath) && !isComputer(x.fullPath))
    const allHidden = actionable.length > 0 && actionable.every(x => x.hidden)
    const toggleItem = actionable.length
      ? [{
          key: 'toggle-hidden-many',
          toggle: {
            label: `隐藏这 ${actionable.length} 项`,
            checked: allHidden,
            paths: actionable.map(x => x.fullPath),
            title: allHidden
              ? '当前已全部隐藏,点击取消隐藏'
              : '点击隐藏'
          }
        }]
      : []
    items.push(
      { separator: true },
      { key: 'copy-many', label: `复制这 ${n} 项` },
      { key: 'cut-many', label: `剪切这 ${n} 项` },
      ...toggleItem,
      { separator: true },
      { key: 'trash-many', label: `删除这 ${n} 项`, note: '到回收站', danger: true }
    )
    menuItems.value = items
    groupTarget.value = null
    menuShow.value = true
    // 后台预检:删除/隐藏要不要管理员,需要就补上 UAC 盾牌
    markAdminShield(actionable.map(x => x.fullPath), { trash: true, hidden: toggleItem.length > 0 })
    return
  }

  // 单选
  const ownGroup = groupOf(item)
  const base = [
    { key: 'open', label: item.isDirectory ? '打开' : '用默认程序打开' },
    { key: 'open-explorer', label: item.isDirectory ? '在原生资源管理器中打开' : '在原生资源管理器中显示' },
    { separator: true },
    // 调整顺序统一走"排列模式"拖动 —— 右键上移/下移已去掉。
    // 拖动能一次挪很远，也比一格一格点快得多
    { key: 'rename', label: '重命名' },
    { key: 'copy', label: '复制' },
    { key: 'cut', label: '剪切' }
  ]
  // 盘符和"此电脑"没有可改的隐藏属性;普通文件/文件夹给一个菜单内嵌的
  // "隐藏"开关按钮:亮起 = 已隐藏,点击切换(取消隐藏)
  if (!isDrivePath(item.fullPath) && !isComputer(item.fullPath)) {
    base.push({
      key: 'toggle-hidden',
      toggle: {
        label: '隐藏',
        checked: item.hidden === true,
        paths: [item.fullPath],
        title: item.hidden
          ? '当前已隐藏,点击取消隐藏'
          : '点击隐藏'
      }
    })
  }
  // 文件和文件夹都能加备注(GitHub 仓库描述那样跟在名字后面);
  // 盘符和"此电脑"是虚拟节点,没有真实路径可挂备注
  if (!isDrivePath(item.fullPath) && !isComputer(item.fullPath)) {
    base.push({ key: 'note-edit', label: noteOf(item) ? '修改备注' : '添加备注' })
  }
  // 是组成员 -> 给"移出分组";不是组成员且有别的组 -> 给"加入分组"
  if (ownGroup) {
    base.push({ separator: true }, { key: 'remove-from-group', label: `移出分组「${ownGroup.name}」` })
  } else if (groups.length > 0) {
    base.push({ separator: true }, { key: 'add-to-group', label: '加入分组' })
  }
  base.push({ separator: true }, { key: 'trash', label: '删除', note: '到回收站', danger: true })

  groupTarget.value = ownGroup || null
  menuItems.value = base
  menuShow.value = true
  // 后台预检:删除/隐藏要不要管理员,需要就补上 UAC 盾牌
  if (!isDrivePath(item.fullPath) && !isComputer(item.fullPath)) {
    markAdminShield([item.fullPath], { trash: true, hidden: true })
  }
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
    { key: 'open-here-explorer', label: '在原生资源管理器中打开', disabled: isComputer(currentPath.value) }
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

// 菜单内嵌开关按钮的点击(隐藏开关 / 时间方式)。点开关不关菜单:
// 状态就地翻转,操作在后台执行,失败把开关翻回来并在错误条说明
const onMenuToggleSelect = async (key) => {
  // 预览栏元信息开关:三个独立开关,点了就翻 + 存方案
  if (key.startsWith('pv-')) {
    const field = key === 'pv-note' ? 'note' : key === 'pv-size' ? 'size' : key === 'pv-time' ? 'time' : null
    if (!field) return
    const next = { ...previewMeta.value, [field]: !previewMeta.value[field] }
    previewMeta.value = next
    saveScheme()
    for (const it of menuItems.value) {
      if (it.toggle && it.key === key) it.toggle.checked = next[field]
    }
    return
  }
  // "大小"列显示方式:两个互斥开关,点谁谁亮
  if (key.startsWith('size-')) {
    const mode = key === 'size-bytes' ? 'bytes' : 'count'
    if (sizeMode.value === mode) return
    setSizeMode(mode) // 里面会 saveScheme
    for (const it of menuItems.value) {
      if (it.toggle && it.key.startsWith('size-')) it.toggle.checked = it.key === key
    }
    return
  }
  // 时间显示方式:两个互斥开关,点谁谁亮
  if (key.startsWith('time-')) {
    const mode = key === 'time-relative' ? 'relative' : 'absolute'
    if (timeMode.value === mode) return
    setTimeMode(mode) // 里面会 saveScheme
    for (const it of menuItems.value) {
      if (it.toggle && it.key.startsWith('time-')) it.toggle.checked = it.key === key
    }
    return
  }
  // 隐藏开关(单选/多选共用):要操作的路径在菜单项里带着,不依赖实时选区。
  // 必须拷成普通数组:menuItems 里的数组是响应式代理,直接过 IPC 会
  // 结构化克隆失败("An object could not be cloned")
  const entry = menuItems.value.find(x => x.key === key && x.toggle)
  if (!entry || !entry.toggle) return
  const paths = [...(entry.toggle.paths || [])]
  if (!paths.length) return
  const next = !entry.toggle.checked
  entry.toggle.checked = next // 先乐观翻转,失败再翻回来
  const ok = await runOp(next ? '隐藏' : '取消隐藏', () => window.api.setHidden(paths, next))
  if (!ok) {
    entry.toggle.checked = !next
    await offerElevateForHidden(paths, next)
    return
  }
  if (next) {
    // 隐藏成功的项从选中集合里去掉:列表里它可能马上就消失
    const sel = new Set(selectedPaths.value)
    for (const p of paths) sel.delete(p)
    selectedPaths.value = sel
    if (paths.includes(lastClickedPath.value)) lastClickedPath.value = ''
  }
  await refreshAfterChange()
}

// 隐藏属性改不动(权限不足)时,和删除受保护文件同一套流程:
// 询问是否以管理员身份重启,重启后自动重试(--retry-hidden=)
const offerElevateForHidden = (paths, hide) => {
  if (isAdmin.value) {
    errorMsg.value = '没有权限修改隐藏属性,当前已是管理员身份,可能是文件被系统保护'
    return
  }
  askConfirm(
    `没有权限${hide ? '隐藏' : '取消隐藏'}这 ${paths.length} 项(需要管理员权限)。\n要以管理员身份重启程序并自动重试吗?`,
    async () => {
      try {
        await window.api.restartElevated({ openPath: currentPath.value, hiddenPaths: paths, hidden: hide })
      } catch (e) {
        const msg = String(e?.message || e || '')
        errorMsg.value = /ELEVATE_FAILED/.test(msg)
          ? '未获得管理员权限(已取消),隐藏没有执行'
          : `以管理员身份重启失败:${msg}`
      }
    },
    '需要管理员权限'
  )
}

// 菜单统一关闭处理:地址栏菜单没执行过动作 = 用户点了外面,
// 输入框已经失焦,按原行为取消编辑态(恢复面包屑)
const onMenuClose = () => {
  menuShow.value = false
  if (pathMenuOpen.value) {
    pathMenuOpen.value = false
    if (!pathMenuActed.value) cancelEditPath()
    pathMenuActed.value = false
  }
}

const onMenuSelect = (key) => {
  const item = menuTarget.value
  menuShow.value = false
  // 地址栏输入框的右键菜单:操作完把焦点还回输入框,编辑态继续
  if (key.startsWith('path-')) {
    const el = pathInputEl.value
    if (!el) return
    pathMenuActed.value = true
    if (key === 'path-cut' || key === 'path-copy') {
      const sel = el.value.slice(el.selectionStart ?? 0, el.selectionEnd ?? 0)
      if (!sel) return
      window.api.clipboardWriteText(sel)
      if (key === 'path-cut') splicePathInput('')
    } else if (key === 'path-paste') {
      window.api.clipboardReadText().then(text => splicePathInput(text || '')).catch(() => {})
    } else if (key === 'path-selectall') {
      nextTick(() => { el.focus(); el.select() })
    }
    return
  }
  // "选一个组"的菜单项:key 形如 pick-group:g1
  if (key.startsWith('pick-group:')) {
    const gid = key.slice('pick-group:'.length)
    const g = currentGroups.value.find(x => x.id === gid)
    if (g) addToGroup(g)
    return
  }
  switch (key) {
    case 'open': return item.isDirectory ? loadDir(item.fullPath) : openItem(item)
    case 'open-explorer':
      return runOp('在原生资源管理器中打开', () =>
        item.isDirectory
          ? window.api.openInExplorer(item.fullPath)
          : window.api.revealInExplorer(item.fullPath)
      )
    case 'rename': return startRename(item)
    case 'copy': return setClipboard([item.fullPath], 'copy')
    case 'cut': return setClipboard([item.fullPath], 'move')
    case 'trash': return askTrash([item.fullPath], item.name)
    // 备注。隐藏开关和时间方式走 onMenuToggleSelect(点开关不关菜单)
    case 'note-edit': return editNote(item)
    // 批量操作:作用范围是当前选中的全部项
    case 'copy-many': return setClipboard(selectedItems.value.map(x => x.fullPath), 'copy')
    case 'cut-many': return setClipboard(selectedItems.value.map(x => x.fullPath), 'move')
    case 'trash-many':
      return askTrash(
        selectedItems.value.map(x => x.fullPath),
        `选中的 ${selectedItems.value.length} 项`
      )
    case 'new-folder': return askCreate('folder')
    case 'new-file': return askCreate('file')
    case 'paste': return doPaste()
    case 'open-here-explorer':
      return runOp('在原生资源管理器中打开', () => window.api.openInExplorer(currentPath.value))
    // 分组
    case 'make-group':
      return askInput('给这一组起个名字', '新分组', (val) => {
        const g = makeGroup(val)
        if (!g) return
        // 建完顺手选中整组,让人一眼看到"这一坨现在是一组了"
        const paths = displayItems.value
          .filter(x => g.items.includes(x.name))
          .map(x => x.fullPath)
        selectedPaths.value = new Set(paths)
      }, '', (value) => {
        // 校验不通过时弹框不关,提示显示在输入框下面
        const name = (value || '').trim()
        if (!name) return '组名不能为空'
        if (currentGroups.value.some(g => g.name === name)) return `已经有叫「${name}」的分组了,换一个名字`
        return null
      })
    // 组的移动统一走排列模式拖动，菜单里不再有整组上移下移
    // 组成员增删
    case 'add-to-group': return openAddToGroupMenu()
    case 'remove-from-group': return removeFromGroup(groupTarget.value, item)
    // 方案操作:来自右键方案按钮
    case 'scheme-delete': return deleteSchemeByName(schemeEditTarget.value)
    case 'group-ungroup': return ungroup(groupTarget.value)
    // 树的操作不针对某一项,所以不看 menuTarget
    case 'tree-collapse': return collapseAll()
    case 'tree-expand': return expandAll()
  }
}

// 点"加入分组"后换一份菜单内容:列出当前文件夹所有组,点哪个加进哪个。
// 和组菜单一样是"换内容"而不是弹第二层浮层,少一层浮层、位置也不用重算。
const openAddToGroupMenu = async () => {
  const groups = currentGroups.value
  if (!groups.length) return
  await nextTick() // 先让"关闭"生效,否则同一 tick 里 false→true 被 Vue 当成没变
  menuItems.value = groups.map(g => ({
    key: `pick-group:${g.id}`,
    label: `${g.name}（${g.items.length} 项）`
  }))
  menuShow.value = true
}

// 菜单内嵌表单提交。两种情况:改组 / 改方案名。
// 菜单自己负责校验和关闭,这里只管把值落进数据。
const onMenuFormSubmit = ({ key, values }) => {
  if (key === 'group-edit') {
    const g = groupTarget.value
    if (!g) return
    const name = (values.name || '').trim()
    const color = (values.color || '').trim().toLowerCase()
    if (!name || currentGroups.value.some(x => x.id !== g.id && x.name === name)) return
    setGroups(currentGroups.value.map((x) => (x.id === g.id ? { ...x, name, color } : x)))
    return
  }
  if (key === 'scheme-edit') {
    const oldName = schemeEditTarget.value
    const newName = (values.name || '').trim()
    if (oldName && newName) renameScheme(oldName, newName)
  }
}

// 右键组头横幅：这个组的操作。
// 组的入口只在横幅上 —— 组内项目右键只做文件操作,
// 同一个菜单里混着"这一项的"和"这个组的"两套语义很容易点错。
const onGroupContextMenu = (e, group) => {
  e.preventDefault()
  e.stopPropagation()
  groupTarget.value = group
  menuTarget.value = null
  menuPos.value = { x: e.clientX, y: e.clientY }
  menuItems.value = [
    // 组名和颜色直接在菜单里输入,不再点开模态框 ——
    // 改个名字这种小操作,开个弹窗再关掉太重了
    {
      key: 'group-edit',
      form: {
        submitText: '应用修改',
        fields: [
          { key: 'name', label: '组名', value: group.name, placeholder: '给这个组起个名字' },
          { key: 'color', label: '颜色', kind: 'color', value: group.color, placeholder: '#4a9eff' }
        ],
        validate: (v) => {
          const name = (v.name || '').trim()
          if (!name) return '组名不能为空'
          if (currentGroups.value.some(x => x.id !== group.id && x.name === name)) {
            return `已经有叫「${name}」的分组了,换一个名字`
          }
          const c = (v.color || '').trim()
          if (!HEX_RE.test(c)) return `"${c}" 不是合法的颜色值,要写成 #4a9eff 或 #4af`
          return null
        }
      }
    },
    { separator: true },
    { key: 'group-ungroup', label: '解散这个组', danger: true }
  ]
  menuShow.value = true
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
  validate: null, // 确认前的校验,返回提示字符串表示不通过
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

// 通用输入框(新建方案这种临时需求用)
const askInput = (title, defaultValue, onConfirm, message, validate) => {
  modal.value = {
    show: true,
    kind: 'input',
    title,
    message: message || '',
    defaultValue,
    confirmText: '确定',
    danger: false,
    validate: validate || null,
    onConfirm
  }
}

// 通用确认框
const askConfirm = (message, onConfirm, title) => {
  modal.value = {
    show: true,
    kind: 'confirm',
    title: title || '请确认',
    message,
    defaultValue: null,
    confirmText: '确定',
    danger: true,
    onConfirm
  }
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

// ===== 行内重命名 =====
// 和 Windows 资源管理器一样:名字原地变成一个输入框,回车/点别处确认,Esc 取消。
// 不再弹对话框 —— 改名是高频小操作,弹窗打断视觉焦点,成本远大于收益。
const renamingPath = ref('')   // 正在改名的项的 fullPath;空串表示没有在改
const renameValue = ref('')   // 输入框的当前内容
const renameInputEl = ref(null) // 输入框元素,开始改名时用来聚焦和选区
// 注意:input 写在 v-for 里,字符串 ref 会被 Vue 收集成"元素数组",
// 对数组调 focus() 会静默抛错 —— 必须用函数式 ref 只收真实元素
const setRenameInput = el => { renameInputEl.value = el }

// 开始改名。文件夹全选,文件只选中主名(不含扩展名) —— 和系统行为一致
const startRename = item => {
  // 盘符和"此电脑"是虚拟节点,没有真实文件可改
  if (isDrivePath(item.fullPath) || isComputer(item.fullPath)) return
  renamingPath.value = item.fullPath
  renameValue.value = item.name
  // 输入框要等下一次渲染才存在,所以聚焦放在 nextTick 里
  nextTick(() => {
    const el = renameInputEl.value
    if (!el) return
    el.focus()
    if (item.isDirectory) {
      el.select()
    } else {
      const dot = item.name.lastIndexOf('.')
      // dot > 0 排除 ".gitignore" 这种点开头:全选整个名字更合理
      if (dot > 0) el.setSelectionRange(0, dot)
      else el.select()
    }
  })
}

const cancelRename = () => {
  renamingPath.value = ''
  renameValue.value = ''
  renameInputEl.value = null
}

const commitRename = async () => {
  const path = renamingPath.value
  const newName = renameValue.value.trim()
  cancelRename()
  // 取消(空串/没在改)或没改名字:什么都不做
  if (!path || !newName) return
  const item = displayItems.value.find(x => x.fullPath === path)
  if (!item || newName === item.name) return
  const ok = await runOp('重命名', () => window.api.rename(item.fullPath, newName))
  if (!ok) return
  // 文件夹改名后备注的 key(完整路径)要跟着换,否则备注就丢了
  const oldNote = notes.value[item.fullPath]
  if (oldNote) {
    const newPath = item.fullPath.slice(0, item.fullPath.length - item.name.length) + newName
    const nextNotes = { ...notes.value }
    delete nextNotes[item.fullPath]
    nextNotes[newPath] = oldNote
    await saveNotes(nextNotes)
  }
  // 排序方案和分组都按"名字"记录。不改方案的话,改名后的项会被当成
  // 新项追加到列表末尾,还会掉出原来的组 —— 所以旧名字要同步替换。
  const p = currentPath.value
  const order = schemeOrders.value[p]
  if (Array.isArray(order) && order.includes(item.name)) {
    schemeOrders.value = { ...schemeOrders.value, [p]: order.map(n => (n === item.name ? newName : n)) }
  }
  const groups = schemeGroups.value[p]
  if (Array.isArray(groups) && groups.some(g => g.items.includes(item.name))) {
    schemeGroups.value = {
      ...schemeGroups.value,
      [p]: groups.map(g =>
        g.items.includes(item.name) ? { ...g, items: g.items.map(n => (n === item.name ? newName : n)) } : g
      )
    }
  }
  saveScheme()
  await refreshAfterChange()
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
    onConfirm: () => doTrash(paths, displayName)
  }
}

// 执行删除。有失败时:显示错误;若当前不是管理员,提出"以管理员身份重启并重试"。
// 为什么不是每次删除都弹 UAC:重启后整个会话都是管理员身份,后续删除不再询问。
const doTrash = async (paths, displayName) => {
  const failed = []
  for (const p of paths) {
    try {
      await window.api.trash(p)
    } catch (e) {
      failed.push({ path: p, error: e })
    }
  }
  if (failed.length === 0) {
    errorMsg.value = ''
    await refreshAfterChange()
    return
  }
  errorMsg.value = explainOpError(failed[0].error, '删除')
  if (isAdmin.value) return
  modal.value = {
    show: true,
    kind: 'confirm',
    title: '需要管理员权限',
    message: `删除「${displayName}」需要管理员权限。\n要以管理员身份重新启动本程序并重试这次删除吗?\n重启后本次使用期间删除其它受保护文件不会再询问。`,
    defaultValue: null,
    confirmText: '以管理员身份重启',
    danger: false,
    onConfirm: async () => {
      try {
        await window.api.restartElevated({
          openPath: isComputer(currentPath.value) ? '' : currentPath.value,
          trashPaths: failed.map(f => f.path)
        })
      } catch (e) {
        // 用户取消了 UAC,或启动新实例失败
        const msg = String(e?.message || e || '')
        errorMsg.value = /ELEVATE_FAILED/.test(msg)
          ? '未获得管理员权限(已取消),删除没有执行'
          : `以管理员身份重启失败:${msg}`
      }
    }
  }
}

// 切换隐藏属性(右键"隐藏/取消隐藏")。
// 隐藏后把选中清掉:如果隐藏开关没开,这一项会立刻从列表消失,
// 保留选中会变成"看不见却还选着"的怪状态。
const toggleHidden = async (paths, hide) => {
  const ok = await runOp(hide ? '隐藏' : '取消隐藏', () => window.api.setHidden(paths, hide))
  if (!ok) return
  if (hide) {
    const next = new Set(selectedPaths.value)
    for (const p of paths) next.delete(p)
    selectedPaths.value = next
    if (paths.includes(lastClickedPath.value)) lastClickedPath.value = ''
  }
  await refreshAfterChange()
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
  // "此电脑"没有真实目录,子项就是盘符,直接从 drives 里给
  if (isComputer(path)) {
    treeOf.value[path] = drives.value.map(d => ({ ...d, depth: 1 }))
    return
  }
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
  // 先把排序方案读进来。放在读目录之前:displayItems 要依赖 currentOrder 才能排对,
  // 反过来的话会先按名称显示一下再跳成自定义顺序,视觉上闪一下。
  await refreshSchemes()
  await loadNotes()
  try {
    isAdmin.value = await window.api.isElevated()
  } catch {
    isAdmin.value = false
  }
  try {
    drives.value = await window.api.listDrives()
  } catch (e) {
    errorMsg.value = '枚举盘符失败:' + (e?.message || e)
  }
  // 如果是从"右键文件夹 -> 用资源管理器打开"启动的,
  // 命令行会带一个路径,直接打开它而不是默认目录
  let startup = ''
  try {
    startup = await window.api.startupPath()
  } catch {
    // 拿不到就当没带路径,用默认目录
  }
  // 没有启动路径时停在本机盘符列表("此电脑"),不再固定进 DSH 目录
  await loadDir(startup || COMPUTER)
  // 提权重启后带过来的待删除项:现在已是管理员身份,直接重试
  try {
    const pending = await window.api.startupTrash()
    if (pending.length) {
      let firstError = null
      for (const p of pending) {
        try {
          await window.api.trash(p)
        } catch (e) {
          if (!firstError) firstError = e
        }
      }
      if (firstError) errorMsg.value = explainOpError(firstError, '删除')
      await refreshAfterChange()
    }
  } catch {
    // 没有待删除项/读取失败不影响正常使用
  }
  // 提权重启带过来的待执行隐藏操作:现在已是管理员身份,直接重试
  try {
    const pendingHidden = await window.api.startupHidden()
    if (pendingHidden && Array.isArray(pendingHidden.paths) && pendingHidden.paths.length) {
      await toggleHidden(pendingHidden.paths, pendingHidden.hidden === true)
    }
  } catch {}
})

// 让树自动展开到指定路径(当前路径在树里要能看到),逐级往下补子项
const revealPath = async path => {
  // "此电脑"是虚拟节点,只需要把它本身展开,不用去读任何目录
  if (isComputer(path)) {
    const s = new Set(expandedSet.value)
    s.add(path)
    expandedSet.value = s
    return
  }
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
  // 展开链上的每个目录时,"此电脑"也要展开 —— 否则盘符那一层不显示
  nextSet.add(COMPUTER)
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
            <!-- 盘符直接平铺在树的最顶层。
                 不放一个"此电脑"节点:树是用来快速跳目录的,
                 多一层根节点等于所有盘符都要多点一次。
                 "此电脑"仍保留在地址栏最前面,想回盘符列表点那一段就行。 -->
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
        <!-- 路径栏:面包屑显示,每一段可点跳转;点右侧空白处变输入框 -->
        <div class="path-bar">
          <input
            v-if="pathEditing"
            v-model="pathInput"
            class="path-input"
            type="text"
            @keydown.enter="commitPath"
            @keydown.esc="cancelEditPath"
            @blur="onPathBlur"
            @contextmenu.stop.prevent="onPathContextMenu"
            ref="pathInputEl"
            autofocus
          />
          <!-- 面包屑:每段一个按钮,段之间插一个 › 分隔符。
               最后一段是当前目录,样式加重一点;点它不做事(已经在里面了)。
               点这一行最右边的空白区域(@click.self)进入编辑态。 -->
          <div v-else class="path-crumbs" @click.self="startEditPath" title="点击空白处可手动输入路径">
            <template v-for="(seg, i) in pathSegments" :key="seg.path">
              <span v-if="i > 0" class="crumb-sep" aria-hidden="true">›</span>
              <button
                type="button"
                class="crumb"
                :class="{ current: i === pathSegments.length - 1 }"
                @click.stop="gotoSegment(seg)"
                :title="seg.path"
              >
                {{ seg.label }}
              </button>
            </template>
            <!-- 这一块吃掉剩余宽度:点它就是"点空白",用来进入编辑态 -->
            <span class="crumb-filler" @click="startEditPath"></span>
          </div>
        </div>

        <div class="toolbar">
          <span v-if="isLoading" class="loading">读取中…</span>
          <!-- 排序方案切换:一套方案就是一个 json 文件,点哪个用哪个。
               默认走自定义排序,所以这个切换器就是原来的"排序按钮"位置,
               只是从"选排序方式"变成了"选哪套自定义顺序"。 -->
          <div class="scheme-switch" v-if="displayItems.length">
            <div class="scheme-tabs">
              <button
                v-for="name in schemeList"
                :key="name"
                type="button"
                class="scheme-btn"
                :class="{ active: name === schemeName }"
                :title="`使用排序方案:${name}（右键可改名）`"
                @click="switchScheme(name)"
                @contextmenu.prevent="onSchemeContextMenu($event, name)"
              >
                {{ name }}
              </button>
            </div>
            <button type="button" class="scheme-add" title="新建一套排序方案" @click="newScheme">
              ＋
            </button>
          </div>
          <!-- 隐藏文件开关:三类各一个按钮,亮蓝 = 显示,暗色 = 隐藏。
               风格和左边的方案按钮统一,这样工具栏看起来是一整排控件。 -->
          <div class="show-switch" v-if="displayItems.length || showFlags.hidden || showFlags.system || showFlags.dot">
            <button
              type="button"
              class="show-btn"
              :class="{ active: showFlags.hidden }"
              title="只显示隐藏属性（Hidden）属于当前用户的文件（也就是手动隐藏的那类）;系统文件和点文件由右边两个开关控制"
              @click="toggleShow('hidden')"
            >
              隐藏文件
            </button>
            <button
              type="button"
              class="show-btn"
              :class="{ active: showFlags.system }"
              title="只显示系统文件:带 System 属性的（如 desktop.ini）,或带隐藏属性但归 SYSTEM/管理员所有的系统目录（如 Windows、ProgramData、$WinREAgent）"
              @click="toggleShow('system')"
            >
              系统文件
            </button>
            <button
              type="button"
              class="show-btn"
              :class="{ active: showFlags.dot }"
              title="只显示以点开头的文件,如 .gitignore、.git"
              @click="toggleShow('dot')"
            >
              点文件
            </button>
          </div>
          <!-- 剪贴板里还有东西时提示一下,免得忘了自己复制过什么 -->
          <span v-if="clipboard.paths.length" class="clip-hint">
            已{{ clipboard.mode === 'move' ? '剪切' : '复制' }} {{ clipboard.paths.length }} 项,可右键粘贴
          </span>
          <!-- 管理员模式标识:提权后整个会话都带管理员身份,删除受保护文件不再弹 UAC -->
          <span v-if="isAdmin" class="admin-badge" title="当前以管理员身份运行:删除受保护文件不会再弹 UAC">管理员模式</span>
        </div>

        <p v-if="!isLoading && displayItems.length === 0">当前文件夹是空的</p>
        <!-- 列表 + 预览的横向容器。
             不能直接改 .list 的方向 —— 它里面还有 path-bar 和 toolbar,
             全改成 row 会把那两样也挤到一行去。 -->
        <div class="list-row">
        <!-- 列表容器:框选要在这一层起(mousedown),因为它包住了 ul 和下方的空白区。
             空白处右键 => 针对当前目录的操作;点空白 => 清空选中。
             列头那一行也能右键 —— 列表填满时下面没有空白可点。 -->
        <div class="list-body" ref="listEl" @mousedown="onListMouseDown">
          <ul class="file-list" @contextmenu.self="onBlankContextMenu">
            <!-- 列头:名称 / 大小 / 修改时间。
                 列头整行都是"空白",右键它等同于右键列表空白处。
                 最后那个空 span 是拖拽手柄列的占位 ——
                 行有 4 列,列头只有 3 个可见标题,不补占位的话
                 "修改时间"会被挤到第 4 列的位置,和下面的时间对不齐 -->
            <li v-if="displayItems.length" class="col-head" @contextmenu.prevent="onBlankContextMenu">
              <span class="col-name">名称</span>
              <button
                type="button"
                class="col-size size-toggle"
                :title="sizeMode === 'bytes' ? '当前按占用大小显示,点击/右键可切换' : '当前按项数显示,点击/右键可切换'"
                @click.stop="onSizeModeContextMenu($event)"
                @contextmenu.stop.prevent="onSizeModeContextMenu($event)"
              >大小</button>
              <button
                type="button"
                class="col-time time-toggle"
                :class="{ 'time-right': timeMode === 'relative' }"
                :title="timeMode === 'relative' ? '当前按相对时间显示,点击/右键可切换' : '当前按绝对时间显示,点击/右键可切换'"
                @click.stop="onTimeModeContextMenu($event)"
                @contextmenu.stop.prevent="onTimeModeContextMenu($event)"
              >修改时间</button>
              <span class="col-handle-gap" aria-hidden="true"></span>
            </li>
            <!-- data-path 给框选用:框选时遍历这些 li 量位置。
                 列表按 displayBlocks 渲染:散项各自一个 li,
                 同组的连续项包进一个 .group-box,框上带组名和颜色 -->
            <template v-for="(block, bi) in displayBlocks" :key="bi">
              <!-- 组:外层一圈彩色边框,顶部一条带组名的小标签。
                   组操作全部从这条横幅的右键进 —— 组内项目右键只做文件操作,
                   免得同一个菜单里混着"这一项的"和"这个组的"两套语义 -->
              <li
                v-if="block.type === 'group'"
                class="group-box"
                :class="{ dragging: dragPayload?.type === 'group' && dragPayload.groupId === block.group.id }"
                :style="{ borderColor: block.group.color }"
                :ref="bindBlock(bi)"
              >
                <div
                  class="group-head"
                  @contextmenu.prevent="onGroupContextMenu($event, block.group)"
                >
                  <span
                    class="group-name"
                    :style="{ color: block.group.color }"
                    :title="block.group.collapsed ? '双击展开' : '双击折叠'"
                    @dblclick.stop="toggleGroupCollapsed(block.group)"
                  >
                    {{ block.group.name }}
                  </span>
                  <span class="group-count">{{ block.items.length }} 项</span>
                  <button
                    type="button"
                    class="group-collapse"
                    :title="block.group.collapsed ? '展开分组' : '折叠分组'"
                    @click.stop="toggleGroupCollapsed(block.group)"
                  >{{ block.group.collapsed ? '▸' : '▾' }}</button>
                  <span
                    class="drag-handle"
                    title="拖动调整整个组的位置"
                    @mousedown.stop.prevent="onGroupHeadDragStart($event, block.group)"
                    @click.stop
                  >⋮⋮</span>
                </div>
                <div class="group-items" v-show="!block.group.collapsed">
                  <div
                    v-for="item in block.items"
                    :key="item.fullPath"
                    class="row"
                    :data-path="item.fullPath"
                    :class="{ selected: selectedPaths.has(item.fullPath), 'drop-target': dropTargetPath === item.fullPath }"
                    @mousedown="onRowMouseDown($event, item)"
                    @dragover="onRowDragOver($event, item)"
                    @dragleave="onRowDragLeave($event, item)"
                    @drop="onRowDrop($event, item)"
                    @click="selectItem(item, $event)"
                    @dblclick="openItem(item)"
                    @contextmenu="onItemContextMenu($event, item)"
                  >
                    <span class="col-name">
                      <img v-if="item.icon" :src="item.icon" width="16" height="16" class="icon" />
                      <!-- 盘符用和树里同款的硬盘小图标,不用 emoji:
                           "🖴" 这种字形很多字体没有,会显示成豆腐块 -->
                      <svg
                        v-else-if="isDrivePath(item.fullPath)"
                        class="icon-drive"
                        viewBox="0 0 16 16"
                        width="16"
                        height="16"
                        aria-hidden="true"
                      >
                        <path
                          d="M3 4.5h10a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"
                          fill="currentColor"
                        />
                        <rect x="4" y="8.1" width="8" height="0.9" fill="var(--bg)" opacity="0.55" />
                        <circle cx="11.4" cy="10.4" r="0.85" fill="var(--bg)" opacity="0.85" />
                      </svg>
                      <span v-else class="icon-emoji">{{ item.isDirectory ? '📁' : '📄' }}</span>
                      <input
                        v-if="renamingPath === item.fullPath"
                        :ref="setRenameInput"
                        v-model="renameValue"
                        class="rename-input"
                        @click.stop
                        @dblclick.stop
                        @mousedown.stop
                        @contextmenu.stop
                        @keydown.enter.prevent="commitRename"
                        @keydown.esc.prevent="cancelRename"
                        @blur="commitRename"
                      />
                      <span v-else class="name-text">{{ item.name }}</span>
                      <span
                        v-if="renamingPath !== item.fullPath && noteOf(item)"
                        class="item-note"
                        :title="noteOf(item)"
                      >{{ noteOf(item) }}</span>
                    </span>
                    <span class="col-size">{{ sizeLabel(item) }}</span>
                    <span class="col-time" :class="{ 'time-right': timeMode === 'relative' }" :title="timeMode === 'relative' ? formatTimeAbsolute(item.mtime) : ''">{{ formatTime(item.mtime) }}</span>
                    <!-- 拖拽手柄放在整行最右端(修改时间后面),不占名称列宽度 -->
                    <span
                      class="drag-handle"
                      title="拖动调整组内顺序"
                      @mousedown.stop.prevent="onHandleDragStart($event, item)"
                      @click.stop
                    >⋮⋮</span>
                  </div>
                </div>
              </li>
              <!-- 散项 -->
              <li
                v-else
                :data-path="block.item.fullPath"
                :class="{
                  selected: selectedPaths.has(block.item.fullPath),
                  dragging: dragPayload?.type === 'item' && dragPayload.name === block.item.name,
                  'drop-target': dropTargetPath === block.item.fullPath
                }"
                :ref="bindBlock(bi)"
                @mousedown="onRowMouseDown($event, block.item)"
                @dragover="onRowDragOver($event, block.item)"
                @dragleave="onRowDragLeave($event, block.item)"
                @drop="onRowDrop($event, block.item)"
                @click="selectItem(block.item, $event)"
                @dblclick="openItem(block.item)"
                @contextmenu="onItemContextMenu($event, block.item)"
              >
                <span class="col-name">
                  <img v-if="block.item.icon" :src="block.item.icon" width="16" height="16" class="icon" />
                  <svg
                    v-else-if="isDrivePath(block.item.fullPath)"
                    class="icon-drive"
                    viewBox="0 0 16 16"
                    width="16"
                    height="16"
                    aria-hidden="true"
                  >
                    <path
                      d="M3 4.5h10a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"
                      fill="currentColor"
                    />
                    <rect x="4" y="8.1" width="8" height="0.9" fill="var(--bg)" opacity="0.55" />
                    <circle cx="11.4" cy="10.4" r="0.85" fill="var(--bg)" opacity="0.85" />
                  </svg>
                  <span v-else class="icon-emoji">{{ block.item.isDirectory ? '📁' : '📄' }}</span>
                  <input
                    v-if="renamingPath === block.item.fullPath"
                    :ref="setRenameInput"
                    v-model="renameValue"
                    class="rename-input"
                    @click.stop
                    @dblclick.stop
                    @mousedown.stop
                    @contextmenu.stop
                    @keydown.enter.prevent="commitRename"
                    @keydown.esc.prevent="cancelRename"
                    @blur="commitRename"
                  />
                  <span v-else class="name-text">{{ block.item.name }}</span>
                  <span
                    v-if="renamingPath !== block.item.fullPath && noteOf(block.item)"
                    class="item-note"
                    :title="noteOf(block.item)"
                  >{{ noteOf(block.item) }}</span>
                </span>
                <span class="col-size">{{ sizeLabel(block.item) }}</span>
                <span class="col-time" :class="{ 'time-right': timeMode === 'relative' }" :title="timeMode === 'relative' ? formatTimeAbsolute(block.item.mtime) : ''">{{ formatTime(block.item.mtime) }}</span>
                <!-- 拖拽手柄放在整行最右端(修改时间后面),不占名称列宽度 -->
                <span
                  class="drag-handle"
                  title="拖动调整顺序"
                  @mousedown.stop.prevent="onHandleDragStart($event, block.item)"
                  @click.stop
                >⋮⋮</span>
              </li>
            </template>
          </ul>
          <!-- 排列模式下的插入线:一条横贯列表的蓝线,表示松手后会插到这里 -->
          <div v-if="dropLineStyle" class="drop-line" :style="dropLineStyle"></div>
          <!-- 列表区域大片空白也要能右键,所以给 ul 加一个撑满高度的容器 -->
          <div class="blank-filler" @contextmenu.prevent="onBlankContextMenu"></div>
        </div>

        <!-- 右侧预览栏:文件夹显示内容清单(可配置备注/大小/时间),
             图片/文本文件直接预览内容;右键预览栏改配置 -->
        <aside v-if="previewTarget" class="preview" @contextmenu.prevent="onPreviewContextMenu">
          <div class="preview-head">
            <span class="preview-title" :title="previewTarget.fullPath">{{ previewTarget.name }}</span>
            <span v-if="previewTarget.isDirectory" class="preview-count">
              {{ previewLoading ? '…' : previewError ? '' : previewItems.length + ' 项' }}
            </span>
          </div>
          <div v-if="previewTarget.isDirectory && noteOf(previewTarget)" class="preview-note" :title="noteOf(previewTarget)">{{ noteOf(previewTarget) }}</div>

          <!-- 文件预览:图片直接渲染,文本按行显示 -->
          <template v-if="!previewTarget.isDirectory">
            <div v-if="previewImageUrl" class="preview-image-wrap">
              <img :src="previewImageUrl" class="preview-image" :alt="previewTarget.name" />
            </div>
            <template v-else>
              <div v-if="previewTextLoading" class="preview-tip">读取中…</div>
              <div v-else-if="previewFileError" class="preview-tip">{{ previewFileError }}</div>
              <div v-else-if="isMarkdownFile(previewTarget)" class="preview-md" v-html="previewMarkdownHtml"></div>
              <pre v-else class="preview-text">{{ previewText }}</pre>
              <div v-if="previewTextInfo" class="preview-text-foot">
                {{ previewTextInfo.truncated ? '内容过长已截断，' : '' }}{{ formatSize(previewTextInfo.size) }}
              </div>
            </template>
          </template>

          <!-- 文件夹内容清单 -->
          <template v-else>
            <div v-if="previewLoading" class="preview-tip">读取中…</div>
            <div v-else-if="previewError" class="preview-tip">{{ previewError }}</div>
            <div v-else-if="previewItems.length === 0" class="preview-tip">文件夹是空的</div>
            <div v-else class="preview-list">
            <!-- 按块渲染:组显示成带颜色的框 + 组名,散项单独一行。
                 和主列表共用 buildBlocks,分组的表现一致 -->
            <template v-for="(block, bi) in previewBlocks" :key="bi">
              <div v-if="block.type === 'group'" class="preview-group" :style="{ borderColor: block.group.color }">
                <div class="preview-group-head">
                  <span class="preview-group-name" :style="{ color: block.group.color }">
                    {{ block.group.name }}
                  </span>
                  <span class="preview-group-count">{{ block.items.length }} 项</span>
                </div>
                <div
                  v-for="it in block.items"
                  :key="it.fullPath"
                  class="preview-item"
                  :title="it.name"
                >
                  <img v-if="it.icon" :src="it.icon" width="16" height="16" class="icon" />
                  <span v-else class="icon-emoji">{{ it.isDirectory ? '📁' : '📄' }}</span>
                  <span class="preview-name">{{ it.name }}</span>
                  <span v-if="previewItemNote(it)" class="preview-item-note" :title="previewItemNote(it)">{{ previewItemNote(it) }}</span>
                  <span v-if="previewItemSize(it)" class="preview-meta">{{ previewItemSize(it) }}</span>
                  <span v-if="previewItemTime(it)" class="preview-meta">{{ previewItemTime(it) }}</span>
                </div>
              </div>
              <div v-else class="preview-item" :title="block.item.name">
                <img v-if="block.item.icon" :src="block.item.icon" width="16" height="16" class="icon" />
                <span v-else class="icon-emoji">{{ block.item.isDirectory ? '📁' : '📄' }}</span>
                <span class="preview-name">{{ block.item.name }}</span>
                <span v-if="previewItemNote(block.item)" class="preview-item-note" :title="previewItemNote(block.item)">{{ previewItemNote(block.item) }}</span>
                <span v-if="previewItemSize(block.item)" class="preview-meta">{{ previewItemSize(block.item) }}</span>
                <span v-if="previewItemTime(block.item)" class="preview-meta">{{ previewItemTime(block.item) }}</span>
              </div>
            </template>
            </div>
          </template>
        </aside>
        </div>
      </div>
    </div>

    <!-- 框选矩形。fixed 定位 + 不挡鼠标,拖到哪画到哪 -->
    <div v-if="marqueeStyle" class="marquee" :style="marqueeStyle"></div>

    <!-- 右键菜单:fixed 定位,不会被 overflow 裁掉 -->
    <ContextMenu
      :show="menuShow"
      :x="menuPos.x"
      :y="menuPos.y"
      :items="menuItems"
      @select="onMenuSelect"
      @toggle-select="onMenuToggleSelect"
      @form-submit="onMenuFormSubmit"
      @close="onMenuClose"
    />

    <!-- 通用模态框:输入名字 / 确认删除 / 选择冲突处理 -->
    <Modal
      :show="modal.show"
      :title="modal.title"
      :message="modal.message"
      :default-value="modal.defaultValue"
      :confirm-text="modal.confirmText"
      :danger="modal.danger"
      :validate="modal.validate"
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
  /* 铺在 --accent 背景上的文字色。浅色主题下强调色是深蓝,配白字 */
  --accent-text: #ffffff;
  /* 强调色按钮悬停/按下时的底色。
     不用 filter: brightness() 整片提亮 —— 那样蓝色会发白发飘。
     这里只把色相往白/黑方向挪一点点:色相不变、亮度微调,反馈柔和。 */
  --accent-hover: color-mix(in srgb, #fff 12%, #0a6ed1);
  --accent-active: color-mix(in srgb, #000 8%, #0a6ed1);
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
    /* 深色下强调色是亮蓝,白字对比不够,改用深色字 */
    --accent-text: #0b1c2c;
    /* 深色主题下的柔和反馈。亮蓝本身够亮,提白幅度要更小 */
    --accent-hover: color-mix(in srgb, #fff 10%, #4fa3f7);
    --accent-active: color-mix(in srgb, #000 10%, #4fa3f7);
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
/* 管理员模式标识 */
.admin-badge {
  margin-left: 8px;
  padding: 1px 6px;
  border-radius: 3px;
  background: var(--accent);
  color: var(--accent-text);
  font-size: 11px;
  flex-shrink: 0;
}
/* ===== 工具栏上的排序方案切换 ===== */
/* 一套方案一个按钮,tabs 横向排开。方案多了会超出工具栏宽度,
   所以给容器 overflow-x: auto,能横向滚动而不是把工具栏撑破。 */
.scheme-switch {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  flex: 1;
}
.scheme-tabs {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-hover);
  overflow-x: auto;
  min-width: 0;
  /* 隐藏滚动条,方案多的时候靠滚轮/拖动横滚,免得工具栏变高 */
  scrollbar-width: none;
}
.scheme-tabs::-webkit-scrollbar {
  display: none;
}
.scheme-btn {
  flex-shrink: 0;
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
  max-width: 160px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.scheme-btn:hover:not(.active) {
  background: var(--bg);
  border-color: var(--text-dim);
}
.scheme-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
  cursor: default;
}
/* 当前方案已经在用了,悬停保持原样 —— 光标是 default,本身就在说"点了没用"。
   这条必须显式写:App.vue 里的全局 `button:hover:not(:disabled)` 优先级是 (0,2,1),
   比 .scheme-btn.active[data-v-xxx] 的 (0,2,0) 高一级,不写就会被覆盖成灰色。 */
.scheme-btn.active:hover {
  background: var(--accent);
  border-color: var(--accent);
}
/* 新建方案的小方按钮 */
.scheme-add {
  flex-shrink: 0;
  padding: 3px 8px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.scheme-add:hover {
  background: var(--bg-hover);
  border-color: var(--text-dim);
}
/* ===== 拖拽手柄 ===== */
/* 每行名称列右端一个小抓手(⋮⋮),按住它才能拖。
   不靠"模式开关"区分,靠"按在哪"区分:普通点击行是选中/打开,
   按在手柄上才是调整顺序。
   默认隐藏(只占位不显示),鼠标悬停那一行才浮出来,静态列表更干净。 */
.drag-handle {
  flex-shrink: 0;
  width: 14px;
  color: var(--text-dim);
  font-size: 11px;
  line-height: 1;
  letter-spacing: -1px;
  text-align: center;
  cursor: grab;
  user-select: none;
  opacity: 0;
  transition: opacity 0.1s ease;
}
/* 悬停到行上时手柄显现 */
.file-list li:hover > .drag-handle,
.group-items .row:hover > .drag-handle,
.group-head:hover > .drag-handle {
  opacity: 1;
}
.drag-handle:hover {
  color: var(--text);
}
.drag-handle:active {
  cursor: grabbing;
}

/* 正在被拖的东西半透明,让用户知道"它正跟着鼠标" */
.file-list li.dragging,
.file-list li.group-box.dragging {
  opacity: 0.45;
}
/* 插入线:一条横贯列表的蓝线,标出松手后会插到哪。
   fixed 定位,坐标来自目标块的实际位置;pointer-events: none 免得挡住鼠标。
   左右范围由 dropLineStyle 按 listEl 的实际位置算,不写死 ——
   侧边栏收/展时列表宽度会变,写死会错位 */
.drop-line {
  position: fixed;
  height: 2px;
  margin-top: -1px;
  background: var(--accent);
  z-index: 60;
  pointer-events: none;
  box-shadow: 0 0 4px var(--accent);
}
/* ===== 隐藏文件开关 ===== */
/* 和方案切换器同一套视觉:分段控件 + 一个高亮块。
   亮蓝(accent 实心)= 这类文件正在显示,暗色 = 隐藏。 */
.show-switch {
  display: inline-flex;
  gap: 2px;
  padding: 2px;
  margin-left: 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-hover);
  flex-shrink: 0;
}
.show-btn {
  padding: 3px 10px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  font-size: 12px;
  white-space: nowrap;
  cursor: pointer;
}
.show-btn:hover:not(.active) {
  background: var(--bg);
  border-color: var(--text-dim);
  color: var(--text);
}
.show-btn.active {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}
/* 已打开的开关还能点(点一下关掉),所以悬停要给反馈。
   和提交按钮同一套:只叠一层淡白,色相不变、亮度微升。
   必须显式写,否则会被全局 button:hover 覆盖成灰色。 */
.show-btn.active:hover {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
/* 列表容器:包住 ul 和下方空白区,框选在这一层起。
   position: relative 只是给框选矩形做参照,矩形本身是 fixed 的。
   宽度上限 75vw:名称列(含备注)需要更多空间,列表整体占 3/4 屏,
   剩下 1/4 给预览栏也够用。min-width:0 让它在窗口变窄时能被压缩 */
.list-body {
  flex: 1;
  min-width: 0;
  max-width: 75vw;
  min-height: 0;
  display: flex;
  flex-direction: column;
  /* 滚动发生在这一层：.list-row 是 overflow:hidden 的横向容器，
     .list 本身高度和内容相等，滚轮滚不动。
     必须有 overflow-y:auto 内容多时才能滚 */
  overflow-y: auto;
}
/* 框选矩形。fixed 定位跟着鼠标走;
   pointer-events: none 必须加 —— 否则框自己会挡住 mousemove,
   鼠标一进入矩形区域就收不到事件,框立刻卡住不动 */
.marquee {
  position: fixed;
  z-index: 50;
  pointer-events: none;
  border: 1px solid var(--accent);
  background: color-mix(in srgb, var(--accent) 15%, transparent);
  border-radius: 1px;
}
/* 列表下方的空白填充区,让整个列表区域都能右键。
   flex-shrink: 0 很关键:列表很长时 flex 容器会优先压缩这块空白,
   压到 0 高度后就完全点不到了 —— 而"右键空白处调排序"正是靠它。
   宁可让整个区域滚动,也不能让这块空白消失。 */
.blank-filler {
  flex: 1 0 auto;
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
/* 列表 + 预览的横向容器。
   .list 本身保持纵向 —— 它里面还有 path-bar 和 toolbar,
   直接改 .list 的方向会把那两样也挤到一行去(踩过)。 */
.list-row {
  display: flex;
  flex-direction: row;
  align-items: stretch;
  gap: 8px;
  width: 100%;
  flex: 1;
  min-height: 0;
  overflow: hidden;
}
/* 列表本身要占满宽度,只有工具栏保持内容宽度 */
.list > ul {
  width: 100%;
}

/* ===== 右侧预览栏 ===== */
.preview {
  flex-shrink: 0;
  width: 260px;
  display: flex;
  flex-direction: column;
  min-height: 0;
  margin-top: 8px;
  border: 1px solid var(--border);
  border-radius: 4px;
  background: var(--bg-hover);
  overflow: hidden;
}
.preview-head {
  display: flex;
  align-items: baseline;
  gap: 6px;
  padding: 5px 8px;
  border-bottom: 1px solid var(--border);
  flex-shrink: 0;
}
.preview-title {
  font-size: 12px;
  font-weight: 600;
  color: var(--text);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.preview-count {
  font-size: 11px;
  color: var(--text-dim);
  flex-shrink: 0;
  margin-left: auto;
}
/* 预览栏里显示的文件夹备注(同样单行省略) */
.preview-note {
  padding: 4px 8px 0;
  color: var(--text-dim);
  font-size: 11px;
  line-height: 1.4;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex-shrink: 0;
}
.preview-tip {
  padding: 10px 8px;
  font-size: 12px;
  color: var(--text-dim);
}
.preview-list {
  list-style: none;
  margin: 0;
  padding: 2px 0;
  overflow-y: auto;
  min-height: 0;
  flex: 1;
}
.preview-item {
  display: flex;
  align-items: center;
  gap: 4px;
  padding: 3px 8px;
  font-size: 12px;
  color: var(--text);
}
.preview-item:hover {
  background: var(--bg-selected);
}
.preview-item .icon-emoji,
.preview-item .icon-drive {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--arrow);
}
.preview-name {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.preview-meta {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--text-dim);
}
/* 预览条目上的备注:灰色小字,超长省略(和主列表的 .item-note 同风格) */
.preview-item-note {
  flex-shrink: 1;
  min-width: 0;
  font-size: 11px;
  color: var(--text-dim);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
/* 图片预览:按容器宽度缩放,不裁切 */
.preview-image-wrap {
  padding: 8px;
  overflow: auto;
  flex: 1;
  min-height: 0;
  display: flex;
  align-items: flex-start;
  justify-content: center;
}
.preview-image {
  max-width: 100%;
  max-height: none;
}
/* 文本预览:等宽字体,纵向滚动 */
/* Markdown 渲染区:窄栏也能读的排版 */
.preview-md {
  padding: 4px 2px 10px;
  font-size: 13px;
  line-height: 1.65;
  color: var(--text);
  word-break: break-word;
  overflow-wrap: anywhere;
}
.preview-md :deep(.md-p) {
  margin: 0 0 8px;
}
.preview-md :deep(.md-h) {
  margin: 12px 0 6px;
  line-height: 1.35;
  font-weight: 600;
}
.preview-md :deep(.md-h1) { font-size: 17px; }
.preview-md :deep(.md-h2) { font-size: 15px; }
.preview-md :deep(.md-h3) { font-size: 14px; }
.preview-md :deep(.md-h4),
.preview-md :deep(.md-h5),
.preview-md :deep(.md-h6) { font-size: 13px; color: var(--text-dim); }
.preview-md :deep(.md-h:first-child) { margin-top: 0; }
.preview-md :deep(.md-list) {
  margin: 0 0 8px;
  padding-left: 20px;
}
.preview-md :deep(.md-list .md-list) {
  margin: 2px 0;
}
.preview-md :deep(li) {
  margin: 2px 0;
}
.preview-md :deep(li > input[type='checkbox']) {
  margin-right: 4px;
  vertical-align: -1px;
}
.preview-md :deep(.md-quote) {
  margin: 0 0 8px;
  padding: 2px 0 2px 10px;
  border-left: 3px solid var(--border);
  color: var(--text-dim);
}
.preview-md :deep(.md-code) {
  position: relative;
  margin: 0 0 8px;
  padding: 8px 10px;
  background: var(--bg-hover);
  border-radius: 6px;
  overflow-x: auto;
  font-size: 12px;
  line-height: 1.55;
  white-space: pre;
}
/* 代码块右上角标出语言 */
.preview-md :deep(.md-code[data-lang]::before) {
  content: attr(data-lang);
  position: absolute;
  top: 2px;
  right: 6px;
  font-size: 10px;
  color: var(--text-dim);
  text-transform: uppercase;
  letter-spacing: 0.4px;
}
.preview-md :deep(.md-inline-code) {
  padding: 1px 4px;
  background: var(--bg-hover);
  border: 1px solid var(--border);
  border-radius: 3px;
  font-size: 12px;
  font-family: Consolas, 'Courier New', monospace;
}
.preview-md :deep(.md-hr) {
  margin: 12px 0;
  border: 0;
  border-top: 1px solid var(--border);
}
.preview-md :deep(.md-table-wrap) {
  overflow-x: auto;
  margin: 0 0 8px;
}
.preview-md :deep(.md-table) {
  border-collapse: collapse;
  font-size: 12px;
  width: 100%;
}
.preview-md :deep(.md-table th),
.preview-md :deep(.md-table td) {
  border: 1px solid var(--border);
  padding: 3px 6px;
  text-align: left;
  vertical-align: top;
}
.preview-md :deep(.md-table th) {
  background: var(--bg-hover);
  font-weight: 600;
}
.preview-md :deep(.md-link) {
  color: var(--accent, #4a9eff);
  text-decoration: underline;
}
.preview-md :deep(.md-link-bad) {
  color: var(--text-dim);
  text-decoration: line-through;
}
.preview-md :deep(.md-img) {
  max-width: 100%;
  border-radius: 4px;
  margin: 4px 0;
}

.preview-text {
  margin: 0;
  padding: 8px;
  flex: 1;
  min-height: 0;
  overflow: auto;
  font-family: Consolas, 'Courier New', monospace;
  font-size: 12px;
  line-height: 1.5;
  color: var(--text);
  white-space: pre;
  user-select: text;
}
.preview-text-foot {
  flex-shrink: 0;
  padding: 3px 8px;
  border-top: 1px solid var(--border);
  font-size: 11px;
  color: var(--text-dim);
}
/* ===== 预览栏里的分组 ===== */
/* 和主列表的组框同一套表现:彩色描边 + 组名带颜色。
   预览栏窄(260px),所以字号和间距比主列表小一号。 */
.preview-group {
  margin: 2px 6px 3px;
  border: 1px solid;
  border-radius: 3px;
  overflow: hidden;
}
.preview-group-head {
  display: flex;
  align-items: baseline;
  gap: 5px;
  padding: 2px 6px;
  background: color-mix(in srgb, currentColor 8%, transparent);
}
.preview-group-name {
  font-size: 11px;
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
.preview-group-count {
  font-size: 10px;
  color: var(--text-dim);
  flex-shrink: 0;
  margin-left: auto;
}
.preview-group .preview-item {
  padding-left: 8px;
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
/* 面包屑容器。
   overflow: hidden 让路径太长时右边被裁掉而不是撑破布局 ——
   和资源管理器一样,窗口窄了后面的段会看不见,但前面的盘符始终在。 */
.path-crumbs {
  flex: 1;
  display: flex;
  align-items: center;
  gap: 1px;
  min-width: 0; /* flex 子项要能收缩,否则 overflow 不生效 */
  overflow: hidden;
  padding: 1px 0;
  cursor: text; /* 点空白进入编辑,光标给成文本样式,提示这里能输入 */
  user-select: none;
}
/* 每一段路径。用 button 是为了天然可聚焦、可回车触发,但要把按钮样式全清掉 */
.crumb {
  flex-shrink: 0;
  padding: 1px 5px;
  border: none;
  border-radius: 3px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  line-height: 1.4;
  white-space: nowrap;
  cursor: pointer;
  /* 名字很长的段(比如"个性化资源管理器软件")单独限宽,超了显示省略号 */
  max-width: 260px;
  overflow: hidden;
  text-overflow: ellipsis;
}
.crumb:hover {
  background: var(--bg-hover);
}
/* 当前所在目录:加粗一点,一眼看出"我在哪"。
   仍然可点,但点了没反应(见 gotoSegment 里的判断)。 */
.crumb.current {
  font-weight: 600;
  color: var(--text);
}
.crumb.current:hover {
  background: transparent; /* 当前段悬停不变色,避免误导"点了会跳" */
  cursor: default;
}
/* 段之间的 › 分隔符 */
.crumb-sep {
  flex-shrink: 0;
  color: var(--text-dim);
  font-size: 13px;
  line-height: 1;
  user-select: none;
}
/* 吃掉剩余宽度的空白区:点它进入编辑态。
   必须 flex: 1,否则它宽度为 0 点不中。 */
.crumb-filler {
  flex: 1;
  min-width: 12px; /* 至少留一点宽度,保证路径再长也有地方可点 */
  align-self: stretch;
  cursor: text;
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

/* ===== 文件列表的四列布局 ===== */
/* 用 grid 让名称/大小/时间对齐,而不是靠内容自己撑开。
   名称列 1fr 自适应剩余宽度,大小和时间列固定像素。
   第四列是拖拽手柄的预留位:固定 16px,永远存在 ——
   手柄本身是 opacity 0/1 切换,如果列宽也跟着变,
   鼠标进出每一行时名字和时间都会左右抖动。
   列头(col-head)只有三个 span,它自然也占前三列,第四列空着。 */
.file-list li {
  display: grid;
  grid-template-columns: 1fr 90px 130px 16px;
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
/* 行内重命名输入框:盖在名字的位置上,尺寸贴着行高,
   边框用强调色让"正在编辑"一眼可辨 */
.rename-input {
  flex: 1;
  min-width: 0;
  font: inherit;
  font-size: 12px;
  padding: 0 3px;
  border: 1px solid var(--accent);
  border-radius: 2px;
  background: var(--bg);
  color: var(--text);
  outline: none;
  user-select: text;
}
/* 名字单独包一层,才能在 flex 里正确省略而不是把图标挤走 */
.file-list .name-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
}
/* 文件夹备注:像 GitHub 仓库描述那样跟在名字后面,浅灰、单行、超长省略 */
.file-list .item-note {
  flex: 1 1 0;
  min-width: 0;
  margin-left: 8px;
  color: var(--text-dim);
  font-size: 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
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
/* "大小"表头同样是可点击/可右键的按钮:切换项数 / 占用大小 */
.file-list .size-toggle {
  background: transparent;
  border: 0;
  padding: 0;
  font: inherit;
  font-size: 12px;
  color: inherit;
  text-align: right;
  cursor: pointer;
}
.file-list .size-toggle:hover:not(:disabled) {
  background: transparent;
  color: var(--text);
}
/* 相对时间文字短,靠右对齐和绝对时间的视觉重心一致。
   列头按钮的 .time-toggle 也是 (0,2,0) 且写在后面会覆盖,
   所以这里对按钮用三级类抬高优先级 */
.file-list .col-time.time-right,
.file-list .time-toggle.time-right {
  text-align: right;
}
/* "修改时间"表头是可点击/可右键的按钮:切换绝对时间 / 相对时间 */
.file-list .time-toggle {
  background: transparent;
  border: 0;
  padding: 0;
  font: inherit;
  font-size: 12px;
  color: inherit;
  text-align: left;
  cursor: pointer;
}
.file-list .time-toggle:hover:not(:disabled) {
  background: transparent;
  color: var(--text);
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
/* 列表里的盘符图标。尺寸和文件夹 emoji 一致,保证文字左边对得齐 */
.file-list .icon-drive {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  margin-right: 2px;
  color: var(--arrow);
}
/* 树的顶层 ul/li 只做结构,不要列表符号、不要内边距 */
.tree-list,
.tree-list > li {
  list-style: none;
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

/* ===== 分组框 ===== */
/* 一组是一个带颜色边框的块,顶部有组名。组内的行用 .row,
   样式和普通 li 保持一致,这样组内组外的行看起来是同一套排版。 */
.file-list li.group-box {
  list-style: none;
  cursor: default;
  /* 必须覆盖掉 .file-list li 的 display: grid —— 组框是"容器里的容器",
     里面要放组头 + 一列行,套在 grid 里会被压成三个列位那么宽。
     这是这次分组功能里唯一一处和列表三列布局冲突的地方。 */
  display: block;
  grid-template-columns: none;
  /* 组框本身不响应悬停高亮:鼠标划过组框空白处不该整块变灰 */
  padding: 0;
  margin: 2px 0 4px;
  border: 1px solid;
  border-radius: 4px;
  /* 用半透明色做底色,深浅主题下都能让边框显得"圈住了一块区域" */
  background: color-mix(in srgb, currentColor 4%, transparent);
  overflow: hidden;
}
.file-list li.group-box:hover {
  background: color-mix(in srgb, currentColor 4%, transparent);
}
/* 组头:一条比边框略深的色带,里面写组名和项数。
   用和组内行完全相同的四列网格(1fr 90px 130px 16px),
   手柄落在第 4 列,和普通行的拖拽手柄左右对齐 */
.group-head {
  display: grid;
  grid-template-columns: 1fr 90px 130px 16px;
  gap: 8px;
  align-items: center;
  padding: 2px 8px;
  font-size: 12px;
  background: color-mix(in srgb, currentColor 8%, transparent);
  user-select: none;
}
.group-name {
  font-weight: 600;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  min-width: 0;
  cursor: default;
}
.group-count {
  color: var(--text-dim);
  font-size: 11px;
  flex-shrink: 0;
  text-align: right; /* 和下面的"大小"值右对齐 */
}
/* 折叠按钮:靠在第 3 列右缘,紧挨第 4 列的手柄 */
.group-collapse {
  justify-self: end;
  background: transparent;
  border: 0;
  padding: 0 2px;
  color: var(--text-dim);
  font: inherit;
  font-size: 11px;
  line-height: 1;
  cursor: pointer;
}
.group-collapse:hover {
  color: var(--text);
}
.group-head > .drag-handle {
  justify-self: end;
}
/* 拖拽落点高亮:文件夹行被悬停时亮出"可放进这里" */
.drop-target {
  outline: 2px dashed var(--accent);
  outline-offset: -2px;
  background: var(--bg-selected) !important;
}

/* 组内每一行,排版对齐普通 li */
.group-items .row {
  display: grid;
  grid-template-columns: 1fr 90px 130px 16px;
  gap: 8px;
  align-items: center;
  padding: 4px 8px;
  cursor: pointer;
  user-select: none;
}
.group-items .row:hover {
  background: var(--bg-hover);
}
.group-items .row.selected,
.group-items .row.selected:hover {
  background: var(--bg-selected);
}
.group-items .row .icon {
  vertical-align: middle;
  margin-right: 2px;
}
</style>
