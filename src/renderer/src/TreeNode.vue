<script setup>
// 树节点组件。它自己渲染自己孩子,这就是"递归组件"的全部含义。
// 注意:组件名必须和文件名一致(TreeNode.vue),Vue 才能自动认得自己
import { computed } from 'vue'

const props = defineProps({
  node: { type: Object, required: true }, // 当前节点:{ name, path }
  depth: { type: Number, default: 0 }, // 层级,目前只用来做缩进
  currentPath: { type: String, default: '' }, // 当前目录,用来高亮
  isExpanded: { type: Function, required: true }, // 由父组件提供:判断展开
  childrenOf: { type: Function, required: true } // 由父组件提供:取子项
})
// 事件必须往上传,子组件不自己动状态。invalid=false 让它算进父组件的监听
const emit = defineEmits(['toggle', 'open'])

// 判断是不是盘符根节点。
// 盘符根的特征:路径形如 "D:\",即"单个字母 + 冒号 + 反斜杠",且只有这两段。
// 用路径判断而不是靠父组件传标记:树里只有盘符是这种形式,
// 子目录最短也是 "D:\xxx",不会误判。
const isDrive = computed(() => /^[A-Za-z]:\\$/.test(props.node.path))

// 树的根节点"此电脑"。它没有真实路径,用 App.vue 里约定的标记认它
const isComputer = computed(() => props.node.path === '::computer')
</script>

<template>
  <div class="node" :class="{ current: currentPath === node.path }">
    <!-- 箭头只管展开/折叠。用 CSS 画三角形而不是字符:
         字符依赖字体有没有对应字形,缺字形时会退化成圆圈之类的怪符号;
         CSS 三角形用 border 画,形状/大小/颜色/旋转都能精确控制,也不会因字体变化 -->
    <span
      class="arrow"
      :class="{ expanded: isExpanded(node.path) }"
      @click.stop="emit('toggle', node.path)"
    ></span>
    <!-- 名字只管进入目录。
         当前目录的高亮已经画在 .node 上了,这里不再单独上色,
         否则会出现"整行灰底 + 名字再叠一层"的双重背景 -->
    <span class="label" @click.stop="emit('open', node)">
      <!-- 此电脑用一台显示器的图标:和盘符的硬盘、文件夹都区分开 -->
      <svg
        v-if="isComputer"
        class="computer-icon"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
      >
        <rect x="1.5" y="2.5" width="13" height="9" rx="1.2" fill="currentColor" opacity="0.85" />
        <rect x="3" y="4" width="10" height="6" rx="0.6" fill="var(--bg)" opacity="0.75" />
        <!-- 底座 -->
        <rect x="6" y="12" width="4" height="1.2" rx="0.4" fill="currentColor" opacity="0.85" />
        <rect x="4.5" y="13.4" width="7" height="1.1" rx="0.5" fill="currentColor" opacity="0.85" />
      </svg>
      <!-- 盘符用 SVG 画的硬盘图标,和文件夹区分开。
           用 SVG 而不是 emoji:emoji 的字形由系统字体决定,
           不同机器上形状/颜色都不一样,而且没法跟随主题变色。
           fill="currentColor" 让它自动继承文字颜色,深浅主题都能适配。 -->
      <svg
        v-else-if="isDrive"
        class="drive-icon"
        viewBox="0 0 16 16"
        width="16"
        height="16"
        aria-hidden="true"
      >
        <!-- 硬盘主体。viewBox 16x16 里尽量画满,看起来才不像个小方块。
             形状:一个上边略窄的梯形,模拟"立着的硬盘"的透视感 -->
        <path
          d="M3 4.5h10a1 1 0 0 1 1 1v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5a1 1 0 0 1 1-1z"
          fill="currentColor"
        />
        <!-- 顶面高光:上沿一条浅色带,让平面色块有厚度。
             用 --bg 反色不合适,这里直接叠加半透明白 ——
             深色主题下白色高光更明显,浅色主题下叠在灰底上也自然 -->
        <path
          d="M3 4.5h10a1 1 0 0 1 1 1v1.2H2V5.5a1 1 0 0 1 1-1z"
          fill="currentColor"
          opacity="0.45"
        />
        <!-- 中间的盘片缝:一条横线,把它和普通方块区分开 -->
        <rect x="4" y="8.1" width="8" height="0.9" fill="var(--bg)" opacity="0.55" />
        <!-- 右下角状态灯 -->
        <circle cx="11.4" cy="10.4" r="0.85" fill="var(--bg)" opacity="0.85" />
      </svg>
      <span v-else class="folder-icon">📁</span>
      {{ node.name }}
    </span>
  </div>
  <!-- 展开了才渲染下一层,下一层又调用自己 -->
  <ul v-if="isExpanded(node.path)" class="children">
    <li v-for="child in childrenOf(node.path)" :key="child.path">
      <TreeNode
        :node="child"
        :depth="depth + 1"
        :current-path="currentPath"
        :is-expanded="isExpanded"
        :children-of="childrenOf"
        @toggle="p => emit('toggle', p)"
        @open="n => emit('open', n)"
      />
    </li>
  </ul>
