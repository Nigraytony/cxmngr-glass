<template>
  <div class="space-y-3">
    <div
      v-if="compact"
      class="flex items-center gap-2 min-h-8"
    >
      <h4 class="text-sm font-semibold text-white">
        Photos
      </h4>
      <span class="text-xs text-white/60 tabular-nums">{{ photos.length }} of {{ maxCount }}</span>
      <button
        type="button"
        aria-label="Refresh photos"
        title="Refresh photos"
        :disabled="!canUse || loading"
        class="ml-auto h-8 w-8 grid place-items-center rounded-md text-white/60 hover:text-white hover:bg-white/10 disabled:opacity-40"
        @click="refresh"
      >
        <svg
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          stroke-width="1.5"
          stroke-linecap="round"
          stroke-linejoin="round"
          class="w-4 h-4"
        >
          <path d="M20 12a8 8 0 1 1-2.34-5.66" />
          <path d="M20 4v6h-6" />
        </svg>
      </button>
    </div>
    <div
      v-else
      class="flex items-center justify-between gap-3 flex-wrap"
    >
      <div class="min-w-0">
        <div class="text-white/80 font-medium">
          Photos
        </div>
        <div class="text-white/60 text-xs truncate">
          Stored in project documents: Photos / {{ entityType }} • Max {{ maxCount }} • Max {{ Math.round(maxBytes / 1024) }}KB each
        </div>
      </div>

      <div class="flex items-center gap-2">
        <div class="relative inline-block group shrink-0">
          <button
            type="button"
            aria-label="Refresh"
            :disabled="!canUse || loading"
            class="w-10 h-10 flex items-center justify-center rounded-full bg-transparent hover:bg-white/10 text-white border border-white/10 disabled:opacity-40"
            @click="refresh"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              class="w-5 h-5"
            >
              <path
                d="M20 12a8 8 0 1 1-2.34-5.66"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M20 4v6h-6"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
              />
            </svg>
          </button>
          <div
            role="tooltip"
            class="pointer-events-none absolute left-1/2 -translate-x-1/2 mt-2 w-max opacity-0 scale-95 transform rounded-md bg-white/6 text-white/80 text-xs px-2 py-1 border border-white/10 transition-all duration-150 group-hover:opacity-100 group-focus-within:opacity-100 group-hover:scale-100 group-focus-within:scale-100"
          >
            Refresh
          </div>
        </div>
      </div>
    </div>

    <div
      v-if="!canUse && canAdd"
      class="text-white/60 text-sm"
    >
      Save this record first to upload photos.
    </div>

    <div v-else-if="canAdd && !(compact && disabled)">
      <PhotoUploader
        :button-label="compact ? 'Add photos' : 'Upload Photos'"
        :capture-label="compact ? 'Take photo' : 'Take Photo'"
        :compact="compact"
        :enable-capture="true"
        accept="image/*"
        :multiple="true"
        :max-count="maxCount"
        :existing-count="photos.length"
        :compress-target-bytes="maxBytes"
        :concurrency="concurrency"
        :disabled="disabled || photos.length >= maxCount"
        :upload="uploadOne"
        @file-done="scheduleRefresh"
        @done="refresh"
      />
    </div>

    <div
      v-if="canUse"
      :class="compact ? 'min-w-0' : 'rounded-xl border border-white/10 bg-white/5 backdrop-blur p-2 min-w-0 overflow-x-auto'"
    >
      <div
        v-if="loading && !(compact && photos.length)"
        :class="compact ? emptyClass : 'p-3 text-white/70 text-sm'"
      >
        Loading…
      </div>
      <div
        v-else-if="photos.length === 0"
        :class="compact ? emptyClass : 'p-3 text-white/70 text-sm'"
      >
        {{ emptyText }}
      </div>
      <div
        v-else
        class="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-2"
      >
        <div
          v-for="(p, idx) in photos"
          :key="p.id"
          class="relative group aspect-square rounded-md overflow-hidden border border-white/10 bg-black/20"
        >
          <button
            v-if="mayDelete(p)"
            type="button"
            class="absolute top-1 right-1 z-10 h-7 w-7 grid place-items-center rounded-md bg-black/60 hover:bg-black/75 border border-white/20 text-white/90 disabled:opacity-50 disabled:cursor-not-allowed"
            title="Delete photo"
            aria-label="Delete photo"
            :disabled="disabled"
            @click.stop="deletePhoto(p)"
          >
            <svg
              xmlns="http://www.w3.org/2000/svg"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              class="w-4 h-4"
            >
              <path
                d="M3 6h18"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <path
                d="M8 6l1-2h6l1 2"
                stroke-width="1.5"
                stroke-linecap="round"
              />
              <rect
                x="6"
                y="6"
                width="12"
                height="14"
                rx="1.5"
                stroke-width="1.5"
              />
              <path
                d="M10 10v6M14 10v6"
                stroke-width="1.5"
                stroke-linecap="round"
              />
            </svg>
          </button>

          <button
            type="button"
            class="relative w-full h-full focus:outline-none focus:ring-2 focus:ring-white/40"
            @click="openViewer(idx)"
          >
            <img
              v-if="thumbUrlFor(p.id) && brokenThumbs[p.id] !== thumbUrlFor(p.id)"
              :src="thumbUrlFor(p.id)"
              :alt="p.originalName"
              class="w-full h-full object-cover"
              loading="lazy"
              @error="brokenThumbs[p.id] = thumbUrlFor(p.id)"
            >
            <span
              v-else
              class="w-full h-full flex flex-col items-center justify-center gap-1 p-2 text-white/50"
            >
              <svg
                xmlns="http://www.w3.org/2000/svg"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                stroke-width="1.5"
                stroke-linecap="round"
                stroke-linejoin="round"
                class="w-6 h-6 shrink-0"
                aria-hidden="true"
              >
                <rect
                  x="3"
                  y="5"
                  width="18"
                  height="14"
                  rx="2"
                />
                <path d="M3 16l5-5 4 4 3-3 6 5" />
              </svg>
              <span class="w-full truncate text-center text-[11px]">{{ p.originalName }}</span>
            </span>
            <div class="absolute inset-0 bg-black/0 group-hover:bg-black/20 transition-colors" />
          </button>
        </div>
      </div>
    </div>

    <Modal
      v-model="viewerOpen"
      panel-class="max-w-5xl"
    >
      <template #header>
        <div class="flex items-center justify-between gap-3 w-full">
          <div class="min-w-0">
            <div class="text-white font-semibold truncate">
              {{ currentPhoto?.originalName || 'Photo' }}
            </div>
            <div class="text-white/60 text-xs">
              {{ (viewerIndex + 1) }} / {{ photos.length }}
            </div>
          </div>
          <div class="flex items-center gap-2">
            <button
              type="button"
              class="px-3 py-2 rounded-md bg-white/10 border border-white/20 hover:bg-white/20 text-white"
              @click="viewerOpen = false"
            >
              Close
            </button>
            <button
              v-if="currentPhoto"
              type="button"
              class="px-3 py-2 rounded-md bg-white/20 border border-white/30 hover:bg-white/30 text-white"
              @click="downloadPhoto(currentPhoto)"
            >
              Download
            </button>
          </div>
        </div>
      </template>
      <div class="min-h-[50vh] flex items-center justify-center">
        <div
          v-if="viewerLoading"
          class="p-6 text-white/70"
        >
          Loading…
        </div>
        <img
          v-else-if="viewerUrl"
          :src="viewerUrl"
          class="max-w-full max-h-[70vh] mx-auto rounded border border-white/10"
        >
        <div
          v-else
          class="p-6 text-white/70"
        >
          Photo unavailable.
        </div>
      </div>
      <template #footer>
        <div class="flex items-center justify-between gap-2 w-full">
          <button
            type="button"
            class="px-3 py-2 rounded-md bg-white/10 border border-white/20 hover:bg-white/20 text-white disabled:opacity-50"
            :disabled="photos.length <= 1"
            @click="prevPhoto"
          >
            Prev
          </button>
          <button
            type="button"
            class="px-3 py-2 rounded-md bg-white/10 border border-white/20 hover:bg-white/20 text-white disabled:opacity-50"
            :disabled="photos.length <= 1"
            @click="nextPhoto"
          >
            Next
          </button>
        </div>
      </template>
    </Modal>
  </div>
