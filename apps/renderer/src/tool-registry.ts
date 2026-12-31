import { computed, ref } from 'vue'

export type ToolCategory = 'all' | 'file' | 'data' | 'agent' | 'design' | 'network' | 'system'

export type ToolView =
  | 'model-viewer'
  | 'cleanup'
  | 'json'
  | 'data-lab'
  | 'stats'
  | 'radix'
  | 'bytes'
  | 'crypto'
  | 'diff'
  | 'convert'
  | 'color'
  | 'image-compress'
  | 'image-crop'
  | 'background-remove'
  | 'screen-color'
  | 'screenshot'
  | 'qrcode'
  | 'ip-check'
  | 'network-diagnosis'
  | 'ports'
  | 'volta'
  | 'nvm'
  | 'assistant-prompt'
  | 'menu-sql'
  | 'agent-chat'
  | 'stock-watcher'
  | 'shutdown-timer'
  | 'stand-reminder'

export interface ToolCategoryItem {
  id: ToolCategory
  label: string
  icon: string
}

export interface PortalToolItem {
  id: ToolView
  category: Exclude<ToolCategory, 'all'>
  title: string
  description: string
  state: string
  keywords?: string
}

export const TOOL_CATEGORIES: ToolCategoryItem[] = [
  { id: 'all', label: '全部工具', icon: 'dashboard' },
  { id: 'file', label: '文件工具', icon: 'folder' },
  { id: 'data', label: '数据工具', icon: 'code' },
  { id: 'agent', label: '智能体', icon: 'agent' },
  { id: 'design', label: '设计工具', icon: 'palette' },
  { id: 'network', label: '网络工具', icon: 'globe' },
  { id: 'system', label: '系统工具', icon: 'clock' }
]

export const PORTAL_TOOLS: PortalToolItem[] = [
  { id: 'cleanup', category: 'file', title: '批量清理目录', description: '递归扫描并清理 node_modules 或指定名称的目录。', state: '文件工具', keywords: 'clean delete node_modules folder' },
  { id: 'json', category: 'data', title: 'JSON 格式化', description: '格式化、压缩、键排序与本地校验。', state: '数据工具', keywords: 'json format minify validate' },
  { id: 'data-lab', category: 'data', title: '开发数据转换台', description: 'Base64、URL、时间戳与 JWT 的本地转换和解析。', state: '数据工具', keywords: 'base64 url timestamp jwt decode encode' },
  { id: 'stats', category: 'data', title: '字数统计', description: '统计字符、汉字、英文词、数字、行数与 UTF-8 字节数。', state: '数据工具', keywords: 'word count char utf8' },
  { id: 'radix', category: 'data', title: '进制转换', description: '在 2 到 36 进制之间转换任意精度整数。', state: '数据工具', keywords: 'hex bin oct dec radix' },
  { id: 'bytes', category: 'data', title: '字节单位转换', description: '在 B、KB、MB、GB、TB 间快速换算。', state: '数据工具', keywords: 'byte kb mb gb tb size' },
  { id: 'crypto', category: 'data', title: '加解密工作台', description: 'MD5、SHA-256、AES 与国密 SM2、SM3、SM4。', state: '数据工具', keywords: 'md5 sha256 aes sm2 sm3 sm4 hash encrypt' },
  { id: 'diff', category: 'data', title: '文本差异对比', description: '逐行比较两段文本，快速查看新增、删除和未变内容。', state: '数据工具', keywords: 'diff compare text patch' },
  { id: 'convert', category: 'data', title: '配置格式转换', description: '在 JSON、YAML、TOML 与 XML 之间本地转换。', state: '数据工具', keywords: 'json yaml toml xml convert' },
  { id: 'model-viewer', category: 'design', title: '3D 模型查看器', description: '打开模型、点云与高斯泼溅，支持拖拽和视角控制。', state: '设计工具', keywords: '3d glb gltf obj ply splat' },
  { id: 'color', category: 'design', title: '颜色转换器', description: '在 HEX、RGB 与 HSL 之间转换，并一键复制颜色值。', state: '设计工具', keywords: 'color hex rgb hsl palette' },
  { id: 'image-compress', category: 'design', title: '本地图片压缩', description: '批量压缩图片、统一转换格式并导出至新文件夹。', state: '设计工具', keywords: 'image compress webp png jpg' },
  { id: 'image-crop', category: 'design', title: '图片裁剪', description: '按像素精确裁剪本地图片，并下载裁剪结果。', state: '设计工具', keywords: 'image crop cut resize' },
  { id: 'background-remove', category: 'design', title: '背景透明化', description: '根据四角颜色移除纯色或近似纯色背景。', state: '设计工具', keywords: 'background remove transparent cutout' },
  { id: 'screen-color', category: 'design', title: '屏幕取色', description: '从屏幕任意位置吸取颜色并复制 HEX 值。', state: '设计工具', keywords: 'eyedropper picker color screen' },
  { id: 'screenshot', category: 'design', title: '快捷键截屏', description: '参考微信截图体验，支持全局热键框选、矩形/椭圆/箭头/画笔/马赛克/文字标注。', state: '设计工具', keywords: 'screenshot capture snip wechat f1 截图 截屏 标注 马赛克' },
  { id: 'qrcode', category: 'design', title: '二维码工具', description: '在本地生成二维码，并识别图片中的二维码内容。', state: '设计工具', keywords: 'qr qrcode barcode scan' },
  { id: 'ports', category: 'network', title: '端口与进程管理', description: '查看本机监听端口，并按需结束关联进程。', state: '网络工具', keywords: 'port pid process kill listen' },
  { id: 'ip-check', category: 'network', title: 'IP 与代理检测', description: '检测当前出口公网 IP，确认代理或 VPN 是否实际生效。', state: '网络工具', keywords: 'ip proxy vpn public' },
  { id: 'network-diagnosis', category: 'network', title: '网络诊断', description: 'DNS 解析、TCP 端口及 HTTP/HTTPS 连通性检查。', state: '网络工具', keywords: 'dns tcp http ping curl' },
  { id: 'volta', category: 'data', title: 'Volta Node 管理', description: '查看、安装默认 Node 版本，或为项目固定版本。', state: '数据工具', keywords: 'volta node version' },
  { id: 'nvm', category: 'data', title: 'NVM Node 管理', description: '查看可下载版本、安装、切换或移除 NVM Node。', state: '数据工具', keywords: 'nvm node version' },
  { id: 'assistant-prompt', category: 'data', title: 'AI 提示词与配置', description: '编辑 Codex、Cursor、Claude Code 的全局提示词和配置文件。', state: '数据工具', keywords: 'prompt codex cursor claude ai' },
  { id: 'menu-sql', category: 'agent', title: '菜单 SQL 生成器', description: '粘贴中文菜单树，AI 译出英文标识并生成 sys_menu 插入脚本。', state: '智能体', keywords: 'sql menu ruoyi sys_menu' },
  { id: 'agent-chat', category: 'agent', title: '智能体聊天', description: '选择模型进行多轮对话，实时查看回复。', state: '智能体', keywords: 'chat llm ai agent' },
  { id: 'shutdown-timer', category: 'system', title: '倒计时关机', description: '设定倒计时或指定时刻自动关机、重启或睡眠，支持托盘后台计时与临近提醒。', state: '系统工具', keywords: 'shutdown reboot sleep timer' },
  { id: 'stand-reminder', category: 'system', title: '站立提醒', description: '久坐定时提醒起身活动，支持空闲/锁屏自动暂停、免打扰时段与今日站立统计。', state: '系统工具', keywords: 'stand health break reminder' }
]