</template>

<style scoped>
.node {
  /* 用 inline-flex 而不是 flex:
     div 是块级元素,默认占满父容器整行宽,悬停高亮就会横贯整个侧边栏。
     inline-flex 让宽度收缩到内容大小,高亮只包住"箭头 + 名字"这一段,
     和 Windows 资源管理器的行为一致。 */
  display: inline-flex;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
  /* 点击/双击节点时不要选中文字。
     全局的 li 上有 user-select: none,但节点名字是 span 不是 li,
     而且双击进入目录时会触发浏览器的选词,所以这里必须单独关掉 */
  user-select: none;
  -webkit-user-select: none;
  /* 悬停高亮。高亮画在 .node 自己身上:
     全局的 li:hover 只给 li 上色,节点的 div 会把 li 的背景盖住。
     圆角 + 内边距让它看起来像一块"药丸"标签,而不是一条通栏色带。 */
  margin: 0 4px 1px 2px;
  padding: 1px 8px 1px 3px;
  border-radius: 3px;
  cursor: pointer;
  transition: background-color 0.08s ease;
  /* 内边距要算在宽度里,否则收缩后名字可能被截断 */
  box-sizing: border-box;
  max-width: calc(100% - 6px);
}
.node:hover {
  background: var(--bg-hover);
}
/* 当前目录所在节点:用选中色标出来,并且悬停时保持选中色不被覆盖 */
.node.current {
  background: var(--bg-selected);
}
.node.current:hover {
  background: var(--bg-selected);
}
/* 三角形箭头:用 border 画出来的实心三角,指向右(折叠态)
   原理:元素宽高为 0,靠三条边框拼出三角。
   右边框有颜色、其余透明 => 得到一个指向左的三角,所以默认指向右用左边框 */
.node .arrow {
  width: 0;
  height: 0;
  flex-shrink: 0;
  /* 给一个固定的占位宽度,否则不同节点名字会左右错位 */
  margin: 0 5px 0 3px;
  border-style: solid;
  /* 三角尺寸:上下各 5px、左边 7px。太小在深色背景上几乎看不见 */
  border-width: 5px 0 5px 7px; /* 上 右 下 左:左边框有宽度,右边为 0 */
  border-color: transparent transparent transparent var(--arrow);
  cursor: pointer;
  /* 折叠态指向右,展开态旋转 90 度指向下 */
  transition: transform 0.12s ease;
  transform-origin: 3px 50%;
}
.node .arrow.expanded {
  transform: rotate(90deg);
}
/* 悬停时颜色变亮,提示可点 */
.node .arrow:hover {
  border-left-color: var(--text);
}
/* 名字和箭头也不许选,防止某些浏览器上父级 user-select 被覆盖 */
.node .arrow,
.node > span {
  user-select: none;
  -webkit-user-select: none;
}
/* 名字这一块(图标 + 文字)统一垂直居中对齐。
   盘符是 SVG、文件夹是 emoji,两者基线不同,不对齐会一高一低 */
.node .label {
  display: inline-flex;
  align-items: center;
  gap: 3px;
}
/* 盘符的硬盘图标。
   颜色继承文字色(currentColor),所以深色主题下自动变亮,不用单独适配。
   宽度写死 16px 和 emoji 占位一致,避免盘符行和文件夹行左右错位 */
.node .drive-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  /* 用 --arrow 而不是 --text-dim:前者是专门为"要在背景上看清"调过的灰,
     深浅主题下都有足够对比度。--text-dim 在深色背景上偏暗,图标会糊成一团 */
  color: var(--arrow);
}
.node.current .drive-icon {
  color: var(--text);
}
/* 此电脑的图标:和盘符同样的尺寸和对齐规则 */
.node .computer-icon {
  flex-shrink: 0;
  width: 16px;
  height: 16px;
  color: var(--arrow);
}
.node.current .computer-icon {
  color: var(--text);
}
/* 文件夹 emoji 也统一宽度,保证两行文字左边对齐 */
.node .folder-icon {
  flex-shrink: 0;
  width: 16px;
  display: inline-block;
  text-align: center;
  font-size: 13px;
  line-height: 1;
}
/* 去掉浏览器给 ul/li 的默认圆点。树是自定义结构,不需要列表符号 */
.children {
  margin: 0;
  padding-left: 12px;
  list-style: none;
}
.children li {
  list-style: none;
}
</style>
