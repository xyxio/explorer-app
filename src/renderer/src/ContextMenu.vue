<script setup>
// 右键菜单组件。
// 定位方式:菜单渲染在 body 下用 fixed 定位,坐标来自鼠标点击位置。
// 如果直接放在列表里用 absolute,会被父容器的 overflow 裁掉。

import { computed, onMounted, onUnmounted, nextTick, ref, watch } from 'vue'

const props = defineProps({
  show: { type: Boolean, default: false },
  // 鼠标点击位置(视口坐标)
  x: { type: Number, default: 0 },
  y: { type: Number, default: 0 },
  // 菜单项:[{ key, label, disabled, danger, separator }]
  // separator: true 表示这是一条分隔线,不需要 key
  // form: { submitText, fields, validate } 表示这是一块内嵌表单(输入框 + 提交按钮)
  // toggle: { label, checked, paths, title } 菜单内嵌开关按钮(如"隐藏"):
  //   checked 决定是否蓝色填充;点击只发 toggle-select,不关闭菜单
  items: { type: Array, default: () => [] }
})

const emit = defineEmits(['select', 'close', 'form-submit', 'toggle-select'])

const menuEl = ref(null)
// 调整后的位置:防止菜单超出窗口边界
const pos = ref({ x: 0, y: 0 })

const visibleItems = computed(() => props.items)

// ===== 内嵌表单 =====
// formValues 存每个字段的当前值,key 是字段名。
// formHint 存校验不通过时的提示,提交成功就清空。
const formValues = ref({})
const formHint = ref('')

// 判断是不是合法的 16 进制颜色。只用来决定色块"显示颜色"还是"显示斜纹",
// 真正的校验交给父组件定义的 form.validate
const HEX_RE = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/
const isHexColor = (v) => HEX_RE.test((v || '').trim())

// 菜单刚打开的时间戳。
// 真实右键的事件顺序是 mousedown → contextmenu → (mouseup 之后还可能再来一次 mousedown)。
// 菜单是被 contextmenu 打开的,紧随其后的那次 mousedown 会把"刚打开的菜单"
// 当成"点了外面"立刻关掉 —— 表现为右键一闪就消失,看起来像没反应。
// 所以打开后的极短时间内忽略 mousedown。用时间窗而不是标志位:
// 标志位要靠定时器复位,容易在连续操作时错乱。
const openedAt = ref(0)
const IGNORE_MS = 250

watch(
  () => props.show,
  async (v) => {
    if (!v) return
    openedAt.value = Date.now()
    formHint.value = ''
    // 菜单里有内嵌表单的话,按 fields 的 value 初始化输入框
    const formItem = props.items.find((it) => it.form)
    if (formItem) {
      const init = {}
      for (const f of formItem.form.fields) init[f.key] = f.value ?? ''
      formValues.value = init
    }
    // 先按原始坐标放,保证菜单至少出现在点击位置附近
    pos.value = { x: props.x, y: props.y }
    // 等两帧:第一帧把菜单插进 DOM,第二帧才有真实尺寸可量
    await nextTick()
    await nextTick()
    if (!menuEl.value) return
    // 菜单渲染出来后量一下尺寸,超出右/下边界就往外挪
    const rect = menuEl.value.getBoundingClientRect()
    const w = rect.width || 160 // 量不到就给个兜底宽度
    const h = rect.height || 0
    const maxX = Math.max(0, window.innerWidth - w - 4)
    const maxY = Math.max(0, window.innerHeight - h - 4)
    pos.value = {
      x: Math.min(Math.max(0, props.x), maxX),
      y: Math.min(Math.max(0, props.y), maxY)
    }
    // 有内嵌表单就把光标放进第一个输入框并全选,省一次点击
    // 不自动聚焦。
    // 菜单打开时把光标塞进输入框并全选，看着像是"已经进入编辑状态"，
    // 但我们只是打开了菜单，用户可能只是想点"整组上移"。
    // 让用户自己决定要不要点输入框，需要改的时候点一下就是了。
  }
)

