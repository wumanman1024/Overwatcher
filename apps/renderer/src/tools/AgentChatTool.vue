<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useRouter } from 'vue-router'
import ToolboxPage from '../ToolboxPage.vue'
import { confirmAction } from '../confirm-dialog'
import { useModels } from '../use-models'
import { parseReasoningEfforts } from '@localforge/shared/model-config'
import type { LlmChatRequest } from '@localforge/shared/model-config'

type ChatImage = { id: string; name: string; url: string }
type ChatEntry = { id: string; role: 'user' | 'assistant'; content: string; images?: ChatImage[]; state: 'complete' | 'pending' | 'failed' }
const STORAGE_KEY = 'localforge:agent-chat'
const router = useRouter()
const { models, activeModel, setActive, ready: modelsReady, loadError: modelsError } = useModels()
const entries = ref<ChatEntry[]>([])
const input = ref('')
const pendingImages = ref<ChatImage[]>([])
const imageInput = ref<HTMLInputElement>()
const loadingImages = ref(false)
const dragging = ref(false)
const busy = ref(false)
const notice = ref('')
const transcript = ref<HTMLElement>()
const effortOptions = computed(() => parseReasoningEfforts(activeModel.value?.effort))
const selectedEffort = ref('')
watch(() => [activeModel.value?.id, activeModel.value?.effort], () => { selectedEffort.value = effortOptions.value[0] }, { immediate: true, flush: 'sync' })
let unsubs: Array<() => void> = []
let disposed = false
const canSend = computed(() => (!!input.value.trim() || pendingImages.value.length > 0) && !!activeModel.value && modelsReady.value && !busy.value && !loadingImages.value)
const scrollToEnd = () => nextTick(() => { if (transcript.value) transcript.value.scrollTop = transcript.value.scrollHeight })
const cleanup = () => { for (const unsubscribe of unsubs.splice(0)) unsubscribe() }
const makeId = () => crypto.randomUUID()

function saveConversation() {
  try {
    const snapshot = entries.value.map((entry) => entry.state === 'pending' ? { ...entry, state: 'failed' } : entry)
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch { notice.value = '对话无法保存到本机，当前页面仍可继续使用。' }
}

onMounted(() => {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STORAGE_KEY) || '[]')
    if (Array.isArray(saved)) entries.value = saved.flatMap((item): ChatEntry[] => {
      if (!item || typeof item !== 'object' || (item.role !== 'user' && item.role !== 'assistant') || typeof item.content !== 'string') return []
      const images: ChatImage[] = Array.isArray(item.images) ? item.images.flatMap((image: unknown): ChatImage[] => {
        if (!image || typeof image !== 'object') return []
        const value = image as Partial<ChatImage>
        return typeof value.url === 'string' && /^data:image\/(png|jpeg|webp|gif);base64,/.test(value.url) ? [{ id: makeId(), name: typeof value.name === 'string' ? value.name : '图片', url: value.url }] : []
      }) : []
      return [{ id: makeId(), role: item.role, content: item.content, images, state: item.state === 'complete' ? 'complete' : 'failed' }]
    })
  } catch { notice.value = '上次对话读取失败，可以开始新的对话。' }
  void scrollToEnd()
})
watch(entries, () => { saveConversation(); void scrollToEnd() }, { deep: true })
onBeforeUnmount(() => { disposed = true; cleanup(); saveConversation() })

const readImage = (file: File) => new Promise<ChatImage>((resolve, reject) => {
  const reader = new FileReader()
  reader.onload = () => typeof reader.result === 'string' ? resolve({ id: makeId(), name: file.name || '粘贴的图片', url: reader.result }) : reject(new Error('读取图片失败'))
  reader.onerror = () => reject(new Error(`无法读取图片：${file.name || '未命名'}`))
  reader.readAsDataURL(file)
})

async function addImages(files: File[]) {
  if (!files.length || busy.value || loadingImages.value) return
  if (files.some((file) => !/^image\/(png|jpeg|webp|gif)$/.test(file.type))) { notice.value = '请选择 PNG、JPEG、WebP 或 GIF 图片。'; return }
  if (files.some((file) => !file.size || file.size > 4 * 1024 * 1024)) { notice.value = '每张图片需大于 0 且不超过 4 MB。'; return }
  if (files.length + pendingImages.value.length > 4) { notice.value = '每条消息最多添加 4 张图片。'; return }
  loadingImages.value = true
  try { pendingImages.value.push(...await Promise.all(files.map(readImage))); notice.value = '' }
  catch (error) { notice.value = error instanceof Error ? error.message : '读取图片失败。' }
  finally { loadingImages.value = false }
}

