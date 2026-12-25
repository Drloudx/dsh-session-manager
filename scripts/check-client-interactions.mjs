#!/usr/bin/env node
/**
 * 第一批修复的前端交互回归测试（无浏览器、无 react 依赖，直接跑编译后的 lib/client.js）：
 *   1. 快捷「归档（N）」在「显示归档」原本关闭时会自动开开关并保留选择（不被 effect 清空）；
 *   2. 勾选「连带子代理」后，快捷选择只连带所选会话的后代，绝不圈进无关子代理；
 *   3. 搜索输入变化不清空已选；
 *   4. 设置数字输入框逐键输入不触发请求、不 disabled 失焦；blur 提交且附带 current；空值不写盘。
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

// ───────── 最小 React hooks 运行时 ─────────
const hookStores = new Map()
let pendingEffects = []
let dirty = false
const rerender = () => { dirty = true }
const depsEqual = (a, b) => Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => Object.is(v, b[i]))

function withHooks(fn, run) {
  let store = hookStores.get(fn)
  if (store === undefined) { store = { slots: [], cursor: 0 }; hookStores.set(fn, store) }
  store.cursor = 0
  const slots = store.slots
  const hook = {
    useState(init) {
      const i = store.cursor++
      if (!(i in slots)) slots[i] = typeof init === 'function' ? init() : init
      return [slots[i], (value) => {
        const next = typeof value === 'function' ? value(slots[i]) : value
        if (!Object.is(next, slots[i])) { slots[i] = next; rerender() }
      }]
    },
    useRef(init) {
      const i = store.cursor++
      if (!(i in slots)) slots[i] = { current: init }
      return slots[i]
    },
    useCallback(fn2, deps) {
      const i = store.cursor++
      const prev = slots[i]
      if (prev === undefined || !depsEqual(prev.deps, deps)) slots[i] = { deps, fn: fn2 }
      return slots[i].fn
    },
    useMemo(fn2, deps) {
      const i = store.cursor++
      const prev = slots[i]
      if (prev === undefined || !depsEqual(prev.deps, deps)) slots[i] = { deps, value: fn2() }
      return slots[i].value
    },
    useEffect(fn2, deps) {
      const i = store.cursor++
      const prev = slots[i]
      if (prev === undefined || !depsEqual(prev.deps, deps)) { slots[i] = { deps }; pendingEffects.push(fn2) }
    },
  }
  return run(hook)
}

const Fragment = Symbol('Fragment')
let activeHook = null
const React = {
  Fragment,
  createElement(type, props, ...children) {
    const list = children.length === 0 ? [] : children.length === 1 ? [children[0]] : children
    return { type, props: { ...(props ?? {}), children: list } }
  },
}
for (const name of ['useState', 'useEffect', 'useCallback', 'useMemo', 'useRef']) {
  React[name] = (...args) => activeHook[name](...args)
}

const docListeners = { keydown: new Set() }
globalThis.document = {
  querySelector: () => null,
  createElement: () => ({ dataset: {}, set textContent(v) { this._t = v }, get textContent() { return this._t } }),
  head: { appendChild: () => {} },
  addEventListener: (type, fn) => { if (docListeners[type]) docListeners[type].add(fn) },
  removeEventListener: (type, fn) => { if (docListeners[type]) docListeners[type].delete(fn) },
}
const nativeDialogCalls = { confirm: 0, alert: 0 }
globalThis.window = {
  confirm: () => { nativeDialogCalls.confirm++; return false },
  alert: () => { nativeDialogCalls.alert++ },
}
globalThis.KeyboardEvent = class KeyboardEvent {}

// ───────── 模拟语料 ─────────
const mkRow = (id, extra = {}) => ({
  id, title: id, groupKey: 'ws1', groupLabel: 'W1', groupPath: 'E:/W1', cwd: 'E:/W1',
  archived: false, blank: false, subagent: false, parentSessionId: null,
  live: false, canClose: false, running: false, current: false, seeded: false,
  diskOnly: false, createdAt: 1, updatedAt: 1, lastPromptAt: null, turns: 1, steps: 1,
  sizeBytes: 100, fileMtime: 1, dir: null, ...extra,
})
const sessions = [
  mkRow('current-1', { current: true }),
  mkRow('p-arch', { archived: true }),
  mkRow('c-arch-1', { archived: true, subagent: true, parentSessionId: 'p-arch' }),
  mkRow('gc-arch-1', { archived: true, subagent: true, parentSessionId: 'c-arch-1' }),
  mkRow('p-active', {}), // 未归档主会话：不在「归档」快捷选择里
  mkRow('c-of-active', { subagent: true, parentSessionId: 'p-active' }), // 它的子代理绝不应被连带
  mkRow('p-arch-2', { archived: true }),
]
const policyState = {
  autoArchiveEnabled: true, autoArchiveDays: 7,
  autoDeleteEnabled: false, autoDeleteDays: 14, autoDeleteSubagents: false,
  checkIntervalMin: 60,
}
const policyPosts = []
const archivePosts = []
const restorePosts = []
const deletePosts = []
const openedTargets = []

globalThis.fetch = async (url, opts = {}) => {
  const method = opts.method ?? 'GET'
  const okJson = (obj) => ({ ok: true, status: 200, json: async () => obj })
  if (method === 'GET' && String(url).startsWith('/dsh-session-manager/api/sessions')) {
    return okJson({ ok: true, current: 'current-1', sessions, workspaces: [{ id: 'ws1', title: 'W1' }], archivedIds: ['p-arch', 'c-arch-1', 'gc-arch-1', 'p-arch-2'], orphanArchivedIds: [], stats: { total: sessions.length, visible: 2 }, warnings: [] })
  }
  if (method === 'GET' && String(url).endsWith('/policy')) return okJson({ ok: true, policy: policyState })
  if (method === 'POST' && String(url).endsWith('/policy')) {
    const body = JSON.parse(opts.body)
    policyPosts.push(body)
    Object.assign(policyState, body)
    return okJson({ ok: true, policy: { ...policyState }, result: { archiveCandidates: [], deleteCandidates: [] } })
  }
  if (method === 'POST' && String(url).endsWith('/api/archive')) {
    archivePosts.push(JSON.parse(opts.body))
    return okJson({ ok: true })
  }
  if (method === 'POST' && String(url).endsWith('/api/restore-archive')) {
    const body = JSON.parse(opts.body)
    restorePosts.push(body)
    return okJson({ ok: true, restored: body.ids ?? (body.id ? [body.id] : []) })
  }
  if (method === 'POST' && String(url).endsWith('/api/delete')) {
    const body = JSON.parse(opts.body)
    deletePosts.push(body)
    return okJson({ ok: true, results: body.ids.map((id) => ({ ok: true, id, title: id, steps: [] })) })
  }
  throw new Error('测试禁止调用其他接口: ' + method + ' ' + url)
}

let bundle = null
globalThis.window.__ModuleLoader__ = { load: (entry) => { bundle = entry } }
vm.runInThisContext(readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8'), { filename: 'client.js' })
const plugin = bundle.factory((spec) => {
  if (spec === 'react') return React
  if (spec === '@deepseek-ai/dsh-client-ui-primitives') return { IconListPenOutlineRegular: () => null, IconListPenOutlineMedium: () => null }
  throw new Error('unexpected require: ' + spec)
})
let PanelComponent = null
plugin.apply({
  get: (name) => {
    if (name === 'sessions') return { list: { getSnapshot: () => ({ current: 'current-1' }) } }
    if (name === 'uiWorkspace') return { openSession: (target) => { openedTargets.push(target) } }
    return undefined
  },
  slots: { inject: (_n, fn) => fn(), register: (spec, comp) => { if (spec.name === 'main') PanelComponent = comp; return () => {} } },
})
assert.ok(PanelComponent, '应注册 main 面板')

let tree = []
function renderTree(element, out) {
  if (element === null || element === undefined || element === false || element === true) return
  if (typeof element === 'string' || typeof element === 'number') { out.push(String(element)); return }
  if (Array.isArray(element)) { for (const child of element) renderTree(child, out); return }
  const { type, props } = element
  if (type === Fragment) { renderTree(props.children, out); return }
  if (typeof type === 'function') {
    const previous = activeHook
    const rendered = withHooks(type, (hook) => { activeHook = hook; try { return type(props) } finally { activeHook = previous } })
    activeHook = previous
    renderTree(rendered, out)
    return
  }
  if (typeof type === 'string') { out.push({ tag: type, props: props ?? {} }); renderTree(props?.children ?? [], out) }
}
function flush() {
  for (let round = 0; round < 20; round++) {
    pendingEffects = []
    const out = []
    renderTree(React.createElement(PanelComponent, {}), out)
    tree = out
    const effects = pendingEffects
    pendingEffects = []
    for (const effect of effects) effect()
    if (!dirty && effects.length === 0) break
    dirty = false
  }
}
const text = () => tree.filter((n) => typeof n === 'string').join(' | ')
const settle = async (predicate, timeoutMs = 3000) => {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    flush()
    if (predicate()) return
    if (Date.now() > deadline) throw new Error('settle 超时；当前文本: ' + text().slice(0, 400))
    await new Promise((r) => setTimeout(r, 20))
  }
}
const textOf = (node) => {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return textOf(node.props?.children)
}
const btnByText = (exact) => {
  const hit = tree.find((n) => n.tag === 'button' && textOf({ props: { children: n.props.children } }).trim() === exact)
  assert.ok(hit, `找不到按钮「${exact}」；现有按钮: ${tree.filter((n) => n.tag === 'button').map((b) => textOf({ props: { children: b.props.children } }).trim()).join(', ')}`)
  return hit
}
const deleteCount = () => {
  const m = text().match(/删除所选（(\d+)）/)
  return m ? Number(m[1]) : null
}

flush()
await settle(() => text().includes('共 7 个会话'))

// 1. 打开批量操作
btnByText('批量操作 ▾').props.onClick()
flush()
assert.equal(deleteCount(), 0)

// 2. 勾「连带子代理」，点快捷「归档」
// 精确定位「连带子代理」label 内部的 input
const withSubLabel = tree.find((n) => n.tag === 'label' && (n.props.children ?? []).some((c) => c === '连带子代理'))
assert.ok(withSubLabel, '找到连带子代理开关')
const withSubInput = withSubLabel.props.children.find((c) => c && typeof c === 'object' && c.type === 'input')
withSubInput.props.onChange({ target: { checked: true } })
flush()

const quickArchive = tree.find((n) => n.tag === 'button' && textOf({ props: { children: n.props.children } }).startsWith('归档（'))
assert.ok(quickArchive, '找到快捷归档按钮')
assert.equal(quickArchive.props.disabled, false)
quickArchive.props.onClick()
await settle(() => deleteCount() !== null)
// p-arch + c-arch-1 + gc-arch-1 + p-arch-2 = 4；绝不能包含 c-of-active
assert.equal(deleteCount(), 4, '快捷选择应保留选择，且只连带所选会话的后代子代理')

// 3. 搜索输入变化不清空已选
const searchInput = tree.find((n) => n.tag === 'input' && (n.props.type === 'text' || n.props.type === undefined || n.props.type === 'search'))
assert.ok(searchInput, '找到搜索输入框')
searchInput.props.onChange({ target: { value: 'p-arch-2' } })
flush()
assert.equal(deleteCount(), 4, '搜索输入不应清空已选')
searchInput.props.onChange({ target: { value: '' } })
flush()

// 4. 设置面板数字输入：输入期间不请求、不 disabled，blur 才提交并带 current
btnByText('设置').props.onClick()
await settle(() => tree.some((n) => n.tag === 'input' && n.props.type === 'number'))
const numInputs = () => tree.filter((n) => n.tag === 'input' && n.props.type === 'number')
const archiveDays = numInputs()[0]
assert.equal(archiveDays.props.value, '7')
archiveDays.props.onChange({ target: { value: '1' } })
flush()
numInputs()[0].props.onChange({ target: { value: '12' } })
flush()
const afterType = numInputs()[0]
assert.equal(policyPosts.filter((p) => p.autoArchiveDays !== undefined).length, 0, '输入过程中不应立即 POST')
assert.equal(afterType.props.value, '12', '本地草稿值应保持')
assert.notEqual(afterType.props.disabled, true, '输入框不得因 policyBusy 被禁用失焦')

// 触发 blur 提交 12（从最新渲染树取节点，避免闭包快照过旧），再测改成 15
await numInputs()[0].props.onBlur()
await settle(() => policyPosts.filter((p) => p.autoArchiveDays !== undefined).length >= 1)
numInputs()[0].props.onChange({ target: { value: '15' } })
flush()
const beforeBlur = policyPosts.filter((p) => p.autoArchiveDays !== undefined).length
await numInputs()[0].props.onBlur()
await settle(() => policyPosts.filter((p) => p.autoArchiveDays !== undefined).length > beforeBlur)
const lastDaysPost = [...policyPosts].reverse().find((p) => p.autoArchiveDays !== undefined)
assert.equal(lastDaysPost.autoArchiveDays, 15)
assert.equal(lastDaysPost.current, 'current-1', 'policyPost 必须附带 current')

// 空值 blur：不发送任何新请求，且值回弹为当前 policy
const beforeEmpty = policyPosts.length
numInputs()[0].props.onChange({ target: { value: '' } })
flush()
await numInputs()[0].props.onBlur()
flush()
assert.equal(policyPosts.length, beforeEmpty, '清空输入框后 blur 不应写盘')
assert.equal(numInputs()[0].props.value, '15', '空值应还原当前策略值')

// 5. 预览一次也透传 current（run:true 分支）
const previewBtn = btnByText('预览一次')
await previewBtn.props.onClick()
const runPost = policyPosts.find((p) => p.run === true)
assert.ok(runPost && runPost.current === 'current-1', '预览一次 run:true 也应透传 current')
await settle(() => text().includes('预览（未执行任何操作）'))
assert.equal(nativeDialogCalls.alert, 0, '预览结果不得再用 window.alert')

// ───────── 第三批：多选解耦 / Escape / 打开会话 / 批量归档与撤销 / 内联确认 ─────────
const batchBtn = () => {
  const hit = tree.find((n) => n.tag === 'button' && textOf({ props: { children: n.props.children } }).startsWith('批量操作'))
  assert.ok(hit, '找不到批量操作按钮')
  return hit
}
const rowCheckboxes = () => tree.filter((n) => n.tag === 'input' && n.props.type === 'checkbox' && typeof n.props['aria-label'] === 'string' && n.props['aria-label'].startsWith('选择 '))
const enabledCbs = () => rowCheckboxes().filter((n) => !n.props.disabled)
const confirmBar = () => tree.find((n) => typeof n === 'object' && n.props?.role === 'alertdialog')

// 6. 多选与批量下拉解耦 + aria-expanded + Escape 关闭不清选择
//    前面步骤已快捷选中了 4 个归档会话，切到批量面板后选择应仍在
batchBtn().props.onClick()
await settle(() => deleteCount() === 4)
assert.equal(batchBtn().props['aria-expanded'], true, '展开批量面板时 aria-expanded 应为 true')
assert.equal(rowCheckboxes().length > 0, true, '多选模式下行内复选框可见')

// 收起批量下拉：multiSelect 与已选 4 条都保留
batchBtn().props.onClick()
flush()
assert.equal(batchBtn().props['aria-expanded'], false, '收起批量面板时 aria-expanded 应为 false')
assert.equal(rowCheckboxes().length > 0, true, '收起下拉后不应退出多选')
batchBtn().props.onClick()
await settle(() => deleteCount() === 4)

// Escape 关闭下拉，同样不清空已选
assert.equal(docListeners.keydown.size > 0, true, '下拉打开时应注册 Escape 监听')
for (const fn of [...docListeners.keydown]) fn({ key: 'Escape' })
await settle(() => batchBtn().props['aria-expanded'] === false)
batchBtn().props.onClick()
await settle(() => deleteCount() === 4)

// 7. 行内「打开」按钮调用官方 uiWorkspace.openSession
const openBtns = tree.filter((n) => n.tag === 'button' && typeof n.props['aria-label'] === 'string' && n.props['aria-label'].startsWith('打开会话 '))
assert.ok(openBtns.length >= 5, '非只读行应有行内打开按钮')
const openLabel = openBtns[0].props['aria-label'].slice('打开会话 '.length)
openBtns[0].props.onClick()
assert.deepEqual(openedTargets, [openLabel], '打开会话应调用官方 openSession 并传入会话 id')

// 8. 批量取消归档：当前已选 4 个均已归档
const beforeRestore = restorePosts.length
btnByText('取消归档（4）').props.onClick()
await settle(() => restorePosts.length > beforeRestore)
assert.deepEqual(restorePosts.at(-1).ids, ['p-arch', 'c-arch-1', 'gc-arch-1', 'p-arch-2'])
await settle(() => text().includes('已取消归档，恢复 4 个会话'))

// 9. 批量归档（未归档项）+ toast「撤销」一键恢复
btnByText('清空选择').props.onClick()
await settle(() => deleteCount() === 0)
const cbById = (id) => { const hit = rowCheckboxes().find((n) => n.props["aria-label"] === "选择 " + id); assert.ok(hit, "找不到行复选框 " + id); return hit }
cbById("p-active").props.onChange()
flush()
cbById("c-of-active").props.onChange()


const beforeArchive = archivePosts.length
btnByText("归档所选（1）").props.onClick()
await settle(() => archivePosts.length - beforeArchive === 1 && text().includes("已归档 1 个会话"))
const archivedIdsBatch = archivePosts.slice(beforeArchive).map((p) => p.id)
assert.deepEqual(archivedIdsBatch, ["p-active"])

const beforeUndoRestore = restorePosts.length
btnByText("撤销").props.onClick()
await settle(() => restorePosts.length > beforeUndoRestore)
assert.deepEqual(restorePosts.at(-1).ids, archivedIdsBatch, '归档 toast 的撤销应恢复刚归档成功的 id')
await settle(() => text().includes('已撤销归档'))

// 10. 删除改为内联确认：未确认不发请求；取消不发请求；确认后才发，且全程零 window.confirm
//    前面 runArchiveIds / runRestoreIds 成功后会从 selected 移除已处理项，这里重新勾选 1 行
btnByText("清空选择").props.onClick()
await settle(() => deleteCount() === 0)
cbById("p-active").props.onChange()
await settle(() => deleteCount() === 1)
const beforeDelete = deletePosts.length
btnByText('删除所选（1）').props.onClick()
await settle(() => confirmBar() !== undefined)
assert.equal(deletePosts.length, beforeDelete, '未在内联确认条点确认前不得发删除请求')

const cancelConfirmBtn = btnByText('取消')
cancelConfirmBtn.props.onClick()
await settle(() => confirmBar() === undefined)
assert.equal(deletePosts.length, beforeDelete, '取消确认后仍不得发删除请求')

btnByText('删除所选（1）').props.onClick()
await settle(() => confirmBar() !== undefined)
btnByText('确认删除（1）').props.onClick()
await settle(() => deletePosts.length === beforeDelete + 1)
assert.equal(deletePosts.at(-1).confirm, true)
assert.equal(deletePosts.at(-1).ids.length, 1)
await settle(() => text().includes('已删除 1 个会话'))

// 11. 显式「退出多选」才清空 multiSelect 与已选
btnByText('退出多选').props.onClick()
flush()
assert.equal(rowCheckboxes().length, 0, '退出多选后行内复选框消失')
assert.equal(nativeDialogCalls.confirm, 0, '全程不得再调用阻塞式 window.confirm')

console.log('client interactions (selection / expandScope / search / numeric draft / current) PASS')