const onSelect = (item) => {
  if (item.separator || item.disabled) return
  emit('select', item.key)
  emit('close')
}

// 开关型菜单项(内嵌按钮):点击只发 toggle-select,不关闭菜单 ——
// 切换后用户还能继续点菜单里的其它项
const onToggleClick = (item) => {
  if (item.separator || item.disabled) return
  emit('toggle-select', item.key)
}

// 提交内嵌表单。
// item.form.validate 是父组件给的校验函数:返回值非空字符串表示不通过,
// 那就在菜单里显示提示、不关闭 —— 关掉再让人重开一次太烦。
// 校验通过就把值 emit 出去,由父组件落盘。
const onFormSubmit = (item) => {
  formHint.value = ''
  const values = { ...formValues.value }
  if (typeof item.form.validate === 'function') {
    const msg = item.form.validate(values)
    if (msg) {
      formHint.value = msg
      return
    }
  }
  emit('form-submit', { key: item.key, values })
  emit('close')
}

// 点菜单外面就关闭。用 mousedown 而不是 click,
// 这样点下去的瞬间就消失,不会误触到下面的元素
const onDocMouseDown = (e) => {
  if (!props.show) return
  // 刚打开的这一小会儿不响应:这次 mousedown 属于"打开菜单的那次右键"
  if (Date.now() - openedAt.value < IGNORE_MS) return
  if (menuEl.value && !menuEl.value.contains(e.target)) emit('close')
}
// 右键再点一次也关闭(浏览器会先触发 contextmenu)。
// 关键:打开菜单的那次 contextmenu 事件会继续冒泡到 document,
// 如果这里不区分,它会把刚刚打开的菜单立刻关掉 ——
// 表现就是右键一闪而过、看着像没反应。实际踩过这个坑。
// 用时间窗过滤掉"打开菜单的那一次":打开后极短时间内的 contextmenu 一律忽略。
const onDocContextMenu = (e) => {
  if (!props.show) return
  if (Date.now() - openedAt.value < IGNORE_MS) return
  if (menuEl.value && !menuEl.value.contains(e.target)) emit('close')
}
// 窗口尺寸变化时关闭,避免菜单停在错位的地方
const onResize = () => { if (props.show) emit('close') }
const onEsc = (e) => { if (props.show && e.key === 'Escape') emit('close') }

onMounted(() => {
  document.addEventListener('mousedown', onDocMouseDown)
  document.addEventListener('contextmenu', onDocContextMenu)
  window.addEventListener('resize', onResize)
  window.addEventListener('keydown', onEsc)
})
onUnmounted(() => {
  document.removeEventListener('mousedown', onDocMouseDown)
  document.removeEventListener('contextmenu', onDocContextMenu)
  window.removeEventListener('resize', onResize)
  window.removeEventListener('keydown', onEsc)
})
</script>

