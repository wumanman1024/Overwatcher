import { branchOf, createNode, derivePermsPrefix, findNode, nextOrderNum, walkNodes } from './model'
import type { MenuNode } from './types'

/*
 * 批量补「查询/新增/修改/删除」这类按钮权限（F 节点）。
 *
 * 按钮一律补成真实节点进树，而不是在 generateSql 里凭空插行：sql.ts 因此保持
 * 「树上有什么就写什么」的纯函数语义，雪花 menu_id 不会因为改一次授权角色就整批重排，
 * validate.ts 的规则和 sys_role_menu 段落也能像对手写节点一样覆盖到它们。
 */

/** 一个可勾选的权限动作：label 拼按钮名称，action 拼权限码。 */
export interface ButtonAction { action: string; label: string }
export interface ButtonActionGroup { title: string; items: ButtonAction[] }

/**
 * 权限动作全集，按后台页面的实际语境分组罗列，默认只勾基础四项（见 DEFAULT_BUTTON_ACTIONS）。
 * resetPwd 这类驼峰动作段在 validate.ts 的「模块:资源:动作」约定里是合法的，与现网库里的写法一致。
 */
export const BUTTON_ACTION_GROUPS: ButtonActionGroup[] = [
  {
    title: '基础',
    items: [
      { action: 'query', label: '查询' },
      { action: 'add', label: '新增' },
      { action: 'edit', label: '修改' },
      { action: 'remove', label: '删除' },
      { action: 'list', label: '列表' }
    ]
  },
  {
    title: '流程',
    items: [
      { action: 'submit', label: '提交' },
      { action: 'audit', label: '审核' },
      { action: 'reject', label: '驳回' },
      { action: 'publish', label: '发布' },
      { action: 'revoke', label: '撤回' },
      { action: 'invalid', label: '作废' }
    ]
  },
  {
    title: '导入导出',
    items: [
      { action: 'export', label: '导出' },
      { action: 'import', label: '导入' },
      { action: 'download', label: '下载' },
      { action: 'print', label: '打印' }
    ]
  },
  {
    title: '账号运维',
    items: [
      { action: 'authorize', label: '授权' },
      { action: 'resetPwd', label: '重置密码' },
      { action: 'unlock', label: '解锁' },
      { action: 'offline', label: '强制下线' },
      { action: 'sync', label: '同步' },
      { action: 'clean', label: '清空' }
    ]
  },
  {
    title: '其他',
    items: [
      { action: 'copy', label: '复制' },
      { action: 'sort', label: '排序' },
      { action: 'top', label: '置顶' },
      { action: 'preview', label: '预览' },
      { action: 'test', label: '测试' },
      { action: 'gen', label: '生成代码' }
    ]
  }
]

/** 面板顺序展开后的动作全集，供「全选」使用，也让生成顺序与面板顺序一致。 */
export const ALL_BUTTON_ACTIONS: string[] = BUTTON_ACTION_GROUPS.flatMap((group) => group.items.map((item) => item.action))

/** 默认勾选：菜单自身已带 :list，所以只补剩下的四个动作。 */
export const DEFAULT_BUTTON_ACTIONS: string[] = ['query', 'add', 'edit', 'remove']

const LABEL_BY_ACTION = new Map<string, string>()
for (const group of BUTTON_ACTION_GROUPS) for (const item of group.items) LABEL_BY_ACTION.set(item.action, item.label)

/** 只保留清单里存在的动作并按面板顺序归一，防止草稿里存进脏值或顺序漂移。 */
export function normalizeActions(values: unknown): string[] {
  const picked = Array.isArray(values)
    ? values.filter((value): value is string => typeof value === 'string' && LABEL_BY_ACTION.has(value))
    : []
  return ALL_BUTTON_ACTIONS.filter((action) => picked.includes(action))
}

/** 补齐范围：仅当前选中的页面、选中分支，或整棵树。 */
export type ButtonScope = 'page' | 'branch' | 'all'

/** 一个可挂按钮的页面节点及其祖先链（祖先用于 perms 缺失时兜底推导前缀）。 */
export interface ButtonPage { node: MenuNode; parents: MenuNode[] }

/** 按钮只能挂在页面（C）下：目录打不开页面，按钮自身更不能带子节点。 */
export function collectPages(roots: MenuNode[], scope: ButtonScope, selectedLocalId: string): ButtonPage[] {
  const selected = selectedLocalId ? findNode(roots, selectedLocalId) : undefined
  const scopedRoots = scope === 'page' ? (selected ? [selected] : []) : scope === 'branch' ? branchOf(roots, selectedLocalId) : roots
  const pages: ButtonPage[] = []
  walkNodes(scopedRoots, (node, parents) => {
    if (node.menuType === 'C') pages.push({ node, parents })
  })
  return pages
}

