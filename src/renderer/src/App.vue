<script setup>
import { ref, onMounted } from 'vue' // ref盒子使Vue可以自动追踪变化

const items = ref([]) // 文件列表数组(readDir会读取文件夹下所有文件,用.name得到名字后V-for构造列表)
const currentPath = ref('D:\\DSH') // 当前路径
const selectedPath = ref('') // 用于表示选中态
const isRoot = () => currentPath.value.endsWith(':\\')

// 加载目录(target指的是完整路径)
const loadDir = async target => {
  if (target) currentPath.value = target // 如果用户点击了新路径(target),将'当前路径'的值更新为新路径(target)
  items.value = await window.api.readDir(currentPath.value) //用当前路径下所有文件来刷新文件列表
}

// 返回上一级
const goUp = async () => {
  currentPath.value = await window.api.getParentPath(currentPath.value) // 将'当前路径'的值更新为返回上一级后的路径
  items.value = await window.api.readDir(currentPath.value)
}

// 打开文件夹
const openItem = async item => {
  if (item.isDirectory)
    loadDir(item.fullPath) // 如果 点击文件夹 就 加载目录(用文件夹完整路径)
  else {
    const err = await window.api.openFile(item.fullPath) // 调用打开的同时接收可能返回的错误信息
    if (err) alert('打开失败' + err) // 如果能接收到错误信息就报错
  }
}

// 保留选中态
const selectItem = item => {
  selectedPath.value = item.fullPath
}

// 初始化读取(没传路径时不更新当前路径,使用默认当前路径)
onMounted(() => loadDir())
</script>

<template>
  <div>
    <p>当前路径:{{ currentPath }}</p>
    <button @click="goUp()" :disabled="isRoot()">上一级</button>
    <button @click="loadDir()">刷新</button>
    <p v-if="items.length === 0">当前文件夹是空的</p>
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
</template>

<style scoped>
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
  background: #f0f0f0;
}   
li.selected {
  background: #cfe3ff;
}
li.selected:hover {
  background: #cfe3ff;
}
</style>
