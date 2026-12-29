<template>
  <LogsPanel
    :title="title"
    :logs="logs"
    :loading="loading"
    :error="error"
    @refresh="load"
  />
</template>

<script setup lang="ts">
// The Logs tab of one record. The server writes the entries.
import { ref, watch } from 'vue'
import LogsPanel from './LogsPanel.vue'
import http from '../utils/http'

const props = defineProps<{
  resource: 'spaces' | 'systems' | 'tasks' | 'templates'
  recordId: string
  title: string
}>()

const logs = ref<any[]>([])
const loading = ref(false)
const error = ref('')

async function load() {
  const id = props.recordId
  logs.value = []
  error.value = ''
  if (!id || id === 'new') return
  loading.value = true
  try {
    const { data } = await http.get(`/api/${props.resource}/${id}/logs`)
    if (id === props.recordId) logs.value = Array.isArray(data) ? data : []
  } catch (e: any) {
    if (id === props.recordId) error.value = 'Could not load the logs. Check your connection and refresh.'
  } finally {
    if (id === props.recordId) loading.value = false
  }
}

watch(() => props.recordId, load, { immediate: true })
</script>