function onImagesSelected(event: Event) {
  const target = event.target as HTMLInputElement
  void addImages(Array.from(target.files ?? []))
  target.value = ''
}

function onPaste(event: ClipboardEvent) {
  const files = Array.from(event.clipboardData?.files ?? []).filter((file) => file.type.startsWith('image/'))
  if (files.length) void addImages(files)
}

function onDrop(event: DragEvent) {
  dragging.value = false
  const files = Array.from(event.dataTransfer?.files ?? [])
  if (files.length) void addImages(files)
}

function messageContent(entry: Pick<ChatEntry, 'content' | 'images'>): LlmChatRequest['messages'][number]['content'] {
  if (!entry.images?.length) return entry.content
  return [
    ...(entry.content ? [{ type: 'text' as const, text: entry.content }] : []),
    ...entry.images.map((image) => ({ type: 'image_url' as const, image_url: { url: image.url } }))
  ]
}

function send() {
  if (!canSend.value) return
  if (!window.llmTools) { notice.value = 'AI 组件未加载，请重启应用。'; return }
  const config = activeModel.value
  if (!config) return
  const text = input.value.trim()
  const images = pendingImages.value.map((image) => ({ ...image }))
  const user: ChatEntry = { id: makeId(), role: 'user', content: text, images, state: 'pending' }
  const answer: ChatEntry = { id: makeId(), role: 'assistant', content: '', state: 'pending' }
  const history = entries.value.filter((entry) => entry.state === 'complete').map((entry) => ({ role: entry.role, content: messageContent(entry) }))
  entries.value.push(user, answer)
  input.value = ''
  pendingImages.value = []
  notice.value = ''
  busy.value = true
  const userEntry = entries.value[entries.value.length - 2]
  const answerEntry = entries.value[entries.value.length - 1]
  const fail = (error: string) => {
    cleanup()
    userEntry.state = 'failed'
    answerEntry.state = 'failed'
    const safeError = config.apiKey ? error.split(config.apiKey).join('[已隐藏密钥]') : error
    notice.value = `请求失败：${safeError}`
    if (!input.value.trim()) input.value = text
    if (!pendingImages.value.length) pendingImages.value = images
    busy.value = false
  }
  try {
    const stream = window.llmTools.chatStream({ config: { ...config, effort: effortOptions.value.includes(selectedEffort.value) ? selectedEffort.value : effortOptions.value[0] }, messages: [...history, { role: 'user', content: messageContent(user) }] })
    unsubs.push(stream.onChunk((delta) => { if (!disposed) answerEntry.content += delta }))
    unsubs.push(stream.onDone(() => {
      if (disposed) return
      if (!answerEntry.content.trim()) { fail('模型没有返回内容，请检查模型配置后重试。'); return }
      cleanup()
      userEntry.state = 'complete'
      answerEntry.state = 'complete'
      busy.value = false
    }))
    unsubs.push(stream.onError((error) => { if (!disposed) fail(error) }))
  } catch (error) { fail(error instanceof Error ? error.message : String(error)) }
}

function onComposerKeydown(event: KeyboardEvent) {
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) { event.preventDefault(); send() }
}

async function clearConversation() {
  if (!entries.value.length || busy.value) return
  if (!(await confirmAction('清空当前聊天记录？此操作无法撤销。', '清空对话'))) return
  entries.value = []
  notice.value = ''
}

async function copyAnswer(content: string) {
  try { await navigator.clipboard.writeText(content); notice.value = '回复已复制。' }
  catch { notice.value = '复制失败，请手动选择文本复制。' }
}
</script>

