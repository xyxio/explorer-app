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
  <div class="node">
    <!-- 箭头只管展开/折叠。用 ＋/− 而不是 ▸/▾,避免中文字体缺字形时退化成怪符号 -->
    <span class="arrow" @click.stop="emit('toggle', node.path)">
      {{ isExpanded(node.path) ? '−' : '＋' }}
    </span>
    <!-- 名字只管进入目录 -->
    <span :class="{ active: currentPath === node.path }" @click.stop="emit('open', node)">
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
  display: flex;
  align-items: center;
  gap: 2px;
  white-space: nowrap;
}
.node .arrow {
  width: 14px;
  display: inline-block;
  text-align: center;
  color: var(--text-dim);
  font-weight: bold;
}
.node span.active {
  background: var(--bg-selected);
}
.children {
  margin: 0;
  padding-left: 12px;
}
</style>
