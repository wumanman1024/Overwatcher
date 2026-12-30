import { computed, ref } from 'vue'

export type ThemePreference = 'light' | 'dark' | 'system'
export type ResolvedTheme = 'light' | 'dark'

const THEME_STORAGE_KEY = 'localforge:theme'

const readStoredPreference = (): ThemePreference => {
  try {
    const raw = localStorage.getItem(THEME_STORAGE_KEY)
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw
  } catch {
    // 忽略存储读取异常
  }
  return 'light'
}

const getSystemTheme = (): ResolvedTheme => {
  if (typeof window === 'undefined' || !window.matchMedia) return 'light'
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

const preference = ref<ThemePreference>(readStoredPreference())
const systemTheme = ref<ResolvedTheme>(getSystemTheme())

const resolvedTheme = computed<ResolvedTheme>(() =>
  preference.value === 'system' ? systemTheme.value : preference.value
)

let initialized = false

const applyThemeToDocument = () => {
  if (typeof document === 'undefined') return
  const theme = resolvedTheme.value
  const root = document.documentElement
  root.dataset.theme = theme
  root.classList.toggle('dark', theme === 'dark')
  root.style.colorScheme = theme
}

export const initTheme = () => {
  preference.value = readStoredPreference()
  systemTheme.value = getSystemTheme()
  applyThemeToDocument()
  if (initialized || typeof window === 'undefined') return
  initialized = true

  const media = window.matchMedia?.('(prefers-color-scheme: dark)')
  media?.addEventListener?.('change', (event) => {
    systemTheme.value = event.matches ? 'dark' : 'light'
    applyThemeToDocument()
  })

  window.addEventListener('storage', (event) => {
    if (event.key !== THEME_STORAGE_KEY) return
    preference.value = readStoredPreference()
    applyThemeToDocument()
  })
}

export const setThemePreference = (next: ThemePreference) => {
  preference.value = next
  try {
    localStorage.setItem(THEME_STORAGE_KEY, next)
  } catch {
    // 忽略存储写入异常
  }
  applyThemeToDocument()
}

export const toggleTheme = () => {
  setThemePreference(resolvedTheme.value === 'dark' ? 'light' : 'dark')
}

export const useTheme = () => {
  if (!initialized) initTheme()
  return {
    themePreference: preference,
    resolvedTheme,
    isDark: computed(() => resolvedTheme.value === 'dark'),
    setThemePreference,
    toggleTheme
  }
}