</template>

<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue'
import axios from 'axios'
import { useDocumentsStore, type DocFile } from '../../stores/documents'
import PhotoUploader from '../PhotoUploader.vue'
import Modal from '../Modal.vue'
import { useUiStore } from '../../stores/ui'
import { confirm } from '../../utils/confirm'
import { useDocumentAccess } from '../../utils/documentAccess'
import { canChangePhoto, type PhotoAccess } from '../../utils/checklistAccess'
import { useAuthStore } from '../../stores/auth'
import { useOfflineStore } from '../../stores/offline'
import { useLocal, shouldFallBackToLocal, setOnline } from '../../data/offlineGate'
import { savePhotoOffline, pendingPhotosFor, removePendingPhoto, type LocalPhotoDisplay } from '../../data/offlinePhotos'

const props = defineProps<{
  projectId: string
  entityType: string
  entityId: string
  disabled?: boolean
  maxCount?: number
  maxBytes?: number
  concurrency?: number
  /** What the person may do with this record's photos without a documents permission. */
  access?: PhotoAccess
  /** Smaller, without the box around it: for a card in a list. */
  compact?: boolean
}>()

const emit = defineEmits<{
  (e: 'update:count', v: number): void
  /** How many photos the server has, each time they were fetched. */
  (e: 'saved-count', v: number): void
}>()

