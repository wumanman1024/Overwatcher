import { createApp } from 'vue'
import App from './App.vue'
import StatusBar from './StatusBar.vue'
import TrendPage from './TrendPage.vue'
import ScreenColorPicker from './ScreenColorPicker.vue'
import ScreenshotOverlay from './ScreenshotOverlay.vue'
import { router } from './router'
import 'element-plus/dist/index.css'
import 'element-plus/theme-chalk/dark/css-vars.css'
import 'virtual:svg-icons-register'
import './styles.css'
import './theme.css'
import { initTheme } from './use-theme'

initTheme()

const surface = new URLSearchParams(location.search).get('surface')
const vueApp = createApp(
  surface === 'status'
    ? StatusBar
    : surface === 'trend'
      ? TrendPage
      : surface === 'screen-color-picker'
        ? ScreenColorPicker
        : surface === 'screenshot-overlay'
          ? ScreenshotOverlay
          : App
)
if (surface === 'toolbox') {
  vueApp.use(router)
  // Windows Electron 无边框窗口及内嵌跨域 iframe 场景下，确保点击输入控件时始终夺回焦点。
  document.addEventListener(
    'pointerdown',
    (event) => {
      const target = event.target as HTMLElement | null
      const control = target?.closest('input, textarea, select') as HTMLElement | null
      if (!control || (control as HTMLInputElement).disabled) return
      if (document.activeElement !== control) {
        window.focus()
        setTimeout(() => {
          if (document.activeElement !== control) control.focus()
        }, 0)
      }
    },
    true
  )
}
vueApp.mount('#app')
