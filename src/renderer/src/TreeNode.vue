<script setup>
// 树节点组件。它自己渲染自己孩子,这就是"递归组件"的全部含义。
// 注意:组件名必须和文件名一致(TreeNode.vue),Vue 才能自动认得自己
defineProps({
  node: { type: Object, required: true }, // 当前节点:{ name, path }
  depth: { type: Number, default: 0 }, // 层级,目前只用来做缩进
  currentPath: { type: String, default: '' }, // 当前目录,用来高亮
  isExpanded: { type: Function, required: true }, // 由父组件提供:判断展开
  childrenOf: { type: Function, required: true } // 由父组件提供:取子项
})
// 事件必须往上传,子组件不自己动状态。invalid=false 让它算进父组件的监听
const emit = defineEmits(['toggle', 'open'])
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
    <span @click.stop="emit('open', node)">
      📁 {{ node.name }}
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