<template>
  <ToolboxPage>
    <header class="toolbox-heading">
      <div><p>智能体 / CHAT</p><h2>智能体聊天</h2><span>使用已配置的模型连续对话，聊天记录保存在本机。</span></div>
      <button class="back-button" @click="router.push({ name: 'portal', query: { category: 'agent' } })">‹ 返回工具列表</button>
    </header>
    <section class="agent-chat" :class="{ 'is-dragging': dragging }" aria-label="智能体聊天" @paste="onPaste" @dragover.prevent="dragging = true" @dragleave="dragging = false" @drop.prevent="onDrop">
      <header class="agent-chat-header">
        <label>对话模型 <select :value="activeModel?.id ?? ''" :disabled="!models.length || busy" @change="setActive(($event.target as HTMLSelectElement).value)">
          <option v-if="!models.length" value="">未配置模型</option>
          <option v-for="model in models" :key="model.id" :value="model.id">{{ model.name }}（{{ model.modelId }}）</option>
        </select></label>
        <label>思考强度 <select v-model="selectedEffort" :disabled="!activeModel || busy"><option v-for="level in effortOptions" :key="level" :value="level">{{ level }}</option></select></label>
        <button type="button" :disabled="!entries.length || busy" @click="clearConversation">清空对话</button>
      </header>
      <p v-if="modelsError" class="agent-chat-notice error">{{ modelsError }}</p>
      <p v-else-if="!modelsReady" class="agent-chat-notice">正在读取模型配置…</p>
      <p v-else-if="!models.length" class="agent-chat-notice">请先在左下角「模型管理」添加模型。</p>
      <div ref="transcript" class="agent-chat-transcript" aria-label="聊天记录" role="log" aria-live="polite">
        <div v-if="!entries.length" class="agent-chat-empty"><strong>开始一段对话</strong><span>输入问题、粘贴内容，或让智能体帮你梳理思路。</span><small>消息将发送给所选模型服务。</small></div>
        <article v-for="entry in entries" :key="entry.id" class="agent-chat-message" :class="[entry.role, entry.state]">
          <div class="agent-chat-avatar" aria-hidden="true">{{ entry.role === 'user' ? '我' : 'AI' }}</div>
          <div class="agent-chat-bubble"><div class="agent-chat-meta"><strong>{{ entry.role === 'user' ? '你' : '智能体' }}</strong><span v-if="entry.state === 'failed'">未完成</span><button v-if="entry.role === 'assistant' && entry.content" type="button" @click="copyAnswer(entry.content)">复制</button></div><div v-if="entry.images?.length" class="agent-chat-images"><img v-for="image in entry.images" :key="image.id" :src="image.url" :alt="image.name" /></div><p v-if="entry.content">{{ entry.content }}</p><p v-else-if="entry.role === 'assistant' && entry.state === 'pending'" class="agent-chat-thinking">正在等待模型回复…</p><p v-else-if="entry.role === 'assistant'" class="agent-chat-thinking">没有收到回复</p></div>
        </article>
      </div>
      <form class="agent-chat-composer" @submit.prevent="send">
        <div v-if="pendingImages.length" class="agent-chat-attachments" aria-label="待发送图片"><div v-for="image in pendingImages" :key="image.id" class="agent-chat-attachment"><img :src="image.url" :alt="image.name" /><button type="button" :aria-label="`移除${image.name}`" @click="pendingImages = pendingImages.filter(item => item.id !== image.id)">×</button></div></div>
        <label class="visually-hidden" for="agent-chat-input">输入消息</label>
        <textarea id="agent-chat-input" v-model="input" rows="3" placeholder="输入消息，或粘贴、拖入图片" @keydown="onComposerKeydown"></textarea>
        <input ref="imageInput" class="visually-hidden" type="file" accept="image/png,image/jpeg,image/webp,image/gif" multiple @change="onImagesSelected" />
        <div><div class="agent-chat-composer-tools"><button type="button" :disabled="busy || loadingImages" @click="imageInput?.click()">添加图片</button><span>{{ loadingImages ? '正在读取图片…' : '支持粘贴或拖入图片 · 每张不超过 4 MB' }}</span></div><button class="primary" type="submit" :disabled="!canSend">{{ busy ? '回复中…' : '发送' }}</button></div>
        <small class="agent-chat-hint">Enter 发送 · Shift + Enter 换行；图片需使用支持视觉输入的模型。</small>
      </form>
      <p v-if="notice" class="agent-chat-notice" role="status">{{ notice }}</p>
    </section>
  </ToolboxPage>
</template>
