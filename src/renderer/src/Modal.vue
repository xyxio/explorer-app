<script setup>
// 通用模态框组件。支持三种用途:输入文字、确认、选择。
// 为什么不用浏览器原生 prompt/confirm:原生对话框是系统白色样式,
// 在深色主题下会弹出一个刺眼的白框,和界面割裂。

import { ref, watch, nextTick, onMounted, onUnmounted } from 'vue'

const props = defineProps({
  // 是否显示
  show: { type: Boolean, default: false },
  title: { type: String, default: '' },
  // 正文提示(纯文字)
  message: { type: String, default: '' },
  // 输入框的初始值,传 null 表示不需要输入框
  defaultValue: { type: String, default: null },
  // 确认按钮文字
  confirmText: { type: String, default: '确定' },
  cancelText: { type: String, default: '取消' },
  // 危险操作(删除)时确认按钮变红
  danger: { type: Boolean, default: false },
  // 确认按钮是否禁用(比如输入为空时)
  confirmDisabled: { type: Boolean, default: false },
  // 确认前的校验:返回非空字符串表示"不通过",字符串内容就是给人看的提示。
  // 传了它的话,校验不通过时弹框不关、提示显示在输入框下方 ——
  // 比"关掉框再让人重开一次"友好得多。
  validate: { type: Function, default: null }
})

const emit = defineEmits(['confirm', 'cancel'])

// 输入框里的值
const value = ref('')
const inputEl = ref(null)
// 校验不通过时的提示
const hint = ref('')

// 每次打开时重置输入值并聚焦
watch(
  () => props.show,
  async (v) => {
    if (v) {
      value.value = props.defaultValue ?? ''
      hint.value = ''
      await nextTick()
      if (inputEl.value) {
        inputEl.value.focus()
        // 全选,方便直接覆盖输入
        inputEl.value.select()
      }
    }
  }
)

// 确认:有输入框就把值带出去,没有就带 undefined
const onConfirm = () => {
  if (props.confirmDisabled) return
  // 先过校验。不通过就停在框里,提示写在输入框下面
  if (props.validate) {
    const msg = props.validate(value.value)
    if (msg) {
      hint.value = msg
      return
    }
  }
  emit('confirm', props.defaultValue === null ? undefined : value.value)
}

// 取消
const onCancel = () => emit('cancel')

// 键盘:回车确认,Esc 取消
const onKeydown = (e) => {
  if (!props.show) return
  if (e.key === 'Escape') {
    e.preventDefault()
    onCancel()
  } else if (e.key === 'Enter') {
    e.preventDefault()
    onConfirm()
  }
}

onMounted(() => window.addEventListener('keydown', onKeydown))
onUnmounted(() => window.removeEventListener('keydown', onKeydown))
</script>

<template>
  <!-- 遮罩层:点遮罩等于取消 -->
  <div v-if="show" class="mask" @click.self="onCancel">
    <div class="dialog" role="dialog">
      <div class="title">{{ title }}</div>

      <div v-if="message" class="message">{{ message }}</div>

      <!-- 自定义内容区:冲突处理这类需要多个按钮的场景用这个 -->
      <slot></slot>

      <!-- defaultValue 不是 null 才显示输入框 -->
      <input
        v-if="defaultValue !== null"
        ref="inputEl"
        v-model="value"
        class="input"
        type="text"
        @keydown.enter.prevent="onConfirm"
      />
      <!-- 校验不通过的提示。红色小字,在输入框下面,不影响布局跳动太多 -->
      <div v-if="hint" class="hint">{{ hint }}</div>

      <!-- confirmText 为空时只显示取消(冲突对话框自己带了按钮) -->
      <div v-if="confirmText" class="buttons">
        <button @click="onCancel">{{ cancelText }}</button>
        <button
          class="primary"
          :class="{ danger }"
          :disabled="confirmDisabled"
          @click="onConfirm"
        >
          {{ confirmText }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.mask {
  position: fixed;
  inset: 0;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
  z-index: 1000;
}
.dialog {
  min-width: 320px;
  max-width: 480px;
  padding: 16px;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 6px;
  box-shadow: 0 8px 24px rgba(0, 0, 0, 0.3);
}
.title {
  font-weight: bold;
  margin-bottom: 10px;
}
.message {
  font-size: 13px;
  color: var(--text-dim);
  margin-bottom: 10px;
  word-break: break-all;
  white-space: pre-wrap;
}
.input {
  width: 100%;
  box-sizing: border-box;
  padding: 6px 8px;
  margin-bottom: 12px;
  background: var(--bg);
  color: var(--text);
  border: 1px solid var(--border);
  border-radius: 3px;
  font-size: 14px;
  outline: none;
}
.input:focus {
  border-color: var(--bg-selected);
}
/* 校验提示:红色小字,紧跟在输入框下面 */
.hint {
  margin: -8px 0 12px;
  color: var(--err-text);
  font-size: 12px;
  line-height: 1.4;
}
.buttons {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}
.buttons button {
  min-width: 72px;
}
/* 主按钮:普通操作是选中蓝,危险操作是红色 */
.buttons .primary {
  background: var(--bg-selected);
  border-color: var(--bg-selected);
}
.buttons .primary.danger {
  background: #c42b1c;
  border-color: #c42b1c;
  color: var(--danger-text);
}
.buttons .primary:disabled {
  opacity: 0.5;
  cursor: default;
}
</style>