const ui = useUiStore()
const documents = useDocumentsStore()
const auth = useAuthStore()
const offline = useOfflineStore()
const { canAdd: canAddDocuments, canDelete } = useDocumentAccess()
// `access` gives nothing on a disabled (closed) record; the API refuses it too.
const canAdd = computed(() => canAddDocuments.value || Boolean(props.access?.canAdd && !props.disabled))
function mayDelete(p: any) {
  return canDelete.value || Boolean(p.__local) || Boolean(props.access && canChangePhoto(props.access, auth.user, p.createdBy))
}

const maxCount = computed(() => Math.max(1, Math.floor(props.maxCount ?? 16)))
const maxBytes = computed(() => Math.max(1, Math.floor(props.maxBytes ?? 256 * 1024)))
const concurrency = computed(() => Math.max(1, Math.floor(props.concurrency ?? 3)))

const safeProjectId = computed(() => String(props.projectId || '').trim())
const safeEntityId = computed(() => String(props.entityId || '').trim())
const canUse = computed(() => Boolean(safeProjectId.value && safeEntityId.value && safeEntityId.value !== 'new'))

const emptyClass = 'rounded-lg border border-dashed border-white/15 px-3 py-6 text-center text-sm text-white/60'
const emptyText = computed(() => offline.isCheckedOut && !offline.isOnline
  ? 'No photos added on this device. Photos already online show when you reconnect.'
  : 'No photos yet.')

const folderId = ref<string>('')
const loading = ref(false)

const serverFiles = ref<DocFile[]>([])
const thumbUrls = ref<Record<string, string>>({})
const brokenThumbs = ref<Record<string, string>>({}) // file id -> the address that failed
// Photos captured offline (queued in db.photos), shown alongside server photos.
const localPhotos = ref<LocalPhotoDisplay[]>([])
async function loadLocal() {
  const entityId = safeEntityId.value
  const list = await pendingPhotosFor(props.entityType, entityId).catch(() => [])
  if (entityId === safeEntityId.value) localPhotos.value = list
}
function thumbUrlFor(fileId: string) {
  const local = localPhotos.value.find((p) => p.id === fileId)
  if (local) return local.data // base64 data URL — no network needed
  return thumbUrls.value[fileId] || ''
}

const photos = computed<DocFile[]>(() => {
  const server = serverFiles.value
    .filter((f: any) => f && f.status !== 'deleted')
    .filter((f: any) => String(f.contentType || '').toLowerCase().startsWith('image/'))
    .slice()
    .sort((a: any, b: any) => {
      const at = String(a?.createdAt || '')
      const bt = String(b?.createdAt || '')
      return at.localeCompare(bt)
    })
  return [...server, ...(localPhotos.value as any)]
})

watch(photos, (v) => emit('update:count', Array.isArray(v) ? v.length : 0), { immediate: true })

// Use a dedicated client for Azure Blob PUTs so we don't accidentally send app auth headers to Azure.
const blobHttp = axios.create()
try {
  // @ts-expect-error axios typing does not include index signature for defaults
  delete blobHttp.defaults.headers.common?.Authorization
} catch { /* ignore */ }

function findChildFolderId(parentId: string | null, name: string) {
  const all = documents.flatFolders || []
  const targetParent = parentId ? String(parentId) : null
  const hit = all.find((f: any) => {
    if (!f) return false
    const fParent = f.parentId ? String(f.parentId) : null
    return fParent === targetParent && String(f.name || '').trim() === String(name || '').trim()
  })
  return hit ? String(hit.id) : ''
}

