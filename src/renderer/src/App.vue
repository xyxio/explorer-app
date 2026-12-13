<script setup >
import {ref, onMounted} from 'vue' // ref盒子使Vue可以自动追踪变化

const items = ref([])  // 文件列表数组(readDir会读取文件夹下所有文件,用.name得到名字后V-for构造列表)
const currentPath = ref('D:\\DSH') // 当前路径
const isRoot = () => currentPath.value.endsWith(':\\')

// 加载目录(target指的是完整路径)
const loadDir = async (target) => {
    if (target) currentPath.value = target // 如果用户点击了新路径(target),将'当前路径'的值更新为新路径(target)
    items.value = await window.api.readDir(currentPath.value) //用当前路径下所有文件来刷新文件列表
 } 

// 返回上一级
const goUp = async () => {
    currentPath.value = await window.api.getParentPath(currentPath.value) // 将'当前路径'的值更新为返回上一级后的路径
    items.value = await window.api.readDir(currentPath.value) 
}

// 打开文件夹
const openItem = (item) => {
    if (item.isDirectory) loadDir(item.fullPath) // 如果 点击文件夹 就 加载目录(用文件夹完整路径)
}

// 初始化读取
onMounted(() => loadDir())
</script>

<template>
    <div>
        <p>当前路径:{{currentPath }}</p>
        <button @click="goUp" :disabled="isRoot()">上一级</button>
        <button @click="loadDir">刷新</button>
        <ul>
            <li v-for="item in items" :key="item.name" @click="openItem(item)">
                {{ item.isDirectory ? '📁':'📄' }} {{ item.name }}
            </li>
        </ul>
    </div>

</template>

<style scoped>

</style>