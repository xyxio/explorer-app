<script setup >
import {ref} from 'vue'

const items = ref([])

const loadDir = async () => items.value = await window.api.readDir('D:\\DSH')
</script>

<template>
    <div>
        <button @click="loadDir">读取D:\DSH</button>
        <ul>
            <li v-for="item in items" :key="item.name">
                {{ item.isDirectory ? 'item的directory能读取到':'item的directory不能读取到' }}{{ item.name }}
            </li>
        </ul>
    </div>

</template>

<style scoped>

</style>