async function ensureFolder() {
  if (!canUse.value) return ''
  const pid = safeProjectId.value
  const entityId = safeEntityId.value

  await documents.fetchFoldersTree(pid)
  await nextTick()

  let parentId: string | null = null
  const segments = ['Photos', String(props.entityType || '').trim() || 'Items', entityId]
  for (const seg of segments) {
    let id = findChildFolderId(parentId, seg)
    // Nothing was ever added here, and this person can't add a folder.
    if (!id && !canAdd.value) return ''
    if (!id) {
      try {
        const created = await documents.createFolder(pid, { parentId, name: seg })
        id = String(created?.id || '')
      } catch (e: any) {
        if (e?.response?.status === 409) {
          await documents.fetchFoldersTree(pid)
          await nextTick()
          id = findChildFolderId(parentId, seg)
        } else {
          throw e
        }
      }
    }
    parentId = id || null
  }
  // The panel may have moved on to another record meanwhile.
  if (entityId === safeEntityId.value) folderId.value = parentId || ''
  return parentId || ''
}

let loads = 0
async function refresh() {
  if (!canUse.value) return
  const load = ++loads
  // Always surface locally-captured (unsynced) photos.
  await loadLocal()
  // Offline session: the docs API + Azure Blob are unreachable; show local only.
  if (useLocal() || load !== loads) return
  loading.value = true
  try {
    const pid = safeProjectId.value
    const fid = folderId.value || (await ensureFolder())
    const list = await documents.listFiles(pid, fid)
    if (load !== loads) return
    serverFiles.value = list
    emit('saved-count', list.filter((f) => f.status === 'ready' && String(f.contentType || '').toLowerCase().startsWith('image/')).length)
  } catch (e: any) {
    // Network failure while checked out → treat as offline (local already shown).
    if (shouldFallBackToLocal(e)) { setOnline(false); return }
    if (load === loads) ui.showError(e?.response?.data?.error || e?.message || 'Failed to load photos')
  } finally {
    if (load === loads) loading.value = false
  }
}
// Back online, or a check-in has just uploaded what was queued.
watch([() => offline.isOnline, () => offline.syncing], ([online, syncing]) => { if (online && !syncing) refresh() })

let refreshTimer: any = null
function scheduleRefresh() {
  if (refreshTimer) clearTimeout(refreshTimer)
  refreshTimer = setTimeout(() => {
    refresh()
    refreshTimer = null
  }, 250)
}

watch([safeProjectId, safeEntityId], () => {
  folderId.value = ''
  thumbUrls.value = {}
  brokenThumbs.value = {}
  serverFiles.value = []
  localPhotos.value = []
  loads++
  loading.value = false
  if (canUse.value) refresh()
  else emit('update:count', 0)
}, { immediate: true })

function inferContentType(file: File) {
  const ct = String(file?.type || '').trim().toLowerCase()
  if (ct) return ct
  const name = String(file?.name || '').toLowerCase()
  if (name.endsWith('.jpg') || name.endsWith('.jpeg')) return 'image/jpeg'
  if (name.endsWith('.png')) return 'image/png'
  if (name.endsWith('.heic')) return 'image/heic'
  if (name.endsWith('.heif')) return 'image/heif'
  return 'application/octet-stream'
}

async function uploadOne(file: File, onProgress: (pct: number) => void) {
  if (!canUse.value) throw new Error('Record must be saved before uploading')
  if (file.size > maxBytes.value) throw new Error(`Photo must be <= ${Math.round(maxBytes.value / 1024)}KB after compression`)
  if (photos.value.length >= maxCount.value) throw new Error(`Maximum of ${maxCount.value} photos reached`)

  // Offline session: queue the photo locally; it uploads to Azure on check-in.
  const storeLocally = async () => {
    await savePhotoOffline({ system: 'azure', entityType: props.entityType, entityId: safeEntityId.value, projectId: safeProjectId.value, file })
    await loadLocal()
    onProgress(100)
    return { local: true }
  }
  if (useLocal()) return storeLocally()

  const pid = safeProjectId.value
  let fid: string
  try {
    fid = folderId.value || (await ensureFolder())
  } catch (e: any) {
    if (shouldFallBackToLocal(e)) { setOnline(false); return storeLocally() }
    throw e
  }
  if (!fid) throw new Error('Folder not ready')

  const contentType = inferContentType(file)
  try {
    const req = await documents.requestUpload(pid, {
      folderId: fid,
      filename: file.name,
      contentType,
      sizeBytes: file.size,
    })

    await blobHttp.put(req.uploadUrl, file, {
      withCredentials: false,
      headers: {
        'x-ms-blob-type': 'BlockBlob',
        'Content-Type': contentType,
      },
      onUploadProgress: (evt) => {
        const total = evt.total || file.size || 0
        if (!total) return
        const pct = Math.max(0, Math.min(100, Math.round((evt.loaded / total) * 100)))
        onProgress(pct)
      },
    })

    await documents.completeUpload(pid, req.fileId)
    return req
  } catch (e: any) {
    if (shouldFallBackToLocal(e)) { setOnline(false); return storeLocally() }
    throw e
  }
}