/**
 * 菜单的 perms 去掉动作段就是按钮前缀。
 * 三段（模块:资源:动作）才带动作；两段（模块:资源）本身已是前缀，不能再削一刀。
 */
export function permsPrefixFor(page: ButtonPage): string {
  const segments = page.node.perms.split(':').filter(Boolean)
  if (segments.length >= 3) return segments.slice(0, 2).join(':')
  if (segments.length === 2) return segments.join(':')
  // 没填权限标识时退回按路由地址推导，与手动「+ 按钮」的派生口径保持一致。
  const source = [...page.parents.map((parent) => parent.path), page.node.path].filter(Boolean).join('/') || page.node.component
  return derivePermsPrefix(source)
}

export interface ButtonSpec { action: string; menuName: string; perms: string }

/** 「岗位管理」→「岗位」：按钮名跟现网写法一致，是 岗位查询 而不是 岗位管理查询。 */
const buttonSubject = (title: string) => title.replace(/管理$/, '') || title

/** 单个页面的补齐计划；blocked 非空表示这页补不了，内容直接用作提示文案。 */
export interface ButtonPlan { localId: string; pageTitle: string; add: ButtonSpec[]; exists: number; conflicts: number; blocked?: string }

/**
 * 算出每个页面还缺哪些按钮，判重看两件事：
 * perms 的动作段防止重复权限码，同级名称防止撞上 validate.ts 的「同级同名」硬错误。
 */
export function planButtons(pages: ButtonPage[], actions: string[]): ButtonPlan[] {
  const picked = ALL_BUTTON_ACTIONS.filter((action) => actions.includes(action))
  return pages.map((page) => {
    const title = page.node.menuName.trim() || '（未命名）'
    if (!picked.length) return { localId: page.node.localId, pageTitle: title, add: [], exists: 0, conflicts: 0 }
    const prefix = permsPrefixFor(page)
    if (!prefix) return { localId: page.node.localId, pageTitle: title, add: [], exists: 0, conflicts: 0, blocked: `「${title}」既没有权限标识，也推导不出前缀` }
    const usedNames = new Set(page.node.children.map((child) => child.menuName.trim()))
    const add: ButtonSpec[] = []
    let exists = 0
    let conflicts = 0
    for (const action of picked) {
      if (page.node.children.some((child) => child.perms.trim().endsWith(`:${action}`))) { exists += 1; continue }
      const menuName = `${buttonSubject(title)}${LABEL_BY_ACTION.get(action)}`
      // 名称被占用多半是同一个按钮换了权限码，跳过比造一个同名节点安全，交人工判断。
      if (usedNames.has(menuName)) { conflicts += 1; continue }
      usedNames.add(menuName)
      add.push({ action, menuName, perms: `${prefix}:${action}` })
    }
    return { localId: page.node.localId, pageTitle: title, add, exists, conflicts }
  })
}

export interface ButtonPreview { pages: number; buttons: number; exists: number; conflicts: number; blocked: number }

export function summarizePlans(plans: ButtonPlan[]): ButtonPreview {
  return {
    pages: plans.filter((plan) => plan.add.length).length,
    buttons: plans.reduce((total, plan) => total + plan.add.length, 0),
    exists: plans.reduce((total, plan) => total + plan.exists, 0),
    conflicts: plans.reduce((total, plan) => total + plan.conflicts, 0),
    blocked: plans.filter((plan) => plan.blocked).length
  }
}

function appendChildren(nodes: MenuNode[], localId: string, extra: MenuNode[]): MenuNode[] {
  return nodes.map((node) => node.localId === localId
    ? { ...node, children: [...node.children, ...extra] }
    : { ...node, children: appendChildren(node.children, localId, extra) })
}

/** 把计划写成真实 F 节点追加到对应页面末尾，order_num 接着现有子节点继续排。 */
export function applyButtons(roots: MenuNode[], plans: ButtonPlan[]): { tree: MenuNode[]; added: number } {
  let tree = roots
  let added = 0
  for (const plan of plans) {
    const page = findNode(tree, plan.localId)
    if (!page || !plan.add.length) continue
    let order = nextOrderNum(page.children)
    const extra = plan.add.map((spec) => createNode('F', { menuName: spec.menuName, perms: spec.perms, orderNum: order++ }))
    tree = appendChildren(tree, plan.localId, extra)
    added += extra.length
  }
  return { tree, added }
}
