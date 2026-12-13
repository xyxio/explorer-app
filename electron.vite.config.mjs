// mjs 后缀使文件在无type=modules的情况下 依旧可以使用esm语法

import { defineConfig } from "electron-vite"
import Vue from '@vitejs/plugin-vue' // 编译Vue的插件,electron结合Vue的关键
import VueDevTools from 'vite-plugin-vue-devtools'

export default defineConfig({
    main: {},
    preload:{},
    renderer:{
        plugins:[Vue(),VueDevTools()] // 渲染进程需要Vue插件进行编译,其余全用默认值
    }
})

