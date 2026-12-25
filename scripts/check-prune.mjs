import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../lib/index.js'

// Isolated host services and an empty temporary home: never use real sessions.
const testHome = mkdtempSync(join(tmpdir(), 'dsh-session-prune-test-'))
try {
  const ids = ['blank', 'content', 'archived', 'live', 'current', 'changed-after-preview']
  const blank = new Set(ids.filter((id) => id !== 'content'))
  const registered = new Map()
  const detached = []
  const liveIds = new Set(['live'])
  const runningIds = new Set(['live'])
  const archivedByApi = []
  const shutdowns = []
  const agentObjects = new Map()
  class TestAgents {
    get(id) { return agentObjects.get(id) ?? (runningIds.has(id) ? { status: 'running' } : undefined) }
    async create({ sessionId }) { return this.resume({ resumeSessionId: sessionId }) }
    async resume({ resumeSessionId: id }) {
      const agent = { id, status: 'idle' }
      liveIds.add(id)
      agentObjects.set(id, agent)
      return { agent, dispose: async () => {
        shutdowns.push(id)
        if (id === 'close-fails') throw new Error('write drain failed')
        // Model a final flush: the deletion must happen AFTER this write.
        const dir = join(testHome, 'sessions', 'test-workspace', id)
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'session.v3.jsonl'), 'final buffered event\n')
        liveIds.delete(id)
        agentObjects.delete(id)
      } }
    }
  }
  const values = (id) => ({ sessionListMetadata: { blank: blank.has(id) }, title: id })
  /** 复刻官方 `SessionLogOffset` 的校验：非负安全整数，否则抛错。 */
  function assertNonNegativeOffset(value, who) {
    if (!Number.isSafeInteger(value) || value < 0 || Object.is(value, -0)) {
      throw new TypeError(`SessionLogOffset must be a non-negative safe integer, got ${String(value)} (${who})`)
    }
  }
  /** 子代理血缘：parentSession 指向父会话 id。 */
  const parents = new Map([['child-a1', 'parent-a'], ['grandchild-a1a', 'child-a1']])
  const services = {
    sessionQuery: { listSessions: async () => ids.map((id) => ({ header: {
      id, createdAt: 1,
      ...(id.startsWith('sub-') ? { origin: 'subagent' } : {}),
      ...(parents.has(id) ? { parentSession: parents.get(id) } : {}),
    }, live: liveIds.has(id) })) },
    sessions: { get: (id) => liveIds.has(id) ? { id, seq: 0 } : undefined },
    agents: new TestAgents(),
    sessionProjections: { cachedSnapshot: (session) => ({ values: values(session.id) }) },
    /**
     * **忠于 0.1.5-rc.2 真实契约的严格 mock**：
     *   cachedSnapshot(meta, inheritedEventCount, keys)
     *   cachedPredecessorTitle(meta, inheritedEventCount)
     * 两者内部都走 `identityOf(meta, inheritedEventCount)` → `SessionLogOffset(n)`，
     * 传非数字标量（数组 / undefined）就抛 —— 这正是网页端那面 ⚠ 墙的成因。
     * keys 省略时不选任何 unit ⇒ values 为空（对应"标题全丢"）。
     * 以前的 mock 无视所有参数、永远返回值，所以这两类真实故障在测试里完全不可见。
     */
    sessionProjectionCache: {
      cachedSnapshot: (header, inheritedEventCount, keys) => {
        assertNonNegativeOffset(inheritedEventCount, 'cachedSnapshot')
        if (!Array.isArray(keys) || keys.length === 0) return { values: {} }
        const all = values(header.id)
        const picked = {}
        for (const key of keys) if (key in all) picked[key] = all[key]
        return { values: picked }
      },
      cachedPredecessorTitle: (header, inheritedEventCount) => {
        assertNonNegativeOffset(inheritedEventCount, 'cachedPredecessorTitle')
        return { values: { title: values(header.id).title } }
      },
    },
    workspaceRegistry: {
      archivedSessionIds: ['archived'],
      archiveSession: async (id) => { archivedByApi.push(id); services.workspaceRegistry.archivedSessionIds.push(id) },
      list: () => [{ id: 'test-workspace', title: 'Test', sessionIds: ids, detachSession: async (id) => detached.push(id) }],
    },
  }
  const routes = []
  const ctx = {
    effect: (fn) => fn(),
    get: (key) => services[key],
    tools: { register: (tool) => registered.set(tool.name, tool) },
    webServer: { register: (spec) => { routes.push(spec) } },
  }
  services.webServer = ctx.webServer
  apply(ctx, { dshHome: testHome })
  /**
   * 写接口带信任栅栏：必须提供 `headers`，且 Host 为回环地址。
   * 这也让"非本机来源被拒"第一次有了测试覆盖（以前栅栏不存在、也没有任何断言）。
   */
  const callRaw = async (rawBody, path, expectedStatus, headers = { host: '127.0.0.1:3080' }) => {
    let status, payload
    const fullUrl = path === '/policy' || path.startsWith('/policy?')
      ? '/dsh-session-manager' + path
      : '/dsh-session-manager/api' + path
    const pathname = fullUrl.split('?')[0]
    const route = routes.find((spec) => spec.path === pathname || (spec.kind === 'prefix' && pathname.startsWith(spec.path + '/')))
    assert.ok(route, '找不到路由: ' + fullUrl)
    const req = {
      method: 'POST', url: fullUrl, headers,
      resume: () => {},
      on: (event, cb) => { if (event === 'data') cb(rawBody); if (event === 'end') cb() },
    }
    await route.handler(req, { writeHead: (code) => { status = code }, end: (value) => { payload = JSON.parse(value) } })
    assert.equal(status, expectedStatus)
    return payload
  }
  const call = (body, path = '/prune', expectedStatus = 200, headers = { host: '127.0.0.1:3080' }) =>
    callRaw(JSON.stringify(body), path, expectedStatus, headers)
  const preview = await call({ current: 'current' })
  // 口径：手动清理只碰「已归档」的空会话，未归档的 blank 再空也不清理
  assert.deepEqual(preview.targets.map((row) => row.id).sort(), ['archived'])
  assert.equal(detached.length, 0)

  // ── 信任栅栏：非本机来源 / 跨站标记 / 陌生 Origin 一律 403，且不得改动任何数据 ──
  const denied = async (label, headers) => {
    const beforeDetached = detached.length
    const res = await call({ current: 'current', confirm: true, ids }, '/prune', 403, headers)
    assert.equal(res.ok, false, label + ' 应被拒绝')
    assert.equal(detached.length, beforeDetached, label + ' 不得改动数据')
  }
  await denied('局域网 Host', { host: '192.168.1.9:3080' })
  await denied('回环但跨站标记', { host: '127.0.0.1:3080', 'sec-fetch-site': 'cross-site' })
  await denied('陌生 Origin', { host: '127.0.0.1:3080', origin: 'https://evil.example' })
  // 回环 + 同源 Origin 放行
  await call({ current: 'current', confirm: false, ids: [] }, '/prune', 200, { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:3080' })

  blank.delete('changed-after-preview')
  const result = await call({ current: 'current', confirm: true, ids })
  assert.deepEqual(result.targets.map((row) => row.id), ['archived'])
  assert.deepEqual(detached, ['archived'])
  // blank 从未归档，必须仍然存在
  assert.equal(detached.includes('blank'), false)
  assert.deepEqual((await call({ confirm: true, ids: [] })).targets, [])

  ids.push('sub-cold', 'sub-live', 'sub-running', 'sub-archived', 'sub-archived-2', 'sub-current', 'sub-became-live')
  liveIds.add('sub-live')
  runningIds.add('sub-live')
  runningIds.add('sub-running')
  services.workspaceRegistry.archivedSessionIds.push('sub-archived', 'sub-archived-2')
  const subPreview = await call({ current: 'sub-current' }, '/prune-subagents')
  // 只有「已归档、非运行、非当前」的子代理会被清理；未归档的 sub-cold 不再被动
  assert.deepEqual(subPreview.targets.map((row) => row.id).sort(), ['sub-archived', 'sub-archived-2'])
  // 预览之后 sub-archived-2 变成运行中：确认执行时必须跳过它
  runningIds.add('sub-archived-2')
  detached.length = 0
  const subResult = await call({ current: 'sub-current', confirm: true, ids }, '/prune-subagents')
  assert.deepEqual(subResult.deleted.map((row) => row.id), ['sub-archived'])
  assert.deepEqual(detached, ['sub-archived'])
  runningIds.delete('sub-archived-2')

  detached.length = 0
  await call({ ids: ['content'] }, '/delete', 400)
  assert.deepEqual(detached, [])

  // ── 连带删除子代理：默认**不**连带；显式 withSubagents:true 才递归删后代 ──
  ids.push('parent-a', 'child-a1', 'grandchild-a1a', 'unrelated-a')
  detached.length = 0
  // 默认：只删 parent-a，后代留着
  const withoutSub = await call({ ids: ['parent-a'], confirm: true }, '/delete')
  assert.deepEqual(withoutSub.results.filter((r) => r.ok).map((r) => r.id), ['parent-a'])
  assert.deepEqual(detached, ['parent-a'])
  // 显式连带：parent-a + child-a1 + grandchild-a1a 全删，且**不含无关会话**
  detached.length = 0
  const withSub = await call({ ids: ['parent-a'], confirm: true, withSubagents: true }, '/delete')
  const okIds = withSub.results.filter((r) => r.ok).map((r) => r.id).sort()
  assert.deepEqual(okIds, ['child-a1', 'grandchild-a1a', 'parent-a'])
  assert.deepEqual([...detached].sort(), ['child-a1', 'grandchild-a1a', 'parent-a'])
  assert.equal(detached.includes('unrelated-a'), false, '无关会话不得被连带删除')

  detached.length = 0
  const batch = await call({ ids: ['content', 'content', 'live', 'sub-running', 'current', 'unknown', '../escape'], current: 'current', confirm: true, force: true }, '/delete', 400)
  assert.deepEqual(batch.results.filter((r) => r.ok).map((r) => r.id), ['content'])
  assert.deepEqual(detached, ['content'])
  await call({ id: 'content' }, '/archive')
  assert.deepEqual(archivedByApi, ['content'])

  // ── 回退链：主入口**抛错**时也必须继续走 cachedPredecessorTitle（网页版真实故障） ──
  const realSnapshot = services.sessionProjectionCache.cachedSnapshot
  const realPredecessor = services.sessionProjectionCache.cachedPredecessorTitle
  let snapshotThrew = 0
  let predecessorCalls = 0
  services.sessionProjectionCache.cachedSnapshot = () => {
    snapshotThrew += 1
    throw new TypeError('SessionLogOffset must be a non-negative safe integer, got undefined')
  }
  services.sessionProjectionCache.cachedPredecessorTitle = (header) => {
    predecessorCalls += 1
    return { values: { title: values(header.id).title } }
  }
  const fallbackList = await call({}, '/prune', 200, { host: '127.0.0.1:3080' })
  assert.equal(fallbackList.ok, true)
  assert.equal(snapshotThrew > 0, true, '主入口应被尝试过')
  assert.equal(predecessorCalls > 0, true, '主入口抛错后必须继续尝试前驱标题入口（否则标题会全丢）')
  services.sessionProjectionCache.cachedSnapshot = realSnapshot
  services.sessionProjectionCache.cachedPredecessorTitle = realPredecessor
  await call({ id: 'current', current: 'current' }, '/archive')
  await call({ id: 'sub-running' }, '/archive', 400)
  await call({ id: 'unknown' }, '/archive', 404)
  assert.deepEqual(archivedByApi, ['content', 'current'])

  ids.push('opened-idle', 'opened-archived', 'close-fails', 'orphan-live')
  for (const id of ['opened-idle', 'opened-archived', 'close-fails']) await services.agents.resume({ resumeSessionId: id })
  liveIds.add('orphan-live')
  await call({ id: 'opened-archived' }, '/archive')
  detached.length = 0
  const idleResult = await call({ ids: ['opened-idle', 'opened-archived'], confirm: true }, '/delete')
  assert.equal(idleResult.results.every((r) => r.ok), true)
  assert.deepEqual(shutdowns, ['opened-idle', 'opened-archived'])
  for (const id of shutdowns) {
    assert.equal(liveIds.has(id), false)
    assert.equal(existsSync(join(testHome, 'sessions', 'test-workspace', id)), false, 'final flush must not resurrect deleted logs')
  }
  const protectedResult = await call({ ids: ['close-fails', 'orphan-live'], confirm: true, force: true }, '/delete', 400)
  assert.equal(protectedResult.results.every((r) => !r.ok), true)
  assert.deepEqual(detached, ['opened-idle', 'opened-archived'])

  // ══════════ 第二批数据保护修复验证 ══════════
  // 1. diskOnly（日志版本高于当前 DSH 可读上限）硬防线：直接 POST /delete 也不能删
  const futureDir = join(testHome, 'sessions', 'test-workspace', 'future-only')
  mkdirSync(futureDir, { recursive: true })
  writeFileSync(join(futureDir, 'session.v999.jsonl'), JSON.stringify({ type: 'session', version: 999, id: 'future-only', createdAt: 1 }) + '\n')
  const diskDel = await call({ ids: ['future-only'], confirm: true }, '/delete', 400)
  assert.equal(diskDel.results[0].ok, false, 'diskOnly 会话必须拒绝删除')
  assert.match(String(diskDel.results[0].error), /只读会话|拒绝删除/)
  assert.equal(existsSync(join(futureDir, 'session.v999.jsonl')), true, 'diskOnly 日志文件绝不能被物理删除')

  // 2. 信任栅栏收紧：Origin null、same-site、Origin 端口不一致一律 403
  await denied('Origin null', { host: '127.0.0.1:3080', origin: 'null' })
  await denied('same-site 跨源', { host: '127.0.0.1:3080', 'sec-fetch-site': 'same-site' })
  await denied('Origin 端口与 Host 不一致', { host: '127.0.0.1:3080', origin: 'http://127.0.0.1:9999' })
  // sec-fetch-site: none（如直接导航/curl）放行
  await call({ confirm: false, ids: [] }, '/prune', 200, { host: '127.0.0.1:3080', 'sec-fetch-site': 'none' })
  // DSHW_ADMIN_HOSTS 支持 host:port 精确匹配
  const prevEnvHosts = process.env.DSHW_ADMIN_HOSTS
  try {
    process.env.DSHW_ADMIN_HOSTS = 'panel.example.test:8080'
    await denied('DSHW_ADMIN_HOSTS 指定端口不匹配', { host: 'panel.example.test:9090' })
    await call({ confirm: false, ids: [] }, '/prune', 200, { host: 'panel.example.test:8080' })
  } finally {
    if (prevEnvHosts === undefined) delete process.env.DSHW_ADMIN_HOSTS
    else process.env.DSHW_ADMIN_HOSTS = prevEnvHosts
  }

  // 3. 优先调用官方 registry.unarchiveSession，而非裸 setState
  const officialUnarchived = []
  const realArchived = services.workspaceRegistry.archivedSessionIds
  services.workspaceRegistry.archivedSessionIds = [...new Set([...realArchived, 'archived-ghost-test'])]
  services.workspaceRegistry.unarchiveSession = async (id) => {
    officialUnarchived.push(id)
    services.workspaceRegistry.archivedSessionIds = services.workspaceRegistry.archivedSessionIds.filter((x) => x !== id)
  }
  try {
    const restoreRes = await call({ ids: ['archived-ghost-test'] }, '/restore-archive')
    assert.equal(restoreRes.ok, true)
    assert.deepEqual(restoreRes.restored, ['archived-ghost-test'])
    assert.deepEqual(officialUnarchived, ['archived-ghost-test'])
  } finally {
    delete services.workspaceRegistry.unarchiveSession
    services.workspaceRegistry.archivedSessionIds = realArchived
  }

  // 4. 自动删除按「归档时长」而非 lastPromptAt：刚归档的老会话绝不立刻删
  const nowMs = Date.now()
  const oldDay = 20 * 86_400_000
  const oldCorpIds = ['old-just-archived', 'old-long-archived']
  for (const id of oldCorpIds) {
    const d = join(testHome, 'sessions', 'test-workspace', id)
    mkdirSync(d, { recursive: true })
    writeFileSync(join(d, 'session.v3.jsonl'), JSON.stringify({ type: 'session', version: 3, id, createdAt: nowMs - oldDay }) + '\n' + JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'hi' }] }, time: nowMs - oldDay }) + '\n')
  }
  const prevList = services.sessionQuery.listSessions
  services.sessionQuery.listSessions = async () => [
    ...await prevList(),
    { header: { id: 'old-just-archived', createdAt: nowMs - oldDay }, live: false },
    { header: { id: 'old-long-archived', createdAt: nowMs - oldDay }, live: false },
  ]
  services.workspaceRegistry.archivedSessionIds = [...realArchived, 'old-just-archived', 'old-long-archived']
  mkdirSync(join(testHome, 'dsh-session-console'), { recursive: true })
  writeFileSync(join(testHome, 'dsh-session-console', 'policy.json'), JSON.stringify({
    autoArchiveEnabled: false, autoArchiveDays: 7, autoDeleteEnabled: true, autoDeleteDays: 7, autoDeleteSubagents: false, checkIntervalMin: 60,
  }))
  // 预置：old-long-archived 在 10 天前就已归档，old-just-archived 还没记录（本次首次同步，应为刚归档）
  writeFileSync(join(testHome, 'dsh-session-console', 'archive-times.json'), JSON.stringify({ 'old-long-archived': nowMs - 10 * 86_400_000 }))
  try {
    const autoPreview = await call({ run: true, confirm: false }, '/policy')
    assert.equal(autoPreview.ok, true)
    const delIds = autoPreview.result.deleteCandidates.map((c) => c.id)
    assert.equal(delIds.includes('old-long-archived'), true, '归档满 10 天的老会话应在删除候选里')
    assert.equal(delIds.includes('old-just-archived'), false, '刚归档（尽管 20 天没提问）的会话绝不能立刻被删')
    // 取消归档后 archive-times 里的对应条目在下次 run 时被清理
    services.workspaceRegistry.archivedSessionIds = services.workspaceRegistry.archivedSessionIds.filter((x) => x !== 'old-long-archived')
    await call({ run: true, confirm: false }, '/policy')
    const savedTimes = JSON.parse(readFileSync(join(testHome, 'dsh-session-console', 'archive-times.json'), 'utf8'))
    assert.equal(savedTimes['old-long-archived'], undefined, '取消归档后归档时间记录应清除')
    assert.equal(typeof savedTimes['old-just-archived'], 'number', '刚归档会话应写入归档时间')
  } finally {
    services.sessionQuery.listSessions = prevList
    services.workspaceRegistry.archivedSessionIds = realArchived
    writeFileSync(join(testHome, 'dsh-session-console', 'policy.json'), JSON.stringify({
      autoArchiveEnabled: false, autoArchiveDays: 7, autoDeleteEnabled: false, autoDeleteDays: 7, autoDeleteSubagents: false, checkIntervalMin: 60,
    }))
  }

  // ══════════ 第三批后端边角断言 ══════════
  // 1. clampInt 对 null / 空串 / boolean 回落默认值，而不是夹成下限 1
  const savedNullClamp = await call({ autoArchiveDays: null, checkIntervalMin: '' }, '/policy')
  assert.equal(savedNullClamp.ok, true)
  assert.equal(savedNullClamp.policy.autoArchiveDays, 7, 'autoArchiveDays: null 应回落默认值 7 而非夹到 1')
  assert.equal(savedNullClamp.policy.checkIntervalMin, 60, 'checkIntervalMin: "" 应回落默认值 60')

  // 2. 非空坏 JSON 返回 400（不再静默当成 {} 继续执行写操作）
  const badJson = await callRaw('{not valid json', '/policy', 400)
  assert.equal(badJson.ok, false)
  const badArchiveJson = await callRaw('{broken', '/archive', 400)
  assert.equal(badArchiveJson.ok, false, '/archive 坏 JSON 应返回 400')

  // 3. 请求体超 256KB 返回 413
  const oversized = await callRaw('{"pad":"' + 'x'.repeat(300 * 1024) + '"}', '/prune', 413)
  assert.equal(oversized.ok, false)

  // 4. savePolicy 写盘失败必须向上报错（HTTP 500），且原策略文件不被破坏
  const policyDir = join(testHome, 'dsh-session-console')
  const policyFile = join(policyDir, 'policy.json')
  rmSync(policyFile)
  mkdirSync(policyFile, { recursive: true }) // 同名目录占位 → rename(tmp, policyFile) 失败
  const writeFail = await call({ autoArchiveDays: 9 }, '/policy', 500)
  assert.equal(writeFail.ok, false)
  assert.match(String(writeFail.error), /策略写入失败/)
  rmSync(policyFile, { recursive: true, force: true })
  writeFileSync(policyFile, JSON.stringify({
    autoArchiveEnabled: false, autoArchiveDays: 7, autoDeleteEnabled: false, autoDeleteDays: 7, autoDeleteSubagents: false, checkIntervalMin: 60,
  }))

  console.log('prune + inactive subagents + batch deletion + archive protections PASS')
} finally {
  rmSync(testHome, { recursive: true, force: true })
}
