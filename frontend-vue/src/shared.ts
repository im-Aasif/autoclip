import { ref, shallowRef } from 'vue'
export { api, type Clip, type Campaign, type JobSettingsOverrides } from '../../frontend/src/api'

export function reference(path: string) {
  const url = new URL(location.href)
  url.port = '5173'
  return url.origin + path
}

// Each keyed page owns one request at a time.
export function useList<T>(fetchItems: () => Promise<T[]>) {
  const items = shallowRef<T[]>([])
  const error = ref('')
  const busy = ref(false)
  async function load() {
    if (busy.value) return
    busy.value = true
    error.value = ''
    try {
      items.value = await fetchItems()
    } catch (e) {
      error.value = e instanceof Error ? e.message : 'Unable to load records'
    } finally {
      busy.value = false
    }
  }
  void load()
  return { items, error, busy, load }
}