<template>
  <div
    v-if="show"
    ref="menuEl"
    class="menu"
    :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
    @contextmenu.prevent
  >
    <template v-for="(item, i) in visibleItems" :key="item.key || 'sep' + i">
      <div v-if="item.separator" class="sep"></div>
      <!-- 内嵌表单:直接在菜单里放输入框 + 一个提交按钮。
           比"点菜单项 -> 弹模态框 -> 输入 -> 确定"少两层交互,
           改个组名这种小操作不值得开一个模态框。 -->
      <div v-else-if="item.form" class="form">
        <label v-for="f in item.form.fields" :key="f.key" class="field">
          <span class="field-label">{{ f.label }}</span>
          <!-- 颜色类字段:输入框左侧挂一个小色块,直接看出当前色值长什么样。
               填的不是合法颜色时色块显示成透明的斜纹,一眼知道写错了。 -->
          <span v-if="f.kind === 'color'" class="field-color-wrap">
            <span
              class="field-color-chip"
              :class="{ invalid: !isHexColor(formValues[f.key]) }"
              :style="isHexColor(formValues[f.key]) ? { background: formValues[f.key] } : null"
              aria-hidden="true"
            ></span>
            <input
              v-model="formValues[f.key]"
              class="field-input field-input-color"
              :placeholder="f.placeholder || ''"
              @keydown.enter.prevent="onFormSubmit(item)"
              @keydown.stop
            />
          </span>
          <input
            v-else
            v-model="formValues[f.key]"
            class="field-input"
            :placeholder="f.placeholder || ''"
            @keydown.enter.prevent="onFormSubmit(item)"
            @keydown.stop
          />
        </label>
        <!-- 校验提示直接写在按钮上方,不跳窗 -->
        <div v-if="formHint" class="form-hint">{{ formHint }}</div>
        <button type="button" class="form-submit" @click="onFormSubmit(item)">
          {{ item.form.submitText || '应用' }}
        </button>
      </div>
      <!-- 内嵌开关按钮:样式模仿工具栏的"隐藏文件"按钮 ——
           平时普通样子,开启后整块蓝色填充白字。点击只切换,不关菜单 -->
      <div v-else-if="item.toggle" class="toggle-row">
        <button
          type="button"
          class="toggle-btn"
          :class="{ on: item.toggle.checked, disabled: item.disabled }"
          role="switch"
          :aria-checked="item.toggle.checked ? 'true' : 'false'"
          :disabled="item.disabled"
          :title="item.toggle.title || ''"
          @click="onToggleClick(item)"
        >
          <svg v-if="item.toggle.shield" class="shield" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 1l6 2.2v5.1c0 3.4-2.4 6-6 6.9-3.6-.9-6-3.5-6-6.9V3.2L8 1z" fill="#f0b429" stroke="#b97f0e" stroke-width="1" /><path d="M5.2 8.2l1.9 1.9 3.7-4" fill="none" stroke="#3b2b05" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>{{ item.toggle.label }}
        </button>
      </div>
      <div
        v-else
        class="item"
        :class="{ disabled: item.disabled, danger: item.danger }"
        @click="onSelect(item)"
      >
        <span class="item-label">
          <!-- UAC 盾牌:这项的操作可能需要管理员权限,提前提醒 -->
          <svg v-if="item.shield" class="shield" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true"><path d="M8 1l6 2.2v5.1c0 3.4-2.4 6-6 6.9-3.6-.9-6-3.5-6-6.9V3.2L8 1z" fill="#f0b429" stroke="#b97f0e" stroke-width="1" /><path d="M5.2 8.2l1.9 1.9 3.7-4" fill="none" stroke="#3b2b05" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" /></svg>
          {{ item.label }}
        </span>
        <span v-if="item.note" class="item-side">{{ item.note }}</span>
      </div>
    </template>
  </div>
</template>

