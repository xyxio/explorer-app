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
const openItem = async (item) => {
    if (item.isDirectory) loadDir(item.fullPath) // 如果 点击文件夹 就 加载目录(用文件夹完整路径)
    else {
        const err = await window.api.openFile(item.fullPath) // 调用打开的同时接收可能返回的错误信息
        if (err) alert('打开失败' + err) // 如果能接收到错误信息就报错
    }
}

// 初始化读取(没传路径时不更新当前路径,使用默认当前路径)
onMounted(() => loadDir())
</script>

<template>
    <div>
        <p>当前路径:{{currentPath }}</p>
        <button @click="goUp()" :disabled="isRoot()">上一级</button>
        <button @click="loadDir()">刷新</button>
        <p v-if="items.length === 0">当前文件夹是空的</p>
        <ul>
            <li v-for="item in items" :key="item.fullPath" @dbclick="openItem(item)">
                {{ item.isDirectory ? '📁':'📄' }} {{ item.name }}
            </li>
        </ul>
    </div>

</template>

<style scoped>

</style>