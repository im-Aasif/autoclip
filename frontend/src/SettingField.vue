<script setup lang="ts" generic="T extends string | number">
import { ref } from 'vue'

const props = defineProps<{ label: string; value: T; list?: string; placeholder?: string }>()
const emit = defineEmits<{ commit: [value: T] }>()
const draft = ref<string>()

function commit(input: HTMLInputElement) {
  const value = typeof props.value === 'number' ? input.valueAsNumber : input.value.trim()
  draft.value = undefined
  if (Number.isNaN(value) || value === props.value) {
    input.value = String(props.value)
    return
  }
  emit('commit', value as T)
}
</script>

<template>
  <label>{{ label }}
    <input :type="typeof value === 'number' ? 'number' : 'text'" step="any" :list="list" :placeholder="placeholder"
           :value="draft ?? value" @input="draft = ($event.target as HTMLInputElement).value"
           @keydown.enter.prevent="($event.target as HTMLInputElement).blur()"
           @blur="commit($event.target as HTMLInputElement)">
  </label>
</template>
