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
  items: { type: Array, default: () => [] }
})

const emit = defineEmits(['select', 'close'])

const menuEl = ref(null)
// 调整后的位置:防止菜单超出窗口边界
const pos = ref({ x: 0, y: 0 })

const visibleItems = computed(() => props.items)

watch(
  () => props.show,
  async (v) => {
    if (!v) return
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
  }
)

const onSelect = (item) => {
  if (item.separator || item.disabled) return
  emit('select', item.key)
  emit('close')
}

// 点菜单外面就关闭。用 mousedown 而不是 click,
// 这样点下去的瞬间就消失,不会误触到下面的元素
const onDocMouseDown = (e) => {
  if (!props.show) return
  if (menuEl.value && !menuEl.value.contains(e.target)) emit('close')
}
// 右键再点一次也关闭(浏览器会先触发 contextmenu)
const onDocContextMenu = (e) => {
  if (!props.show) return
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
      <div
        v-else
        class="item"
        :class="{ disabled: item.disabled, danger: item.danger }"
        @click="onSelect(item)"
      >
        {{ item.label }}
      </div>
    </template>
  </div>
</template>

<style scoped>
.menu {
  position: fixed;
  z-index: 900;
  min-width: 160px;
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
.sep {
  height: 1px;
  margin: 4px 6px;
  background: var(--border);
}
</style>