<style scoped>
.menu {
  position: fixed;
  z-index: 900;
  /* 比原来宽一点:顶部有"名称排序 | 自定义排序"两个按钮并排,
     太窄会挤成一行小字 */
  min-width: 200px;
  padding: 4px;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 4px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.25);
  user-select: none;
}
.item {
  padding: 5px 10px;
  font-size: 13px;
  border-radius: 3px;
  cursor: pointer;
  white-space: nowrap;
  /* flex 只为容纳盾牌图标和右侧灰色说明;普通项只有 label,布局不变 */
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}
.item-label {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
/* UAC 盾牌:需要管理员权限的操作提前提醒(仿 Windows 原生菜单) */
.shield {
  flex-shrink: 0;
}
/* 菜单项右侧的灰色补充说明(如"至少保留一套") */
.item-side {
  color: var(--text-dim);
  font-size: 11px;
  flex-shrink: 0;
}
.item:hover {
  background: var(--bg-hover);
}
.item.disabled {
  color: var(--text-dim);
  cursor: default;
}
.item.disabled:hover {
  background: transparent;
}
/* 删除这类不可逆操作用红色标出来 */
.item.danger {
  color: #e5534b;
}
.item.danger:hover {
  background: rgba(229, 83, 75, 0.15);
}
/* ===== 内嵌表单 ===== */
/* 直接在菜单里输入,不再开模态框。
   字段竖着排,标签小字在上、输入框在下,最后一个应用按钮。 */
.form {
  padding: 6px 8px 4px;
  display: flex;
  flex-direction: column;
  gap: 6px;
}
.field {
  display: flex;
  flex-direction: column;
  gap: 2px;
}
.field-label {
  font-size: 11px;
  color: var(--text-dim);
}
.field-input {
  width: 100%;
  box-sizing: border-box;
  padding: 4px 6px;
  background: var(--bg-hover);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 3px;
  font: inherit;
  font-size: 13px;
  outline: none;
  /* 输入框里要能选中文字,菜单整体是 user-select: none */
  user-select: text;
}
.field-input:focus {
  border-color: var(--accent);
}
/* 颜色字段:色块 + 输入框并排。色块盖在输入框左端内侧,
   输入框左边留出空间给色块,免得文字被压住 */
.field-color-wrap {
  position: relative;
  display: block;
}
.field-color-chip {
  position: absolute;
  left: 6px;
  top: 50%;
  transform: translateY(-50%);
  width: 14px;
  height: 14px;
  border-radius: 2px;
  border: 1px solid var(--border);
  pointer-events: none; /* 点色块等于点输入框,不要让色块挡住点击 */
  /* 默认兜底:颜色写错时显示成斜纹,一眼看出"这里有问题" */
  background: repeating-linear-gradient(
    45deg,
    var(--bg) 0 3px,
    var(--text-dim) 3px 6px
  );
}
.field-input-color {
  padding-left: 26px;
}
.form-hint {
  color: var(--err-text);
  font-size: 11px;
  line-height: 1.4;
}
.form-submit {
  padding: 4px 10px;
  background: var(--accent);
  color: var(--accent-text);
  border: 1px solid var(--accent);
  border-radius: 3px;
  font: inherit;
  font-size: 13px;
  font-weight: 600;
  cursor: pointer;
}
/* 悬停的柔和反馈。
   之前用 filter: brightness(1.1) 整片提亮，蓝色会发白发飘，很扎眼。
   现在用 --accent-hover：色相不变、亮度只抬一点点，既有"可以点"的反馈又不刺眼。
   变量按主题各自调过（深色下亮蓝本身够亮，提白幅度更小）。
   注意必须显式写这条规则 —— App.vue 里有一条全局的
   `button:hover:not(:disabled) { background: var(--bg-hover) }`，
   它的优先级(0,2,1)比 .form-submit[data-v-xxx](0,2,0) 高一级，
   不写就会被覆盖成灰色。 */
.form-submit:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
/* 按下时稍微收一点，给一点物理感 */
.form-submit:active:not(:disabled) {
  background: var(--accent-active);
  border-color: var(--accent-active);
}
.sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
/* ===== 内嵌开关按钮 ===== */
/* 样式模仿工具栏的"隐藏文件"按钮:平时普通样子,开启后蓝色填充白字。
   文字要和普通菜单项对齐:按钮边框 1px + 内边距 9px = 10px,
   正好等于 .item 的左右内边距。 */
.toggle-row {
  padding: 0;
}
.toggle-btn .shield {
  margin-right: 6px;
}
.toggle-btn {
  display: flex;
  align-items: center;
  width: 100%;
  box-sizing: border-box;
  padding: 5px 9px;
  border: 1px solid var(--border);
  border-radius: 3px;
  background: transparent;
  color: var(--text);
  font: inherit;
  font-size: 13px;
  text-align: left;
  cursor: pointer;
}
.toggle-btn:hover:not(:disabled) {
  background: var(--bg-hover);
}
.toggle-btn.on {
  background: var(--accent);
  border-color: var(--accent);
  color: var(--accent-text);
  font-weight: 600;
}
.toggle-btn.on:hover:not(:disabled) {
  background: var(--accent-hover);
  border-color: var(--accent-hover);
}
.toggle-btn.disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
