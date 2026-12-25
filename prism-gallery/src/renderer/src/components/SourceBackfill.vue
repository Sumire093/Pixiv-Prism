<template>
  <section class="source-backfill">
    <h4>{{ text.title }}</h4>
    <p v-if="folder.includes('; ')">{{ text.single }}</p>
    <template v-else>
      <p>{{ text.help }}</p>
      <p class="path" :title="folder">{{ folder }}</p>
      <p role="status" v-if="busy">{{ busy === 'scan' ? text.scanning : text.writing }} {{ done }}{{ busy === 'write' ? ' / ' + selected.size : '' }}</p>
      <template v-else>
        <p role="status" v-if="report" class="source-result">{{ report }}</p>
        <template v-if="preview?.rows.length">
          <p>{{ text.review }}</p>
          <div class="selection">
            <label><input type="checkbox" :checked="selected.size === preview.rows.length" :indeterminate="!!selected.size && selected.size < preview.rows.length" @change="selectAll(($event.target as HTMLInputElement).checked)">{{ text.all }} ({{ selected.size }})</label>
            <div v-if="pages > 1">
              <button :disabled="!page" @click="page--">‹</button>
              {{ page + 1 }} / {{ pages }}
              <button :disabled="page + 1 >= pages" @click="page++">›</button>
            </div>
          </div>
          <div class="files" :key="page">
            <label v-for="(row,i) in preview.rows.slice(offset,offset+limit)" :key="row.name">
              <input type="checkbox" :checked="selected.has(offset+i)" @change="toggle(offset+i)">
              <span :title="row.name">{{ row.name }}</span><small>{{ row.id }} · p{{ row.index }}</small>
            </label>
          </div>
          <div class="buttons">
            <button @click="reset">{{ text.cancel }}</button>
            <button class="primary source-write" :disabled="!selected.size" @click="apply">{{ text.confirm }} ({{ selected.size }})</button>
          </div>
        </template>
        <button v-else class="primary source-scan" @click="scan">{{ text.scan }}</button>
      </template>
    </template>
  </section>
</template>

<script setup lang="ts">
import { computed, ref, shallowRef, watch, onUnmounted } from 'vue'
import { useI18n } from '../i18n'
const props = defineProps<{ folder: string, visible: boolean }>()
const { locale } = useI18n()
const text = computed(() => locale.value.startsWith('zh') ? {
  title:'为历史图片补全 Pixiv 来源信息', single:'请先打开单个文件夹。', scan:'扫描当前文件夹',
  help:'按文件名识别当前文件夹及子文件夹中的 PNG、JPEG。确认后将来源写入图片的 XMP，不重新压缩图片，已有 Pixiv 来源会保留。',
  review:'请取消勾选并非来自 Pixiv 的图片。', confirm:'确认写入', cancel:'取消', all:'全选',
  scanning:'已扫描', writing:'正在写入', found:'可补全', skipped:'跳过', failed:'失败', written:'已写入',
  error:'操作未完成，请检查文件夹是否可用后重新扫描。'
} : {
  title:'Add missing Pixiv sources', single:'Open one folder first.', scan:'Scan current folder',
  help:'Find PNG and JPEG files by name in this folder and its subfolders. After confirmation, write XMP without recompressing images or replacing existing Pixiv sources.',
  review:'Deselect any files that did not come from Pixiv.', confirm:'Confirm write', cancel:'Cancel', all:'Select all',
  scanning:'Scanned', writing:'Writing', found:'Eligible', skipped:'Skipped', failed:'Failed', written:'Updated',
  error:'Could not finish. Check the folder and scan again.'
})
const busy = ref<''|'scan'|'write'>('')
const done = ref(0), page = ref(0)
const limit = 50
const preview = shallowRef<Awaited<ReturnType<typeof window.picrand.scanPixivSources>>>()
const selected = ref(new Set<number>())
const pages = computed(() => Math.ceil((preview.value?.rows.length || 0) / limit))
const offset = computed(() => page.value * limit)
const result = ref<{ written?: number, skipped: number, failed: number }>()
const error = ref(false)
const report = computed(() => {
  if (error.value) return text.value.error
  const r = result.value, t = text.value
  if (!r) return ''
  return [r.written === undefined ? t.found + ' ' + preview.value?.rows.length : t.written + ' ' + r.written,
    t.skipped + ' ' + r.skipped, t.failed + ' ' + r.failed].join(' · ')
})
function selectAll(all: boolean) { selected.value = new Set(all ? preview.value?.rows.keys() : []) }
function toggle(i: number) { if (selected.value.has(i)) selected.value.delete(i); else selected.value.add(i) }
function reset() {
  preview.value = undefined
  result.value = undefined
  error.value = false
  selected.value.clear()
  page.value = 0
}
watch(() => [props.folder, props.visible], () => { if (!busy.value) reset() })
const unsubscribe = window.picrand.onPixivSourceProgress(n => { done.value = n })
onUnmounted(unsubscribe)
async function scan() {
  if (busy.value) return
  reset()
  const folder = props.folder
  busy.value = 'scan'
  done.value = 0
  try {
    const data = await window.picrand.scanPixivSources(folder)
    if (folder !== props.folder || !props.visible) return
    preview.value = data
    result.value = { skipped: data.skipped, failed: data.failed }
    selectAll(true)
  } catch { error.value = true }
  finally { busy.value = '' }
}
async function apply() {
  if (!preview.value || !selected.value.size || busy.value) return
  const folder = props.folder
  busy.value = 'write'
  done.value = 0
  try {
    const stats = await window.picrand.applyPixivSources(preview.value.token, [...selected.value])
    reset()
    if (folder === props.folder) result.value = stats
  } catch { reset(); error.value = true }
  finally { busy.value = '' }
}
</script>

<style scoped>
.source-backfill { margin: 12px 0 20px; font-size: 12px; }
h4 { margin: 0 0 10px; padding-bottom: 8px; border-bottom: 1px solid var(--border-color); color: var(--text-muted); }
p { margin: 6px 0; line-height: 1.6; }
.path, span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.path, small { color: var(--text-muted); }
.selection, label, .buttons { display: flex; align-items: center; gap: 6px; }
.selection { justify-content: space-between; }
.files { max-height: 148px; overflow-y: auto; border-block: 1px solid var(--border-color); margin: 8px 0; }
label { min-height: 28px; cursor: pointer; }
input { accent-color: #0078d4; }
small { margin-left: auto; flex-shrink: 0; font-size: 11px; }
.buttons { justify-content: flex-end; }
button { padding: 6px 12px; border-radius: 6px; border: 1px solid var(--border-color); background: transparent; color: inherit; cursor: pointer; }
.primary { background: #0078d4; color: white; border-color: transparent; }
.primary:hover { background: #006cbe; }
button:disabled { opacity: .5; cursor: default; }
</style>