async function deletePhoto(file: DocFile) {
  if (props.disabled) return
  const ok = await confirm({ title: 'Delete photo?', message: `Delete "${file.originalName}"?`, confirmText: 'Delete', variant: 'danger' })
  if (!ok) return
  // A locally-captured (unsynced) photo: just drop it from the local queue.
  if ((file as any).__local) {
    try {
      await removePendingPhoto((file as any).__localId)
      await loadLocal()
      ui.showSuccess('Photo removed')
    } catch (e: any) {
      ui.showError(e?.message || 'Failed to remove photo')
    }
    return
  }
  try {
    await documents.deleteFile(safeProjectId.value, file.id)
    ui.showSuccess('Photo deleted')
    await refresh()
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to delete photo')
  }
}

async function downloadPhoto(file: DocFile) {
  if ((file as any).__local) {
    // Not yet uploaded — open the local data URL.
    try { window.open((file as any).data, '_blank', 'noopener') } catch (e) { /* ignore */ }
    return
  }
  try {
    const { downloadUrl } = await documents.getDownloadUrl(safeProjectId.value, file.id)
    window.open(downloadUrl, '_blank', 'noopener')
  } catch (e: any) {
    ui.showError(e?.response?.data?.error || e?.message || 'Failed to download photo')
  }
}

async function hydrateThumbUrls(list: DocFile[]) {
  const pid = safeProjectId.value
  if (!pid) return
  const next: Record<string, string> = { ...thumbUrls.value }
  const ids = new Set(list.map((f) => String(f.id)))
  for (const k of Object.keys(next)) if (!ids.has(k)) delete next[k]
  thumbUrls.value = next

  for (const f of list) {
    if ((f as any).__local) continue // local photos render from their base64 data
    const id = String(f.id)
    if (thumbUrls.value[id]) continue
    try {
      const { previewUrl } = await documents.getPreviewUrl(pid, id)
      thumbUrls.value = { ...thumbUrls.value, [id]: previewUrl }
    } catch (e: any) {
      // ignore; thumb will just be blank
    }
  }
}

watch(photos, (list) => {
  if (!canUse.value) return
  hydrateThumbUrls(list).catch(() => { /* ignore */ })
})

// Viewer state
const viewerOpen = ref(false)
const viewerIndex = ref(0)
const viewerLoading = ref(false)
const viewerUrl = ref('')
const currentPhoto = computed(() => photos.value[viewerIndex.value] || null)

watch(viewerOpen, (open) => {
  if (!open) {
    viewerLoading.value = false
    viewerUrl.value = ''
    viewerIndex.value = 0
  }
})

async function openViewer(idx: number) {
  if (!photos.value.length) return
  viewerIndex.value = Math.max(0, Math.min(idx, photos.value.length - 1))
  viewerOpen.value = true
  await loadViewerUrl()
}

async function loadViewerUrl() {
  const f = currentPhoto.value
  if (!f) return
  // Local (unsynced) photo: view its base64 data directly, no network.
  if ((f as any).__local) {
    viewerUrl.value = (f as any).data || ''
    viewerLoading.value = false
    return
  }
  const pid = safeProjectId.value
  if (!pid) return
  viewerLoading.value = true
  viewerUrl.value = ''
  try {
    const { previewUrl } = await documents.getPreviewUrl(pid, f.id)
    viewerUrl.value = previewUrl
  } catch (e: any) {
    viewerUrl.value = thumbUrls.value[f.id] || ''
  } finally {
    viewerLoading.value = false
  }
}

async function nextPhoto() {
  if (photos.value.length <= 1) return
  viewerIndex.value = (viewerIndex.value + 1) % photos.value.length
  await loadViewerUrl()
}
async function prevPhoto() {
  if (photos.value.length <= 1) return
  viewerIndex.value = (viewerIndex.value - 1 + photos.value.length) % photos.value.length
  await loadViewerUrl()
}
</script>
