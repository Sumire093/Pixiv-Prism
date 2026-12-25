<template>
  <Transition name="modal-pop">
    <div v-if="visible" class="settings-overlay" @click.self="close">
      <div class="settings-panel">
      <h2>{{ t('settings.title') }}</h2>

      <div class="settings-tabs">
        <button class="settings-tab" :class="{ active: activeTab === 'func' }" @click="activeTab = 'func'">{{ t('settings.tabFunc') }}</button>
        <button class="settings-tab" :class="{ active: activeTab === 'other' }" @click="activeTab = 'other'">{{ t('settings.tabOther') }}</button>
        <button class="settings-tab" :class="{ active: activeTab === 'folder' }" @click="activeTab = 'folder'">{{ t('settings.tabFolder') }}</button>
      </div>

      <!-- ===== 页一：功能 ===== -->
      <div v-show="activeTab === 'func'">
      <div class="section-header">{{ t('settings.masonry') }}</div>
      <div class="section-divider"></div>
      <div class="setting-row">
        <label>{{ t('settings.columns') }}<span v-if="columnPreview >= 6 || config.columns >= 6" class="warn-icon" @mouseenter="showTip($event, t('settings.columnsWarnTip'))" @mouseleave="hideTip"><svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 14.7 13.4H1.3Z" fill="#e5484d"/><line x1="8" y1="5.4" x2="8" y2="9.6" stroke="#fff" stroke-width="1.8" stroke-linecap="round"/><circle cx="8" cy="11.7" r="1" fill="#fff"/></svg></span></label>
        <div class="slider-wrap">
          <input type="range" :value="config.columns" min="2" max="8" class="range-input" :style="rangeStyle(columnPreview, 2, 8)" @input="e => columnPreview = Number((e.target as HTMLInputElement).value)" @change="setColumn" />
          <span class="slider-val">{{ t('settings.columnsUnit', { n: columnPreview }) }}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>{{ t('settings.radius') }}</label>
        <div class="slider-wrap">
          <input type="range" v-model.number="config.picRadius" min="0" max="30" class="range-input" :style="rangeStyle(config.picRadius, 0, 30)" />
          <span class="slider-val">{{ t('settings.radiusUnit', { n: config.picRadius }) }}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>{{ t('settings.gap') }}</label>
        <div class="slider-wrap">
          <input type="range" v-model.number="config.picGap" min="4" max="40" class="range-input" :style="rangeStyle(config.picGap, 4, 40)" />
          <span class="slider-val">{{ t('settings.gapUnit', { n: config.picGap }) }}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>{{ t('settings.shadow') }}</label>
        <select v-model="config.picShadow" class="tb-select">
          <option value="none">{{ t('settings.shadowNone') }}</option>
          <option value="light">{{ t('settings.shadowLight') }}</option>
          <option value="heavy">{{ t('settings.shadowHeavy') }}</option>
        </select>
      </div>

      <div class="section-header">{{ t('settings.drift') }}</div>
      <div class="section-divider"></div>
      <div class="setting-row">
        <label>{{ t('settings.driftToggle') }}<span class="help-icon" @mouseenter="showTip($event, t('tip.driftToggle'))" @mouseleave="hideTip">?</span></label>
        <div class="toggle-wrap">
          <span class="toggle-label">{{ config.driftEnabled ? t('settings.driftOn') : t('settings.driftOff') }}</span>
          <label class="toggle-switch">
            <input type="checkbox" v-model="config.driftEnabled" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
      <template v-if="config.driftEnabled">
      <div class="setting-row">
        <label>{{ t('settings.driftBatch') }}<span class="help-icon" @mouseenter="showTip($event, t('tip.driftBatch'))" @mouseleave="hideTip">?</span></label>
        <div class="slider-wrap">
          <input type="range" min="50" max="1000" step="50" v-model.number="config.driftBatchSize" class="range-input" :style="rangeStyle(config.driftBatchSize, 50, 1000)" />
          <span class="slider-val">{{ config.driftBatchSize >= 1000 ? t('settings.unlimited') : config.driftBatchSize }}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>{{ t('settings.driftTopN') }}<span class="help-icon" @mouseenter="showTip($event, t('tip.driftTopN'))" @mouseleave="hideTip">?</span></label>
        <div class="slider-wrap">
          <input type="range" min="5" max="50" step="5" v-model.number="config.driftTopN" class="range-input" :style="rangeStyle(config.driftTopN, 5, 50)" />
          <span class="slider-val">{{ t('settings.driftTopNUnit', { n: config.driftTopN }) }}</span>
        </div>
      </div>
      <div class="setting-row">
        <label>{{ t('settings.driftSeedRank') }}<span class="help-icon" @mouseenter="showTip($event, t('tip.driftSeedRank'))" @mouseleave="hideTip">?</span></label>
        <div class="slider-wrap">
          <input type="range" min="1" :max="config.driftTopN" step="1" v-model.number="config.driftSeedRank" class="range-input" :style="rangeStyle(config.driftSeedRank, 1, config.driftTopN)" />
          <span class="slider-val">{{ t('settings.driftSeedRankUnit', { n: config.driftSeedRank }) }}</span>
        </div>
      </div>
      </template>
      <div class="setting-row">
        <label>{{ t('settings.driftWeightMode') }}<span class="help-icon" @mouseenter="showTip($event, t('tip.driftWeightMode'))" @mouseleave="hideTip">?</span></label>
        <div class="theme-btns">
          <button v-for="wm in driftWeightModes" :key="wm.value" class="theme-opt" :class="{ active: config.driftWeightMode === wm.value }" @click="config.driftWeightMode = wm.value">{{ t(wm.key) }}</button>
        </div>
      </div>

      <div class="section-header">{{ t('settings.feature') }}</div>
      <div class="section-divider"></div>
      <div class="setting-row">
        <label>{{ t('settings.preload') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.preloadTip'))" @mouseleave="hideTip">?</span></label>
        <div class="toggle-wrap">
          <span class="toggle-label">{{ config.preloadEnabled ? t('settings.driftOn') : t('settings.driftOff') }}</span>
          <label class="toggle-switch">
            <input type="checkbox" v-model="config.preloadEnabled" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
      </div>

      <!-- ===== 页二：其他 ===== -->
      <div v-show="activeTab === 'other'">
      <div class="section-header">{{ t('settings.appearance') }}</div>
      <div class="section-divider"></div>
      <div class="setting-row">
        <label>{{ t('settings.theme') }}</label>
        <div class="theme-btns">
          <button v-for="theme in themes" :key="theme.value" class="theme-opt" :class="{ active: config.themeColor === theme.value }" @click="selectTheme(theme.value)">{{ t(theme.key) }}</button>
        </div>
      </div>
      <template v-if="config.themeColor === 'glass'">
        <div class="setting-row">
          <label>{{ t('settings.bgImage') }}</label>
          <div class="path-row">
            <button class="btn-pick" @click="pickBgImage">{{ t('settings.bgPick') }}</button>
            <span class="path-text" :title="config.bgImagePath">{{ config.bgImagePath ? config.bgImagePath.split('\\').pop() : t('settings.bgNone') }}</span>
          </div>
        </div>
        <div class="setting-row">
          <label>{{ t('settings.bgBlur') }}</label>
          <div class="slider-wrap">
            <input type="range" min="0" max="30" step="1" v-model.number="config.bgBlurAmount" class="range-input" :style="rangeStyle(config.bgBlurAmount, 0, 30)" />
            <span class="slider-val">{{ t('settings.bgBlurUnit', { n: config.bgBlurAmount }) }}</span>
          </div>
        </div>
      </template>
      <div class="setting-row">
        <label>{{ t('settings.zoom') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.zoomTip'))" @mouseleave="hideTip">?</span></label>
        <div class="slider-wrap">
          <input type="range" min="0.5" max="1.5" step="0.05" v-model.number="config.zoomFactor" class="range-input" :style="rangeStyle(config.zoomFactor, 0.5, 1.5)" />
          <span class="slider-val">{{ t('settings.zoomUnit', { n: Math.round(config.zoomFactor * 100) }) }}</span>
          <button v-if="config.zoomFactor !== 1" class="btn-pick zoom-reset" @click="config.zoomFactor = 1">100%</button>
        </div>
      </div>

      <div class="section-header">{{ t('settings.pref') }}</div>
      <div class="section-divider"></div>
      <div class="setting-row">
        <label>🌐 {{ t('settings.lang') }}</label>
        <select v-model="config.locale" class="tb-select">
          <option value="zh">简体中文</option>
          <option value="zh-Hant">繁體中文</option>
          <option value="en">English</option>
          <option value="ja">日本語</option>
          <option value="ko">한국어</option>
          <option value="ru">Русский</option>
          <option value="es-ES">Español (España)</option>
          <option value="es-419">Español (Latinoamérica)</option>
          <option value="pt-PT">Português (Portugal)</option>
          <option value="pt-BR">Português (Brasil)</option>
          <option value="de">Deutsch</option>
          <option value="fr">Français</option>
          <option value="pl">Polski</option>
          <option value="tr">Türkçe</option>
          <option value="th">ไทย</option>
          <option value="uk">Українська</option>
          <option value="it">Italiano</option>
          <option value="cs">Čeština</option>
        </select>
      </div>

      <div class="setting-row">
        <label>{{ t('settings.defaultSort') }}</label>
        <select v-model="config.defaultSortMode" class="tb-select">
          <option value="random">{{ t('sort.random') }}</option>
          <option value="name-asc">{{ t('sort.name') }}</option>
          <option value="time-desc">{{ t('sort.time') }}</option>
          <option value="dim-desc">{{ t('sort.dim') }}</option>
          <option value="size-desc">{{ t('sort.size') }}</option>
        </select>
      </div>

      <div class="setting-row">
        <label>{{ t('settings.folderMemory') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.folderMemoryTip'))" @mouseleave="hideTip">?</span></label>
        <div class="toggle-wrap">
          <span class="toggle-label">{{ config.folderMemoryEnabled ? t('settings.driftOn') : t('settings.driftOff') }}</span>
          <label class="toggle-switch">
            <input type="checkbox" v-model="config.folderMemoryEnabled" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-row">
        <label>{{ t('settings.pinboard') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.pinboardTip'))" @mouseleave="hideTip">?</span></label>
        <div class="toggle-wrap">
          <span class="toggle-label">{{ config.pinboardEnabled ? t('settings.driftOn') : t('settings.driftOff') }}</span>
          <label class="toggle-switch">
            <input type="checkbox" v-model="config.pinboardEnabled" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div v-if="config.pinboardEnabled" class="setting-row">
        <label>{{ t('settings.pinboardMemory') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.pinboardMemoryTip'))" @mouseleave="hideTip">?</span></label>
        <div class="toggle-wrap">
          <span class="toggle-label">{{ config.pinboardMemoryEnabled ? t('settings.driftOn') : t('settings.driftOff') }}</span>
          <label class="toggle-switch">
            <input type="checkbox" v-model="config.pinboardMemoryEnabled" />
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>

      <div class="setting-row">
        <label>{{ t('settings.shellMenu') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.shellMenuTip'))" @mouseleave="hideTip">?</span></label>
        <div class="shell-menu-wrap">
          <span class="shell-menu-status" :class="{ on: shellMenuInstalled }">{{ shellMenuInstalled ? t('settings.shellMenuInstalled') : t('settings.shellMenuNotInstalled') }}</span>
          <button v-if="!shellMenuInstalled" class="ai-build-btn" :disabled="shellMenuBusy" @click="onInstallShellMenu">{{ shellMenuBusy ? t('settings.shellMenuInstalling') : t('settings.shellMenuInstall') }}</button>
          <button v-else class="ai-build-btn" :disabled="shellMenuBusy" @click="onUninstallShellMenu">{{ shellMenuBusy ? t('settings.shellMenuInstalling') : t('settings.shellMenuUninstall') }}</button>
        </div>
        <transition name="toast-fade">
          <div v-if="shellToast" class="ai-toast">{{ shellToast }}</div>
        </transition>
      </div>

        <div class="setting-row">
          <label>{{ t('settings.colorRef') }}</label>
          <select v-model="config.colorRef" class="tb-select">
            <option value="all">{{ t('settings.colorRefAll') }}</option>
            <option value="traditional">{{ t('settings.colorRefTraditional') }}</option>
            <option value="pantone">{{ t('settings.colorRefPantone') }}</option>
          </select>
        </div>
      </div>

      <!-- ===== 页一·其他：关于入口（右下角浅色链接）+ 详情窗口 ===== -->
      <div v-show="activeTab === 'other'">
        <div class="about-link-row">
          <button class="about-link" @click="showAbout = true">{{ aboutText('linkText') }}</button>
        </div>
      </div>

      <!-- 关于详情窗口 -->
      <Teleport to="body">
        <Transition name="modal-pop">
          <div v-if="showAbout" class="about-overlay" @click.self="showAbout = false">
            <div class="about-window" role="dialog" aria-modal="true" aria-labelledby="about-title">
              <button class="about-close" :aria-label="aboutText('close')" @click="showAbout = false">✕</button>
              <div class="about-block">
                <div class="about-heading">
                  <div id="about-title" class="about-title">{{ aboutText('title') }}</div>
                  <span class="about-version">{{ aboutText('version') }} {{ version }}</span>
                </div>
                <p class="about-note">{{ aboutText('intro') }}</p>
                <div class="about-meta">
                  <div class="about-meta-row">
                    <span class="about-meta-label">{{ aboutText('authorLabel') }}</span>
                    <span class="about-meta-value">{{ projectAuthor }}</span>
                  </div>
                  <div class="about-meta-row">
                    <span class="about-meta-label">{{ aboutText('repoLabel') }}</span>
                    <button type="button" class="about-repo-link" @click="openProjectRepo">{{ projectRepoUrl }}</button>
                  </div>
                  <div class="about-meta-row">
                    <span class="about-meta-label">{{ aboutText('licenseLabel') }}</span>
                    <span class="about-meta-value about-meta-mono">GPL-3.0-or-later</span>
                  </div>
                </div>
              </div>
              <div class="about-block">
                <div class="about-subtitle">{{ aboutText('credit') }}</div>
                <p class="about-note">{{ aboutText('thanks') }}</p>
                <p class="about-note">{{ aboutText('copyright') }}</p>
              </div>

              <div class="about-block">
                <div class="about-subtitle">{{ aboutText('componentsTitle') }}</div>
                <ul class="about-license-list">
                  <li v-for="c in components" :key="c.name" class="about-item">
                    <span class="about-item-name">{{ c.name }}</span>
                    <span class="about-item-lic">{{ c.lic }}</span>
                  </li>
                </ul>
              </div>
            </div>
          </div>
        </Transition>
      </Teleport>

      <!-- ===== 页三：当前文件夹 ===== -->
      <div v-show="activeTab === 'folder'">
        <div v-if="!hasFolderLoaded" class="folder-empty-hint">{{ t('settings.folderEmptyHint') }}</div>
        <template v-else>
        <SourceBackfill :folder="gallery.folderPath" :visible="visible" />
        <!-- 色彩索引 -->
        <div class="section-header">{{ t('settings.colorIndex') }}</div>
        <div class="section-divider"></div>
        <div class="setting-row ai-index-row">
          <label>{{ t('settings.colorIndex') }}<span class="help-icon" @mouseenter="showTip($event, t('settings.colorIndexTip'))" @mouseleave="hideTip">?</span></label>
          <div class="ai-index-controls">
            <div class="ai-index-status">{{ colorIndexStatusText }}</div>
            <button class="ai-build-btn" :disabled="colorBuilding || !hasFolderLoaded" @click="onBuildColorIndex(false)">{{ colorBuilding ? t('settings.colorBuilding') : t('settings.colorBuildNow') }}</button>
            <button class="ai-build-btn" :disabled="colorBuilding || !hasFolderLoaded" :title="t('settings.colorRebuildTip')" @click="onBuildColorIndex(true)">{{ t('settings.colorRebuild') }}</button>
            <div v-if="colorBuilding" class="ai-progress-wrap">
              <div class="ai-progress-track"><div class="ai-progress-bar" :style="{ width: colorProgressPct + '%' }"></div></div>
              <span class="ai-progress-text">{{ colorProgressText }}</span>
            </div>
          </div>
          <transition name="toast-fade">
            <div v-if="colorToast" class="ai-toast">{{ colorToast }}</div>
          </transition>
        </div>

        <!-- 数据管理 -->
        <div class="section-header">{{ t('settings.dataMgmt') }}</div>
        <div class="section-divider"></div>
        <div class="setting-row">
          <label>{{ t('settings.clearRatings') }}</label>
          <div class="data-clear-wrap">
            <button class="ai-build-btn" :disabled="!hasFolderLoaded || clearingRatings" @click="askClearRatings">{{ clearingRatings ? t('settings.clearing') : t('settings.clearNow') }}</button>
          </div>
        </div>
        <div class="setting-row">
          <label>{{ t('settings.clearDescriptions') }}</label>
          <div class="data-clear-wrap">
            <button class="ai-build-btn" :disabled="!hasFolderLoaded || clearingDescs" @click="askClearDescs">{{ clearingDescs ? t('settings.clearing') : t('settings.clearNow') }}</button>
          </div>
        </div>
        <transition name="toast-fade">
          <div v-if="clearToast" class="ai-toast">{{ clearToast }}</div>
        </transition>
        </template>
      </div>

      <button class="close-btn modal-confirm" @click="close">{{ t('settings.done') }}</button>
    </div>

    <Teleport to="body">
      <transition name="tip-fade">
        <div v-if="tip.visible" class="help-tip" :style="{ left: tip.x + 'px', top: tip.y + 'px' }">{{ tip.text }}</div>
      </transition>
    </Teleport>

    <!-- 清空评分/描述确认对话框 -->
    <Teleport to="body">
      <Transition name="modal-pop">
        <div v-if="clearConfirm" class="modal-overlay" @click.self="cancelClearConfirm">
          <div class="modal-box">
            <div class="clear-confirm-heading">
              <span class="clear-confirm-icon">&#9888;</span>
              <span class="modal-title-inline">{{ clearConfirmTitle }}</span>
            </div>
            <div class="modal-desc" style="margin-bottom:20px;font-size:13px;color:var(--text-secondary);line-height:1.7;white-space:pre-line">{{ clearConfirmMsg }}</div>
            <div class="modal-actions">
              <button class="modal-btn modal-cancel" @click="cancelClearConfirm" autofocus>{{ t('dialog.cancel') }}</button>
              <button class="modal-btn modal-confirm" @click="confirmClear">{{ t('dialog.yes') }}</button>
            </div>
          </div>
        </div>
      </Transition>
    </Teleport>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { reactive, ref, watch, onMounted, computed } from 'vue'
import { useGalleryStore } from '../stores/gallery'
import SourceBackfill from './SourceBackfill.vue'
import { version } from '../../../../../package.json'
import { setLocale, useI18n, aboutText } from '../i18n'
import { t as translateTheme } from '../i18n'

const props = defineProps<{ visible: boolean }>()
const emit = defineEmits<{ 'update:visible': [boolean] }>()

const { t } = useI18n()
const columnPreview = ref(4)
const colorToast = ref('')
const activeTab = ref<'func' | 'other' | 'folder'>('func')

// 关于 / 开源许可
const showAbout = ref(false)
const projectAuthor = 'Sumire093'
const projectRepoUrl = 'https://github.com/Sumire093/Pixiv-Prism'
function openProjectRepo() {
  void window.picrand.openProjectUrl?.()
}
const components = [
  { name: 'Electron · Vue.js · Pinia', lic: 'MIT' },
  { name: 'v-viewer · Viewer.js · ag-psd · gifuct-js', lic: 'MIT' },
  { name: 'Koffi · trash · fs-extra', lic: 'MIT' },
  { name: 'sharp (libvips)', lic: 'Apache-2.0 / LGPL-3.0' },
  { name: 'sax', lic: 'BlueOak-1.0.0' },
]

const gallery = useGalleryStore()

const config = reactive({
  columns: 4,
  picRadius: 8,
  picGap: 12,
  picShadow: 'heavy',
  themeColor: '#ffffff',
  zoomFactor: 1,
  driftBatchSize: 1000,
  driftTopN: 10,
  driftSeedRank: 2,
  driftWeightMode: 'color',
  driftEnabled: true,
  colorRef: 'traditional',
  defaultSortMode: 'random',
  bgImagePath: '',
  bgBlurAmount: 12,
  bgBrightness: 'dark' as 'dark' | 'bright',
  locale: 'zh',
  folderMemoryEnabled: true,
  preloadEnabled: true,
  pinboardEnabled: true,
  pinboardMemoryEnabled: false
})

const shellMenuInstalled = ref(false)
const shellMenuBusy = ref(false)
const shellToast = ref('')
let _shellToastTimer: ReturnType<typeof setTimeout> | null = null
function setShellToast(msg: string, ms = 3000) {
  shellToast.value = msg
  if (_shellToastTimer) clearTimeout(_shellToastTimer)
  _shellToastTimer = setTimeout(() => { shellToast.value = '' }, ms)
}
async function refreshShellMenuStatus() {
  try { shellMenuInstalled.value = (await window.picrand.shellMenuStatus?.())?.installed || false } catch { shellMenuInstalled.value = false }
}
async function onInstallShellMenu() {
  if (shellMenuBusy.value) return
  shellMenuBusy.value = true
  try {
    const r = await window.picrand.installShellMenu?.()
    if (r?.ok) { setShellToast(t('toast.shellMenuOk')); await refreshShellMenuStatus() }
    else setShellToast(t('toast.shellMenuFail', { msg: r?.error || '' }), 4000)
  } catch (e: any) { setShellToast(t('toast.shellMenuFail', { msg: e?.message || e }), 4000) }
  finally { shellMenuBusy.value = false }
}
async function onUninstallShellMenu() {
  if (shellMenuBusy.value) return
  shellMenuBusy.value = true
  try {
    const r = await window.picrand.uninstallShellMenu?.()
    if (r?.ok) { setShellToast(t('toast.shellMenuRemoved')); await refreshShellMenuStatus() }
    else setShellToast(t('toast.shellMenuFail', { msg: r?.error || '' }), 4000)
  } catch (e: any) { setShellToast(t('toast.shellMenuFail', { msg: e?.message || e }), 4000) }
  finally { shellMenuBusy.value = false }
}

const themes = [
  { key: 'settings.themeDark', label: '', value: '#1a1a2e' },
  { key: 'settings.themeLight', label: '', value: '#ffffff' },
  { key: 'settings.themeGlass', label: '', value: 'glass' },
]

const driftWeightModes = [
  { key: 'settings.driftWeightColor', label: '', value: 'color' },
  { key: 'settings.driftWeightTexture', label: '', value: 'texture' },
]

const tip = reactive({ visible: false, text: '', x: 0, y: 0 })
function showTip(e: MouseEvent, text: string) {
  tip.text = text
  tip.x = e.clientX + 14
  tip.y = e.clientY - 10
  tip.visible = true
}
function hideTip() { tip.visible = false }

function selectTheme(value: string) {
  config.themeColor = value
}

async function pickBgImage() {
  const path = await window.picrand.selectImage?.()
  if (path) {
    config.bgImagePath = path
    // 主进程分析明暗：亮图 -> 浅色玻璃配色，暗图 -> 深色玻璃配色
    const tone = await window.picrand.analyzeBgBrightness?.(path)
    if (tone) config.bgBrightness = tone
  }
}

onMounted(async () => {
  try {
    const saved = await window.picrand.readConfig?.()
    if (saved) Object.assign(config, saved)
    if (config.driftWeightMode === 'multimodal') config.driftWeightMode = 'color'
    columnPreview.value = config.columns
    applyAll()
  } catch { /* skip */ }
})

watch(config, () => {
  applyAll()
  window.picrand.saveConfig?.(JSON.parse(JSON.stringify(config)))
}, { deep: true })

watch(() => config.driftTopN, (newMax) => {
  if (config.driftSeedRank > newMax) config.driftSeedRank = newMax
})

// 全局快捷键等外部途径改动列数时，反同步到设置面板的 config，使滑块跟着动
watch(() => gallery.columns, (n) => {
  if (typeof n === 'number' && n !== config.columns) {
    config.columns = n
    columnPreview.value = n
  }
})

function applyAll() {
  gallery.columns = config.columns
  // 页面缩放：0.5 ~ 1.5，非法值回退 100%
  const zf = Number(config.zoomFactor)
  window.picrand.setZoomFactor?.(Number.isFinite(zf) && zf >= 0.5 && zf <= 1.5 ? zf : 1)
  gallery.picRadius = config.picRadius
  gallery.picGap = config.picGap
  gallery.driftBatchSize = config.driftBatchSize
  gallery.driftTopN = config.driftTopN
  gallery.driftSeedRank = config.driftSeedRank
  gallery.driftWeightMode = config.driftWeightMode
  gallery.driftEnabled = config.driftEnabled
  gallery.colorRef = config.colorRef
  gallery.folderMemoryEnabled = config.folderMemoryEnabled
  gallery.preloadEnabled = config.preloadEnabled
  gallery.pinboardEnabled = config.pinboardEnabled
  gallery.pinboardMemoryEnabled = config.pinboardMemoryEnabled
  gallery.defaultSortMode = config.defaultSortMode
  gallery.bgImagePath = config.bgImagePath
  gallery.bgBlurAmount = config.bgBlurAmount
  gallery.bgBrightness = config.bgBrightness === 'bright' ? 'bright' : 'dark'
  gallery.themeColor = config.themeColor
  setLocale(config.locale)
  const root = document.documentElement
  root.style.setProperty('--pic-radius', config.picRadius + 'px')
  root.style.setProperty('--pic-gap', config.picGap + 'px')
  root.style.setProperty('--global-bg', config.themeColor)
  const isLight = config.themeColor !== '#1a1a2e' && config.themeColor !== 'glass'
  const glassLight = config.themeColor === 'glass' && config.bgBrightness === 'bright'
  root.setAttribute('data-theme', isLight ? 'light' : config.themeColor === 'glass' ? 'glass' : 'dark')
  if (config.themeColor === 'glass') root.setAttribute('data-glass-tone', config.bgBrightness === 'bright' ? 'light' : 'dark')
  else root.removeAttribute('data-glass-tone')
  root.style.setProperty('color-scheme', (isLight || glassLight) ? 'light' : 'dark')
  window.picrand.setTitlebarTheme?.(isLight || glassLight)
  if (config.picShadow === 'none') root.style.setProperty('--pic-shadow', 'none')
  else if (config.picShadow === 'light') root.style.setProperty('--pic-shadow', '0 2px 8px rgba(0,0,0,0.3)')
  else root.style.setProperty('--pic-shadow', '0 4px 20px rgba(0,0,0,0.6)')
}

function rangeStyle(value: number, min: number, max: number) {
  const position = (value - min) / (max - min)
  return { '--range-position': Math.min(1, Math.max(0, position)) }
}

function setColumn(e: Event) { config.columns = Number((e.target as HTMLInputElement).value) }

function close() {
  emit('update:visible', false)
}

const hasFolderLoaded = computed(() => !!gallery.folderPath)

// ===== 清空评分/描述 =====
const clearingRatings = ref(false)
const clearingDescs = ref(false)
const clearToast = ref('')
let _clearToastTimer: ReturnType<typeof setTimeout> | null = null
function setClearToast(msg: string, ms = 3000) {
  clearToast.value = msg
  if (_clearToastTimer) clearTimeout(_clearToastTimer)
  _clearToastTimer = setTimeout(() => { clearToast.value = '' }, ms)
}
const clearConfirm = ref<{ kind: 'ratings' | 'descs' } | null>(null)
const clearConfirmTitle = computed(() => clearConfirm.value?.kind === 'descs' ? t('dialog.clearDescTitle') : t('dialog.clearRatingTitle'))
const clearConfirmMsg = computed(() => {
  const name = gallery.folderPath ? gallery.folderPath.split('\\').pop() : ''
  const target = clearConfirm.value?.kind === 'descs' ? t('dialog.clearDescTarget') : t('dialog.clearRatingTarget')
  return t('dialog.clearDataMsg', { target, folder: name })
})
function cancelClearConfirm() { clearConfirm.value = null }
function askClearRatings() { clearConfirm.value = { kind: 'ratings' } }
function askClearDescs() { clearConfirm.value = { kind: 'descs' } }
async function confirmClear() {
  const kind = clearConfirm.value?.kind
  clearConfirm.value = null
  if (!gallery.folderPath) return
  if (kind === 'ratings') {
    clearingRatings.value = true
    try {
      const r = await window.picrand.clearRatingsInFolder?.(gallery.folderPath)
      setClearToast(r?.cleared ? t('toast.clearRatingDone', { n: r.cleared }) : t('toast.clearNone'))
    } catch (e: any) { setClearToast(t('toast.clearFail', { msg: e?.message || e }), 4000) }
    finally { clearingRatings.value = false }
  } else if (kind === 'descs') {
    clearingDescs.value = true
    try {
      const r = await window.picrand.clearDescriptionsInFolder?.(gallery.folderPath)
      setClearToast(r?.cleared ? t('toast.clearDescDone', { n: r.cleared }) : t('toast.clearNone'))
    } catch (e: any) { setClearToast(t('toast.clearFail', { msg: e?.message || e }), 4000) }
    finally { clearingDescs.value = false }
  }
}

async function currentFolderIds(): Promise<number[]> {
  const all: any[] = await window.picrand.getAllFolders?.() || []
  const fp = gallery.folderPath
  if (!fp) return []
  // 多文件夹时 folderPath 以 '; ' 分隔（见 TopBar.loadMultipleFolders）
  const segs = fp.split(';').map((s: string) => s.trim()).filter(Boolean)
  const ids: number[] = []
  for (const seg of segs) {
    const f = all.find((x: any) => x.path === seg)
    if (f?.id) ids.push(f.id)
  }
  return ids
}

// ===== 色彩索引 =====
const colorBuilding = ref(false)
const colorProgressDone = ref(0)
const colorProgressTotal = ref(0)
const colorIndexStatus = ref<{ total: number; indexed: number } | null>(null)

const colorProgressPct = computed(() => {
  if (!colorProgressTotal.value) return 0
  return Math.min(100, Math.round((colorProgressDone.value / colorProgressTotal.value) * 100))
})
const colorProgressText = computed(() => `${colorProgressDone.value}/${colorProgressTotal.value}`)
const colorIndexStatusText = computed(() => {
  if (colorBuilding.value) return t('settings.colorBuilding')
  const s = colorIndexStatus.value
  if (!s || !s.total) return hasFolderLoaded.value ? t('settings.colorIndexNone') : t('settings.colorIndexNoFolder')
  return t('settings.colorIndexCount', { indexed: s.indexed, total: s.total })
})

async function refreshColorStatus() {
  if (!hasFolderLoaded.value) { colorIndexStatus.value = null; return }
  try {
    const ids = await currentFolderIds()
    if (!ids.length) { colorIndexStatus.value = null; return }
    const s = ids.length > 1
      ? await window.picrand.colorIndexStatusMulti?.(ids) || { total: 0, indexed: 0 }
      : await window.picrand.colorIndexStatus?.(ids[0]) || { total: 0, indexed: 0 }
    colorIndexStatus.value = s
  } catch { colorIndexStatus.value = null }
}

async function onBuildColorIndex(force = false) {
  if (colorBuilding.value) return
  const ids = await currentFolderIds()
  if (!ids.length) { colorToast.value = t('toast.noFolderSelected'); setTimeout(() => colorToast.value = '', 3000); return }
  if (force) {
    if (!confirm(t('settings.colorRebuildConfirm'))) return
  }
  colorBuilding.value = true
  const status = ids.length > 1
    ? await window.picrand.colorIndexStatusMulti?.(ids) || { total: 0, indexed: 0 }
    : await window.picrand.colorIndexStatus?.(ids[0]) || { total: 0, indexed: 0 }
  colorProgressDone.value = 0
  colorProgressTotal.value = status.total > 0 ? status.total : 1
  try {
    const result: any = ids.length > 1
      ? await window.picrand.buildColorIndexMulti?.(ids)
      : await window.picrand.buildColorIndex?.(ids[0], force)
    if (!result?.ok) {
      colorToast.value = t('toast.colorIndexFailed', { msg: result?.error || t('common.unknown') })
      setTimeout(() => colorToast.value = '', 4000)
    } else {
      const n = result?.total || 0
      if (n > 0) {
        colorToast.value = t('toast.colorIndexDone')
      } else {
        const st = ids.length > 1
          ? await window.picrand.colorIndexStatusMulti?.(ids)
          : await window.picrand.colorIndexStatus?.(ids[0])
        const remain = (st as any)?.total || 0
        colorToast.value = remain > 0 ? t('toast.colorIndexAllDone') : t('toast.colorIndexEmpty')
      }
      setTimeout(() => colorToast.value = '', 3000)
    }
  } catch (err: any) {
    colorToast.value = t('toast.colorIndexError', { msg: err?.message || err })
    setTimeout(() => colorToast.value = '', 4000)
  } finally {
    colorBuilding.value = false
    await refreshColorStatus()
  }
}

// 避免组件 setup 顶层只订阅一次 + close() 取消订阅后不再重订导致索引后台跑但进度条不更新。
let _unsubColorProgress: (() => void) | null = null
function _subscribeProgress() {
  _unsubscribeProgress()
  try {
    if (window.picrand?.onColorIndexProgress) {
      _unsubColorProgress = window.picrand.onColorIndexProgress((p: { done: number; total: number }) => {
        colorProgressDone.value = p.done
        colorProgressTotal.value = p.total
      })
    }
  } catch {}
}
function _unsubscribeProgress() {
  try { _unsubColorProgress?.() } catch {}
  _unsubColorProgress = null
}
watch(() => props.visible, (v) => {
  if (v) {
    // 面板打开时把滑块同步为当前实际缩放（用户可能用 Ctrl+滚轮 / Ctrl+- 改过）
    const cur = Number(window.picrand.getZoomFactor?.())
    if (Number.isFinite(cur) && cur >= 0.5 && cur <= 1.5) config.zoomFactor = Math.round(cur * 20) / 20
    _subscribeProgress(); refreshColorStatus(); refreshShellMenuStatus()
  }
  else { _unsubscribeProgress() }
}, { immediate: true })

watch(() => gallery.folderPath, () => { refreshColorStatus() })
</script>

<style scoped>
.settings-overlay {
  position: fixed; inset: 0; z-index: 500;
  background: var(--overlay-bg);
  display: flex; align-items: center; justify-content: center;
}
.settings-panel {
  background: var(--bg-panel-solid); border: 1px solid var(--border-color);
  border-radius: var(--dialog-radius); padding: 24px; width: min(490px, 94vw); height: 640px;
  overflow-y: auto;
}
.settings-panel::-webkit-scrollbar-track { margin: var(--dialog-radius) 0; }
h2 { margin: 0 0 12px; font-size: 16px; color: var(--text-primary); }

.settings-tabs {
  display: flex; gap: 4px; margin-bottom: 14px;
  border-bottom: 1px solid var(--border-color);
}
.settings-tab {
  flex: 1; padding: 7px 4px; font-size: 12px;
  background: transparent; color: var(--text-muted);
  border: none; border-bottom: 2px solid transparent;
  cursor: pointer; transition: color .15s, border-color .15s;
}
.settings-tab:hover { color: var(--text-primary); }
.settings-tab.active {
  color: var(--accent-color, #5b8cff);
  border-bottom-color: var(--accent-color, #5b8cff);
}
.folder-empty-hint {
  text-align: center; color: var(--text-muted); font-size: 13px;
  padding: 40px 8px;
}

.section-header {
  margin-top: 12px;
  font-size: 12px; font-weight: 600; text-transform: uppercase;
  color: var(--text-muted); letter-spacing: 1px;
}
.section-divider {
  height: 1px; margin: 8px 0 14px;
  background: var(--border-color); opacity: 0.6;
}

.setting-row {
  display: flex; align-items: center; gap: 12px; margin-bottom: 14px;
}
.setting-row > label:first-child {
  flex: 0 0 80px; font-size: 13px; color: var(--text-muted);
  display: flex; align-items: center; gap: 4px;
}
.slider-wrap {
  flex: 1; display: flex; align-items: center; gap: 8px;
}
.range-input {
  --range-thumb-size: 14px;
  --range-blue: #0078d4;
  flex: 1;
  -webkit-appearance: none; appearance: none;
  height: 18px;
  background: transparent; cursor: pointer;
}
.range-input:focus-visible {
  outline: 2px solid var(--range-blue); outline-offset: 2px; border-radius: 6px;
}
.range-input::-webkit-slider-runnable-track {
  /* The thumb's center travels inside the track by half its width at each end. */
  --range-fill: calc(var(--range-position) * (100% - var(--range-thumb-size)) + var(--range-thumb-size) / 2);
  height: 6px; border-radius: 3px;
  background: linear-gradient(to right, var(--range-blue) var(--range-fill), #cce6fa var(--range-fill));
}
.range-input::-webkit-slider-thumb {
  -webkit-appearance: none; appearance: none;
  width: var(--range-thumb-size); height: var(--range-thumb-size); border-radius: 50%;
  margin-top: -4px; background: var(--range-blue); border: none;
}
.range-input:hover::-webkit-slider-thumb { background: #106ebe; }
.slider-val { font-size: 12px; color: var(--text-muted); min-width: 36px; text-align: right; }

.tb-select {
  padding: 4px 10px; background: var(--bg-input-solid);
  border: 1px solid var(--border-color); border-radius: 4px; color: var(--text-secondary); font-size: 13px;
}

.help-icon {
  display: inline-flex; align-items: center; justify-content: center;
  width: 15px; height: 15px; border-radius: 50%;
  background: var(--bg-hover); color: var(--text-muted);
  font-size: 10px; font-weight: 700; line-height: 1;
  cursor: help; user-select: none; flex-shrink: 0;
  transition: background 0.15s, color 0.15s;
}
.help-icon:hover { background: var(--btn-primary-bg); color: var(--text-primary); }

.warn-icon {
  display: inline-flex; align-items: center; justify-content: center;
  margin-left: 5px; cursor: help; user-select: none; flex-shrink: 0;
  vertical-align: -2px; transition: transform 0.15s;
}
.warn-icon:hover { transform: scale(1.15); }

.help-tip {
  position: fixed; z-index: 10000; pointer-events: none;
  max-width: 260px; padding: 8px 12px;
  background: var(--bg-panel-solid); color: var(--text-secondary);
  border: 1px solid var(--border-color); border-radius: 6px;
  font-size: 12px; line-height: 1.6;
  box-shadow: 0 4px 16px rgba(0,0,0,0.3);
}
.tip-fade-enter-active { transition: opacity 0.15s ease; }
.tip-fade-leave-active { transition: opacity 0.1s ease; }
.tip-fade-enter-from, .tip-fade-leave-to { opacity: 0; }

.theme-btns { display: flex; gap: 8px; }
.theme-opt {
  height: 30px; padding: 0 12px;
  border: 1px solid var(--border-color);
  border-radius: 6px; background: var(--bg-input);
  color: var(--text-muted); font-size: 12px; cursor: pointer;
  transition: all 0.15s;
}
.theme-opt:hover { background: var(--bg-hover); color: var(--text-primary); }
.theme-opt.active { border-color: var(--btn-primary-bg); color: var(--text-primary); background: var(--bg-hover); }

.path-row { display: flex; align-items: center; gap: 8px; flex: 1; }
.btn-pick {
  height: 28px; padding: 0 12px;
  border: 1px solid var(--border-color); border-radius: 5px;
  background: var(--bg-input); color: var(--text-secondary);
  font-size: 12px; cursor: pointer; white-space: nowrap;
}
.btn-pick:hover { background: var(--bg-hover); color: var(--text-primary); }
.zoom-reset { height: 22px; padding: 0 8px; font-size: 11px; }
.path-text {
  font-size: 11px; color: var(--text-muted);
  overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
}

.toggle-wrap { display: flex; align-items: center; gap: 10px; }
.toggle-label { font-size: 13px; color: var(--text-secondary); min-width: 24px; }
.toggle-switch { position: relative; display: inline-block; width: 40px; height: 22px; cursor: pointer; }
.toggle-switch input { opacity: 0; width: 0; height: 0; }
.toggle-slider {
  position: absolute; inset: 0;
  background: #555; border-radius: 11px;
  transition: background 0.2s;
}
.toggle-slider::before {
  content: ''; position: absolute; left: 3px; top: 3px;
  width: 16px; height: 16px; border-radius: 50%;
  background: #ccc; transition: transform 0.2s;
}
.toggle-switch input:checked + .toggle-slider { background: #5a8fd4; }
.toggle-switch input:checked + .toggle-slider::before { transform: translateX(18px); background: #fff; }

.shell-menu-wrap { display: flex; align-items: center; gap: 10px; flex: 1; }
.shell-menu-status {
  font-size: 12px; color: var(--text-muted);
  padding: 2px 8px; border-radius: 4px; background: var(--bg-input);
}
.shell-menu-status.on { color: #6ee0a3; }

.close-btn {
  width: 100%; padding: 10px; margin-top: 8px; border: none; border-radius: 8px;
  cursor: pointer; font-size: 14px;
}

.ai-index-row { flex-direction: column; gap: 8px; }
.ai-index-controls { display: flex; flex-direction: column; gap: 6px; width: 100%; }
.ai-index-status { font-size: 12px; color: var(--text-secondary); }
.ai-build-btn {
  padding: 7px 12px; border: 1px solid var(--border-color); border-radius: 6px;
  background: var(--bg-input); color: var(--text-primary); cursor: pointer; font-size: 12px;
}
.ai-build-btn:disabled { opacity: 0.5; cursor: default; }
.ai-build-btn:hover:not(:disabled) { background: var(--bg-hover); }
.ai-progress-wrap { display: flex; align-items: center; gap: 8px; }
.ai-progress-track { flex: 1; height: 6px; background: var(--bg-input-solid); border-radius: 3px; overflow: hidden; }
.ai-progress-bar { height: 100%; background: #6b8cff; transition: width 0.2s; }
.ai-progress-text { font-size: 11px; color: var(--text-muted); white-space: nowrap; }
.ai-toast {
  margin-top: 6px; padding: 6px 10px; border-radius: 6px;
  background: var(--bg-toast, rgba(24,24,30,0.85));
  color: var(--text-primary); font-size: 12px;
}
</style>

<style>
/* 清空评分或描述的确认对话框 */
.clear-confirm-heading {
  display: flex; align-items: center; gap: 8px; margin-bottom: 12px;
}
.clear-confirm-icon {
  font-size: 20px; line-height: 1; flex-shrink: 0; color: #e0a800;
}
.modal-title-inline {
  font-size: 14px; font-weight: 600; color: var(--text-primary);
}

/* ===== 关于入口链接（在"其他"tab 内，scoped 可命中，但与详情窗口统一放此处）===== */
.about-link-row {
  display: flex; justify-content: flex-end;
  margin-top: 24px; padding-top: 14px;
  border-top: 1px solid var(--border-color);
}
.about-link {
  background: transparent; border: none; cursor: pointer;
  font-size: 12px; color: var(--text-muted);
  text-decoration: none; padding: 2px 4px;
  transition: color 0.15s;
}
.about-link:hover { color: var(--text-primary); }

/* ===== 关于详情窗口（Teleported to body，必须非 scoped）===== */
.about-overlay {
  position: fixed; inset: 0; z-index: 700;
  background: var(--overlay-bg);
  display: flex; align-items: center; justify-content: center;
}
.about-window {
  position: relative;
  background: var(--bg-panel-solid); border: 1px solid var(--border-color);
  border-radius: 12px; padding: 24px; width: 480px;
  max-height: 82vh; overflow-y: auto;
}
.about-close {
  position: absolute; top: 10px; right: 12px;
  width: 26px; height: 26px; border-radius: 6px;
  background: transparent; border: none; cursor: pointer;
  color: var(--text-muted); font-size: 14px; line-height: 1;
  display: flex; align-items: center; justify-content: center;
  transition: background 0.15s, color 0.15s;
}
.about-close:hover { background: var(--border-color); color: var(--text-primary); }

.about-block:not(:last-child) { margin-bottom: 16px; }
.about-heading { display: flex; align-items: center; gap: 10px; margin-bottom: 8px; }
.about-version { font-size: 11px; font-weight: 600; color: var(--text-secondary); background: var(--bg-input); padding: 3px 9px; border-radius: 12px; }
.about-block:first-of-type { padding-right: 28px; }
.about-title { font-size: 18px; font-weight: 700; color: var(--text-primary); }
.about-subtitle { font-size: 13px; font-weight: 600; color: var(--text-primary); margin-bottom: 8px; }
.about-license-list { list-style: none; margin: 0; padding: 0; }
.about-item {
  display: flex; justify-content: space-between; align-items: center;
  padding: 4px 0; font-size: 12px; color: var(--text-primary);
  border-bottom: 1px solid var(--border-color);
}
.about-item:last-child { border-bottom: none; }
.about-item-name { color: var(--text-primary); }
.about-item-lic {
  color: var(--text-secondary); font-size: 11px;
  font-family: 'Consolas', 'SF Mono', monospace;
}
.about-note {
  margin: 4px 0 0; font-size: 12px; line-height: 1.6;
  color: var(--text-secondary); word-break: break-word;
}
.about-meta {
  margin-top: 12px; padding: 8px 12px;
  border: 1px solid var(--border-color); border-radius: 8px;
  background: var(--bg-input);
  display: flex; flex-direction: column; gap: 6px;
}
.about-meta-row {
  display: flex; align-items: baseline; justify-content: space-between;
  gap: 12px; font-size: 12px; line-height: 1.5;
}
.about-meta-label {
  color: var(--text-muted); flex-shrink: 0;
}
.about-meta-value {
  color: var(--text-primary); font-weight: 500; text-align: right;
}
.about-meta-mono {
  font-family: 'Consolas', 'SF Mono', monospace; font-size: 11px;
}
.about-repo-link {
  background: transparent; border: none; padding: 0; cursor: pointer;
  color: var(--btn-primary-bg, #0078d4); font-size: 12px; text-align: right;
  word-break: break-all; text-decoration: none;
}
.about-repo-link:hover { text-decoration: underline; }
</style>
