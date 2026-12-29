import { ElMessageBox } from 'element-plus'

/**
 * 使用 Element Plus DOM 确认框替代原生 window.confirm。
 * 在 Windows + Electron 无边框窗口下，原生 window.confirm 会导致页面输入框永久失焦无法输入。
 */
export async function confirmAction(message: string, title = '请确认'): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, title, {
      confirmButtonText: '确定',
      cancelButtonText: '取消',
      type: 'warning',
      closeOnClickModal: false
    })
    return true
  } catch {
    return false
  }
}
