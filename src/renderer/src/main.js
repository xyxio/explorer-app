// 导入createApp方法和与APP.vue文件
import { createApp } from "vue";
import App from './App.vue'

// 用createApp方法把App.vue文件挂载到 html下id为app的div 另:#为id选择器
createApp(App).mount('#app')