const TOOL_MAP = new Map<string, PortalToolItem>(PORTAL_TOOLS.map((tool) => [tool.id, tool]))

const FAVORITES_KEY = 'localforge:favorite-tools'
const RECENT_KEY = 'localforge:recent-tools'
const MAX_RECENT = 6

const readIdList = (key: string): ToolView[] => {
  try {
    const raw = JSON.parse(localStorage.getItem(key) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw.filter((id): id is ToolView => typeof id === 'string' && TOOL_MAP.has(id))
  } catch {
    return []
  }
}

const saveIdList = (key: string, items: ToolView[]) => {
  try {
    localStorage.setItem(key, JSON.stringify(items))
  } catch {
    // 忽略存储写入异常
  }
}

const favoriteIds = ref<ToolView[]>(readIdList(FAVORITES_KEY))
const recentIds = ref<ToolView[]>(readIdList(RECENT_KEY))

export const getToolById = (id: string): PortalToolItem | undefined => TOOL_MAP.get(id)

export const isValidCategory = (value: unknown): value is ToolCategory =>
  value === 'all' ||
  value === 'file' ||
  value === 'data' ||
  value === 'agent' ||
  value === 'design' ||
  value === 'network' ||
  value === 'system'

export const useToolPreferences = () => {
  const favoriteTools = computed(() =>
    favoriteIds.value.map((id) => TOOL_MAP.get(id)).filter((item): item is PortalToolItem => Boolean(item))
  )

  const recentTools = computed(() =>
    recentIds.value.map((id) => TOOL_MAP.get(id)).filter((item): item is PortalToolItem => Boolean(item))
  )

  const isFavorite = (id: ToolView) => favoriteIds.value.includes(id)

  const toggleFavorite = (id: ToolView) => {
    if (favoriteIds.value.includes(id)) {
      favoriteIds.value = favoriteIds.value.filter((item) => item !== id)
    } else {
      favoriteIds.value = [id, ...favoriteIds.value]
    }
    saveIdList(FAVORITES_KEY, favoriteIds.value)
  }

  const recordRecentTool = (id: string) => {
    if (!TOOL_MAP.has(id)) return
    const next = [id as ToolView, ...recentIds.value.filter((item) => item !== id)].slice(0, MAX_RECENT)
    recentIds.value = next
    saveIdList(RECENT_KEY, next)
  }

  return {
    favoriteIds,
    recentIds,
    favoriteTools,
    recentTools,
    isFavorite,
    toggleFavorite,
    recordRecentTool
  }
}
