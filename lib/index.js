/**
 * @dsh-external/session-console — 会话管理器（hybrid 形态，零外部依赖）。
 *
 * 能力：列出全部会话（工作区分组 + 标题 + 活动时间）、查看归档、清理空会话、
 *      删除指定会话（host 工具 + webServer API 供 client 面板消费）。
 *
 * 数据源（全部走 DSH 公开服务，不再直接解析 storage 文件）：
 *   - ctx.sessionQuery.listSessions()      全量语料（live 优先，含冷会话）
 *   - ctx.workspaceRegistry.list()         工作区实体 + 账号内会话 id（已按 cwd 表头校验过滤）
 *   - ctx.sessionProjectionCache           冷会话投影缓存（标题 / 元数据）
 *   - ctx.sessionProjections               活会话投影（标题 / 元数据）
 *   - ctx.sessions / ctx.agents            活会话与运行状态
 *
 * 为什么不用 workspace.json / session_projcache.json：
 *   1. session_projcache 已从「单文件 tables.sessions」改为 per-record 布局
 *      （storages/session_projcache/sessions/<id>.json），旧单文件只剩历史残留；
 *   2. 投影缓存读法以官方实现为准（`dsh-session-projection-cache/lib/index.js`）：
 *      `cachedSnapshot(meta, keys?)`（keys = 要的投影键，可省略）与
 *      `cachedPredecessorTitle(meta)`（只有 meta）。**不要给它们传第二个位置参数**——
 *      早期版本签名里的 inheritedEventCount 会被当成 keys，导致
 *      `TypeError: number 0 is not iterable`、冷会话标题全部读不出来；
 *      旧名 `coldSnapshot` 在当前 DSH 上已不存在；
 *   3. 裸读 workspace.json 会绕过官方的可见性规则（空会话 / 归档 / 子代理），
 *      于是面板里会多出侧边栏根本没有的会话行。
 *
 * 可见性规则与官方侧边栏 (dsh-client-ui-workspace) 完全一致：
 *   visible = origin !== 'subagent' && !archived && (!blank || id === current)
 */
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { homedir } from 'node:os';
import { zstdDecompressSync } from 'node:zlib';
import { createRequire } from 'node:module';
export const name = '@dsh-external/session-console';
export const inject = ['tools', 'webServer', 'agents'];
/**
 * 自动策略配置（吸收自 dsh-session-archive 的 readArchiveConfig / resolveAutoConfig）。
 *
 * 全部上限校验照抄上游——不做上限的话用户填 999999 天会把策略算成"永不过期"，
 * 或者填负数把整个目录扫一遍。
 */
const AUTO_DAYS_MAX = 3650;
const AUTO_INTERVAL_MIN_MAX = 1440;
const AUTO_INTERVAL_MIN_MIN = 1;
const DEFAULT_AUTO_POLICY = {
    autoArchiveEnabled: false,
    autoArchiveDays: 7,
    autoDeleteEnabled: false,
    autoDeleteDays: 7,
    autoDeleteSubagents: false,
    checkIntervalMin: 60,
};
/** 把任意输入夹到 [lo, hi] 的整数；非法值回落到 fallback。 */
function clampInt(value, lo, hi, fallback) {
    if (value === null || value === undefined || typeof value === 'boolean')
        return fallback;
    if (typeof value === 'string' && value.trim() === '')
        return fallback;
    const n = Math.trunc(Number(value));
    if (!Number.isFinite(n))
        return fallback;
    return Math.min(hi, Math.max(lo, n));
}
/** HTTP 请求体错误：携带对应的状态码（400 坏 JSON / 413 超限），交给路由层统一回复。 */
class HttpBodyError extends Error {
    status;
    constructor(status, message) {
        super(message);
        this.name = 'HttpBodyError';
        this.status = status;
    }
}
const MAX_BODY_BYTES = 256 * 1024;
/**
 * 读取并解析 JSON body：
 * - 空 body 视为 `{}`（支持不带 body 的预览类调用）；
 * - 超过 256KB 立即中止读取并抛 413（避免无上限累积占满内存）；
 * - 非空但 JSON 损坏（或不是对象）抛 400，绝不静默当成 `{}` 继续执行写操作。
 */
function readJsonBody(req) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let failed = false;
        req.on('data', (chunk) => {
            if (failed)
                return;
            const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
            size += buf.length;
            if (size > MAX_BODY_BYTES) {
                failed = true;
                try {
                    req.resume?.();
                }
                catch { /* mock req 可能没有 resume */ }
                reject(new HttpBodyError(413, `请求体超过 ${MAX_BODY_BYTES / 1024}KB 上限`));
                return;
            }
            chunks.push(buf);
        });
        req.on('end', () => {
            if (failed)
                return;
            const raw = Buffer.concat(chunks).toString('utf8');
            if (raw.trim() === '') {
                resolve({});
                return;
            }
            let parsed;
            try {
                parsed = JSON.parse(raw);
            }
            catch {
                failed = true;
                reject(new HttpBodyError(400, '请求体不是合法的 JSON'));
                return;
            }
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
                failed = true;
                reject(new HttpBodyError(400, '请求体必须是 JSON 对象'));
                return;
            }
            resolve(parsed);
        });
        req.on('error', (err) => {
            if (failed)
                return;
            failed = true;
            reject(new HttpBodyError(400, `读取请求体失败: ${String(err)}`));
        });
    });
}
/** 读配置：每个字段都归一化，非法值不抛错而是回落默认。 */
function resolveAutoPolicy(raw) {
    const r = (raw && typeof raw === 'object' ? raw : {});
    const bool = (v, fb) => (typeof v === 'boolean' ? v : fb);
    return {
        autoArchiveEnabled: bool(r.autoArchiveEnabled, DEFAULT_AUTO_POLICY.autoArchiveEnabled),
        autoArchiveDays: clampInt(r.autoArchiveDays, 1, AUTO_DAYS_MAX, DEFAULT_AUTO_POLICY.autoArchiveDays),
        autoDeleteEnabled: bool(r.autoDeleteEnabled, DEFAULT_AUTO_POLICY.autoDeleteEnabled),
        autoDeleteDays: clampInt(r.autoDeleteDays, 1, AUTO_DAYS_MAX, DEFAULT_AUTO_POLICY.autoDeleteDays),
        autoDeleteSubagents: bool(r.autoDeleteSubagents, DEFAULT_AUTO_POLICY.autoDeleteSubagents),
        checkIntervalMin: clampInt(r.checkIntervalMin, AUTO_INTERVAL_MIN_MIN, AUTO_INTERVAL_MIN_MAX, DEFAULT_AUTO_POLICY.checkIntervalMin),
    };
}
/**
 * 自动归档候选（纯函数，不改任何状态）。
 *
 * 只挑「长时间没动过」的已结束会话；以下一律跳过：
 *   - 运行中 / 当前会话 / 子代理
 *   - 已归档（无需重复）
 *   - 空会话（那是 prune 的活）
 *   - diskOnly（当前 DSH 读不出 header，归档会产生看不见的标记）
 */
function autoArchiveCandidates(rows, days, now) {
    const cutoff = now - days * 86_400_000;
    return rows.filter((r) => !r.archived &&
        !r.running &&
        !r.current &&
        !r.subagent &&
        !r.blank &&
        !r.diskOnly &&
        r.lastPromptAt !== null &&
        r.lastPromptAt < cutoff);
}
/**
 * 自动删除候选（纯函数）。
 *
 * 比自动归档更严格——只删「已归档满 N 天」的（按进入归档集的时间计算，而非最后提问时间：
 * 否则会话归档 10 年、昨天刚被手动归档的 30 天老会话，归档下一秒就会被自动删除清掉）。
 */
function autoDeleteCandidates(rows, days, now, includeSubagents = false, archivedAtOf) {
    const cutoff = now - days * 86_400_000;
    return rows.filter((r) => r.archived &&
        !r.running &&
        !r.current &&
        // 子代理：默认排除；开关打开后一并清理（仍然是「已归档」的才动）
        (includeSubagents || !r.subagent) &&
        !r.diskOnly &&
        (() => {
            const at = archivedAtOf?.(r.id);
            return typeof at === 'number' && Number.isFinite(at) && at < cutoff;
        })());
}
/** Minimal spec → JSON Schema（defineTool 子集）。 */
function toJsonSchema(spec) {
    const properties = {};
    const required = [];
    for (const [key, meta] of Object.entries(spec || {})) {
        const prop = { type: meta.type };
        if (meta.type === 'array')
            prop.items = { type: 'string' };
        if (Array.isArray(meta.enum))
            prop.enum = meta.enum;
        if (meta.description)
            prop.description = meta.description;
        properties[key] = prop;
        if (meta.required)
            required.push(key);
    }
    return { type: 'object', properties, required, additionalProperties: false };
}
/** 取服务：优先 cordis 的 ctx.get（不需要 inject 声明），失败再退回属性访问。 */
function svc(ctx, key) {
    try {
        if (typeof ctx.get === 'function') {
            const value = ctx.get(key);
            if (value !== undefined && value !== null)
                return value;
        }
    }
    catch { /* 未装配 */ }
    try {
        return ctx[key];
    }
    catch {
        return undefined;
    }
}
/**
 * 判断 target 是否在 root 之内（吸收自 dsh-session-archive 的路径守卫）。
 *
 * 为什么需要：删除会话目录时若只看 `scanSessionDirs().get(id)`，一条指向
 * sessions 之外的符号链接会被当成会话目录整棵删掉。删前必须 realpath 两侧
 * 再比对一次。
 */
function isInside(root, target) {
    const rel = relative(root, target);
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel);
}
/**
 * 物理删除一个会话目录。吸收自 dsh-session-archive 的 removeSessionDir：
 *   1. 两侧 realpath（消解符号链接），任何一方解析失败就抛错不删；
 *   2. 目标必须落在 sessionsRoot 内，否则拒绝；
 *   3. force:false —— force:true 会把 ENOENT/EACCES 一并吞掉，
 *      失败静默返回成功，用户以为删了其实没删。
 */
function removeSessionDir(dirPath, sessionsRoot) {
    const rootReal = realpathSync(sessionsRoot);
    const real = realpathSync(dirPath);
    if (!isInside(rootReal, real)) {
        throw new Error(`refusing to remove '${dirPath}': outside the sessions root`);
    }
    rmSync(real, { recursive: true, force: false });
}
/**
 * 原子写 JSON（吸收自 dsh-session-archive）：先写同目录临时文件再 rename。
 * 直接 writeFileSync 遇到断电/崩溃会留下半截 JSON，下次读就炸。
 */
function writeJsonAtomic(target, data) {
    const tmp = `${target}.tmp.${process.pid}.${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n', 'utf8');
    renameSync(tmp, target);
}
function sessionDirName(cwd) {
    // DSH 会话目录名：非字母数字全部折叠为 '-'，并在两端补 '-'（E:\Desktop\html → --E-Desktop-html--）。
    return '--' + cwd.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-+|-+$/g, '') + '--';
}
export function apply(ctx, config = {}) {
    const dshHome = (config.dshHome || process.env.DSH_HOME || join(homedir(), '.dsh')).replace(/[\\/]+$/, '');
    const sessionsRoot = join(dshHome, 'sessions');
    const projCacheShards = join(dshHome, 'storages', 'session_projcache', 'sessions');
    /**
     * 列表面板需要的投影键（跟 `values.xxx` 的读取一一对应）。
     * 冷会话必须**显式**传这个数组给 `cachedSnapshot`，省略就拿不到标题/元数据。
     */
    const LISTING_KEYS = ['title', 'sessionListMetadata', 'sessionStats'];
    // Compatibility adapter: preserve the caller's `this` and returned AgentHandle.
    // Harness lookup exposes only Agent; retain handles from public create/resume
    // so an explicit deletion can await the complete ordered lifecycle shutdown.
    const handles = new Map();
    const deleting = new Set();
    const agentRegistry = svc(ctx, 'agents');
    if (agentRegistry)
        ctx.effect(() => {
            const restores = [];
            for (const method of ['create', 'resume']) {
                let owner = Object.getPrototypeOf(agentRegistry);
                while (owner && !Object.prototype.hasOwnProperty.call(owner, method))
                    owner = Object.getPrototypeOf(owner);
                if (!owner)
                    continue;
                const descriptor = Object.getOwnPropertyDescriptor(owner, method);
                const original = descriptor.value;
                if (typeof original !== 'function')
                    continue;
                const wrapped = async function (...args) {
                    const id = args[0]?.resumeSessionId ?? args[0]?.sessionId;
                    if (id && deleting.has(id))
                        throw new Error('会话正在删除，请稍后刷新列表');
                    const handle = await original.apply(this, args);
                    if (handle?.agent && typeof handle.dispose === 'function' && agentRegistry.get(handle.agent.id) === handle.agent) {
                        handles.set(handle.agent.id, handle);
                    }
                    return handle;
                };
                Object.defineProperty(owner, method, { ...descriptor, value: wrapped });
                restores.push(() => { if (owner[method] === wrapped)
                    Object.defineProperty(owner, method, descriptor); });
            }
            const off = typeof ctx.on === 'function' ? ctx.on('agent/disposed', ({ agent }) => {
                if (handles.get(agent.id)?.agent === agent)
                    handles.delete(agent.id);
            }) : undefined;
            return () => { restores.reverse().forEach((restore) => restore()); off?.(); handles.clear(); };
        }, 'session-console: agent lifecycle handles');
    const log = (level, message, ...args) => {
        const logger = svc(ctx, 'logger');
        try {
            if (logger && typeof logger[level] === 'function')
                logger[level](message, ...args);
        }
        catch { /* 日志不可用 */ }
    };
    // ───────── 磁盘索引（会话目录 / 日志文件），5s 缓存避免逐行 stat ─────────
    let dirIndexAt = 0;
    let dirIndex = new Map();
    function scanSessionDirs() {
        const now = Date.now();
        if (now - dirIndexAt < 5000 && dirIndex.size > 0)
            return dirIndex;
        const found = new Map();
        try {
            for (const entry of readdirSync(sessionsRoot, { withFileTypes: true })) {
                if (!entry.isDirectory())
                    continue;
                const groupDir = join(sessionsRoot, entry.name);
                // 新布局：sessions/<workspace-dir>/<sessionId>/ ；兼容扁平布局：sessions/<sessionId>/
                if (entry.name.startsWith('session-'))
                    found.set(entry.name, groupDir);
                let children = [];
                try {
                    children = readdirSync(groupDir, { withFileTypes: true });
                }
                catch {
                    continue;
                }
                for (const child of children) {
                    if (child.isDirectory())
                        found.set(child.name, join(groupDir, child.name));
                }
            }
            dirIndex = found;
            dirIndexAt = now;
        }
        catch { /* sessions 根目录不存在 */ }
        return dirIndex;
    }
    /** 会话日志文件：v1/v2 = session.jsonl.zstd，v3 = session.v3.jsonl.zstd（旧代码只认前者）。 */
    function logFileOf(dir) {
        let names = [];
        try {
            names = readdirSync(dir);
        }
        catch {
            return null;
        }
        const logs = names.filter((n) => /^session(\.[^.]+)*\.jsonl(\.zstd)?$/.test(n));
        if (logs.length === 0)
            return null;
        logs.sort((a, b) => {
            const av = a.includes('.v') ? Number(a.match(/\.v(\d+)\./)?.[1] ?? 0) : 0;
            const bv = b.includes('.v') ? Number(b.match(/\.v(\d+)\./)?.[1] ?? 0) : 0;
            return bv - av;
        });
        return join(dir, logs[0]);
    }
    /** 直接查目标会话目录里最高日志文件版本（不依赖 diskIndex 120s 缓存），若高于可读上限返回版本号。 */
    function futureVersionOnDisk(id) {
        // 先绕过 5s 目录索引缓存确认目录，防刚创建的会话目录漏检
        dirIndexAt = 0;
        const dir = scanSessionDirs().get(id);
        if (!dir)
            return null;
        let names = [];
        try {
            names = readdirSync(dir);
        }
        catch {
            return null;
        }
        let maxVersion = 0;
        for (const name of names) {
            if (!/^session(\.v\d+)?\.jsonl(\.zstd)?$/.test(name))
                continue;
            const m = /\.v(\d+)\./.exec(name);
            const v = m ? Number(m[1]) : 1;
            if (Number.isFinite(v) && v > maxVersion)
                maxVersion = v;
        }
        return maxVersion > SESSION_FORMAT_READABLE ? maxVersion : null;
    }
    function diskInfo(id) {
        const dir = scanSessionDirs().get(id) ?? null;
        if (dir === null)
            return { dir: null, sizeBytes: null, fileMtime: null };
        const file = logFileOf(dir);
        if (file === null)
            return { dir, sizeBytes: null, fileMtime: null };
        try {
            const st = statSync(file);
            return { dir, sizeBytes: st.size, fileMtime: st.mtimeMs };
        }
        catch {
            return { dir, sizeBytes: null, fileMtime: null };
        }
    }
    // ───────── 磁盘兜底索引：官方语料读不到的会话（更新版本的日志） ─────────
    /**
     * 为什么需要这一层（真实故障复盘）：
     *
     * 会话日志是**带格式版本**的：`session.v<N>.jsonl.zstd`。官方列举只在
     * `sessionPersistence.listArtifacts()` 里接受 ≤ 自己 `SESSION_FORMAT_VERSION`
     * 的 generation —— 版本更高的文件会被 `readGenerationHeader()` 判为
     * "future format" 返回 undefined 然后**整条会话被跳过**。更坑的是
     * `resolveGenerationInDirectory()` 只取版本号最大的那个文件，所以一个目录里
     * 即使并排放着可读的 v3 和更高版本的 v4，也会因为选中 v4 而把整条会话
     * 从语料里抹掉（v3 就在旁边也不看）。
     *
     * 结果：网页端 DSH 0.1.5-rc.2（只认 v3）打开时，桌面端 0.2.0-rc.2 写过的
     * 16 条 v4 会话在侧边栏和本面板里**全部消失**——不是被归档、也不是被删除，
     * 而是"读不出来"。归档标记（workspaceRegistry.archivedSessionIds）却仍留着，
     * 于是出现"归档 10 条但我找不到"的错位。
     *
     * 这一层直接按目录约定读回 header（`sessions/<projectKey(cwd)>/<encodeSegment(id)>/`），
     * 把这类会话作为**只读**条目放回面板：看得见、看得清原因，但不可删/不可归档
     * （当前进程连它的正文都解析不了，更不该去动它）。
     */
    /**
     * 本进程能读到的最高会话日志格式版本。
     *
     * 【修复 2026-11-09】原来写死 `= 3`。但 DSH 0.2.2-rc.1 的
     * `dsh-session/lib/types.js` 里 `SESSION_FORMAT_VERSION = 4` —— 即引擎本来就支持 v4。
     * 写死 3 的后果：v4 会话被误判成「未来格式、本进程读不了」，打成只读条目，
     * 连带禁止归档/删除，还提示用户「升级 DSH」——而用户已经是最新版。
     *
     * 现在运行时从已安装的 `@deepseek-ai/dsh-session` 动态探测；探测失败才回退 3。
     */
    const SESSION_FORMAT_READABLE = (() => {
        // 1) 优先问引擎自己（宿主进程里 dsh-session 已被加载，走 require 缓存命中，零成本）
        try {
            const m = createRequire(import.meta.url)('@deepseek-ai/dsh-session');
            const v = Number(m?.SESSION_FORMAT_VERSION);
            if (Number.isInteger(v) && v > 0)
                return v;
        }
        catch { /* 继续尝试 */ }
        // 2) 直接在 node_modules 里找 dsh-session 的 package.json，定位 lib 并读常量
        try {
            const req = createRequire(import.meta.url);
            const pkgPath = req.resolve('@deepseek-ai/dsh-session/package.json');
            const base = dirname(pkgPath);
            for (const rel of ['lib/types.js', 'lib/index.js']) {
                const fp = join(base, rel);
                if (!existsSync(fp))
                    continue;
                const m = /SESSION_FORMAT_VERSION\s*=\s*(\d+)/.exec(readFileSync(fp, 'utf8'));
                if (m)
                    return Number(m[1]);
            }
        }
        catch { /* 继续尝试 */ }
        // 3) 兜底：已知 0.2.x 系列是 v4；再低才退回 3
        return 4;
    })();
    /**
     * 磁盘索引缓存 TTL。
     *
     * 【性能修复 2026-11-09】原来 5000ms —— 而全量扫描实测要 5.2 秒（198 个会话 /
     * 269MB 日志），扫描时间 > TTL，导致**每个请求都必然 miss 并重扫**，
     * 面板每次打开都卡 5~6 秒。改为 120 秒：一次冷扫之后，两分钟内全部走缓存。
     * 会话目录/日志格式不会在几秒内反复变化，120 秒的新鲜度完全够用。
     */
    const DISK_SCAN_TTL_MS = 120000;
    let diskIndexAt = 0;
    let diskIndexCache = null;
    /** 解析 `session.v<N>.jsonl[.zstd]`；非规范名返回 undefined。 */
    function parseGenerationName(name) {
        const match = /^session\.v([1-9][0-9]*)\.jsonl(\.zstd)?$/.exec(name);
        if (match === null)
            return undefined;
        return { version: Number(match[1]), compressed: match[2] !== undefined };
    }
    /**
     * 只读 header：v3 是明文帧、更高版本首个 zstd 帧解出来就是完整 header。
     *
     * 【性能修复 2026-11-09】调用方 `diskIndex()` 现在有 120s 缓存 + 启动后台预热，
     * 所以这里保持「全量读 + 全量解压」的正确实现即可（实测 198 个文件共 269MB ≈ 3.5s，
     * 但每个 TTL 窗口只会发生一次，且预热后用户请求基本碰不到）。
     *
     * 曾尝试渐进式分块读（256KB→1MB→4MB→8MB），实测截断帧解压失败率高
     * （256KB 仅 52% 成功、4MB 才 90%），反而因反复重读更慢（冷扫 9s），已放弃。
     */
    function readLogHeader(file, compressed) {
        let buf;
        try {
            buf = readFileSync(file);
        }
        catch {
            return null;
        }
        let text;
        if (compressed) {
            try {
                text = zstdDecompressSync(buf).toString('utf8');
            }
            catch {
                try {
                    text = zstdDecompressSync(buf.subarray(0, Math.min(buf.length, 1 << 18))).toString('utf8');
                }
                catch {
                    return null;
                }
            }
        }
        else {
            text = buf.toString('utf8');
        }
        const line = text.split('\n', 1)[0];
        if (!line)
            return null;
        try {
            const parsed = JSON.parse(line);
            return parsed !== null && typeof parsed === 'object' ? parsed : null;
        }
        catch {
            return null;
        }
    }
    /** 磁盘兜底索引：只扫一层 project / session 目录，120s 固定 TTL 缓存（命中不续期，防滑动永生），异常降级为空。 */
    function diskIndex() {
        const now = Date.now();
        if (diskIndexCache !== null && now - diskIndexAt < DISK_SCAN_TTL_MS) {
            // 命中分支绝不能改 diskIndexAt：否则叠加每 100s 一次的 warm，缓存永远不会过期重扫。
            return diskIndexCache;
        }
        const found = new Map();
        try {
            for (const project of readdirSync(sessionsRoot, { withFileTypes: true })) {
                if (!project.isDirectory())
                    continue;
                const projectPath = join(sessionsRoot, project.name);
                let sessionDirs = [];
                try {
                    sessionDirs = readdirSync(projectPath, { withFileTypes: true });
                }
                catch {
                    continue;
                }
                for (const entry of sessionDirs) {
                    if (!entry.isDirectory())
                        continue;
                    const dir = join(projectPath, entry.name);
                    let names = [];
                    try {
                        names = readdirSync(dir);
                    }
                    catch {
                        continue;
                    }
                    const generations = names
                        .map((name) => ({ name, parsed: parseGenerationName(name) }))
                        .filter((item) => item.parsed !== undefined)
                        .sort((a, b) => b.parsed.version - a.parsed.version);
                    const latest = generations[0];
                    if (latest === undefined)
                        continue;
                    const header = readLogHeader(join(dir, latest.name), latest.parsed.compressed);
                    const id = typeof header?.id === 'string' ? header.id : entry.name;
                    if (!id)
                        continue;
                    let mtimeMs = null;
                    let sizeBytes = null;
                    try {
                        const st = statSync(join(dir, latest.name));
                        mtimeMs = st.mtimeMs;
                        sizeBytes = st.size;
                    }
                    catch { /* 文件刚被移走：留空 */ }
                    const future = generations.filter((g) => g.parsed.version > SESSION_FORMAT_READABLE);
                    found.set(id, {
                        id,
                        header,
                        dir,
                        fileName: latest.name,
                        version: latest.parsed.version,
                        futureVersion: future.length > 0 ? future[0].parsed.version : null,
                        mtimeMs,
                        sizeBytes,
                    });
                }
            }
        }
        catch { /* sessions 根目录不可读：退回官方语料 */ }
        diskIndexCache = found;
        diskIndexAt = now;
        return found;
    }
    /** 本进程读不到的会话（磁盘有、官方语料没有），按新→旧排序。 */
    function unreachableEntries(officialIds) {
        const out = [];
        for (const entry of diskIndex().values()) {
            if (officialIds.has(entry.id))
                continue;
            if (!entry.header || typeof entry.header.id !== 'string')
                continue;
            out.push(entry);
        }
        return out;
    }
    async function collect(options = {}) {
        const warnings = [];
        // 当前会话：host 进程通常没有 DSH_SESSION_ID（那是 agent 子进程的 env），
        // 所以优先用 client 传上来的「当前选中会话」，env 只作兜底。
        const envCurrent = process.env.DSH_SESSION_ID || null;
        const current = options.current || envCurrent;
        const registry = svc(ctx, 'workspaceRegistry');
        const query = svc(ctx, 'sessionQuery');
        const cache = svc(ctx, 'sessionProjectionCache');
        const projections = svc(ctx, 'sessionProjections');
        const store = svc(ctx, 'sessions');
        const agents = svc(ctx, 'agents');
        // 工作区实体（sessionIds 已被官方按 cwd 表头校验过滤）
        const workspaces = [];
        const owner = new Map();
        try {
            for (const ws of registry?.list?.() ?? []) {
                const ids = Array.isArray(ws.sessionIds) ? [...ws.sessionIds] : [];
                workspaces.push({ id: String(ws.id), title: String(ws.title ?? ws.id), path: String(ws.path ?? ''), count: ids.length });
                for (const sid of ids) {
                    if (!owner.has(sid))
                        owner.set(sid, { key: String(ws.id), label: String(ws.title ?? ws.id), path: String(ws.path ?? '') });
                }
            }
        }
        catch (e) {
            warnings.push('workspaceRegistry 读取失败: ' + String(e));
        }
        let archivedIds = [];
        try {
            archivedIds = [...(registry?.archivedSessionIds ?? [])].map(String);
        }
        catch (e) {
            warnings.push('归档集读取失败: ' + String(e));
        }
        const archived = new Set(archivedIds);
        /**
         * 工作区路径 → 分组（Windows 路径大小写不敏感）。
         *
         * 官方 `Workspace.sessionIds` 是**校验过 cwd 的**投影，所以磁盘兜底条目和
         * 源目录被移动过的会话都不在里面。只按 sessionIds 分组会让它们全掉进"未分组"，
         * 把真正"没有归属"的会话淹掉。这里补一层 cwd → 工作区路径的等价匹配，
         * 让"日志写在某工作区目录里的会话"仍然显示在对应工作区分组下。
         */
        const byCwd = new Map();
        const normCwd = (value) => value.trim().replace(/[\\/]+$/, '').replace(/\//g, '\\').toLowerCase();
        for (const ws of workspaces) {
            const key = normCwd(String(ws.path ?? ''));
            if (key === '')
                continue;
            if (!byCwd.has(key))
                byCwd.set(key, { key: String(ws.id), label: String(ws.title ?? ws.id), path: String(ws.path ?? '') });
        }
        // 语料：live 优先的完整逻辑会话集；服务缺失时退回持久层列举
        let records = [];
        try {
            if (query && typeof query.listSessions === 'function') {
                records = await query.listSessions();
            }
            else {
                const persistence = svc(ctx, 'sessionPersistence');
                const snapshots = (await persistence?.list?.()) ?? [];
                records = snapshots.map((s) => ({ header: s.header, live: false, persisted: true }));
                warnings.push('sessionQuery 未装配，已退回 sessionPersistence.list()');
            }
        }
        catch (e) {
            warnings.push('会话列举失败: ' + String(e));
        }
        const rows = [];
        for (const record of records) {
            const header = record?.header;
            const id = header?.id ? String(header.id) : '';
            if (!id)
                continue;
            const cwd = typeof header.cwd === 'string' ? header.cwd : '';
            const live = store && typeof store.get === 'function' ? store.get(id) : undefined;
            // 投影值：活会话走 sessionProjections，冷会话走 projection cache（官方同款回退链）。
            // 每个来源独立 try：曾经整段共用一个 try，cachedSnapshot 一抛错就直接跳 catch，
            // 后面的 cachedPredecessorTitle 永远没机会执行 —— 回退链形同不存在。
            let values = {};
            if (live !== undefined && projections) {
                try {
                    if (typeof projections.getProjections === 'function') {
                        // 0.3.0-rc.2 起：getProjections(session, keys)（原 cachedSnapshot 已删）
                        values = projections.getProjections(live, LISTING_KEYS)?.values ?? {};
                    }
                    else if (typeof projections.cachedSnapshot === 'function') {
                        // 0.1.5-rc.2 ~ 0.2.x
                        values = projections.cachedSnapshot(live, LISTING_KEYS)?.values ?? {};
                    }
                }
                catch (e) {
                    warnings.push(`活会话投影读取失败 ${id}: ${String(e)}`);
                }
            }
            if (Object.keys(values).length === 0 && live === undefined && header.isSeeded !== true && (projections || cache)) {
                lastProjectionError = null;
                const block = readColdBlock(projections, cache, header);
                values = block?.values ?? {};
                // 同一个失败原因在所有冷会话上会重复出现，只上报一次。
                if (lastProjectionError !== null && !warnings.some((w) => w.includes(lastProjectionError))) {
                    warnings.push(`冷会话投影读取失败（所有签名均不可用）: ${lastProjectionError}`);
                }
            }
            const meta = values.sessionListMetadata ?? null;
            const stats = values.sessionStats ?? null;
            const title = typeof values.title === 'string' && values.title.trim() ? values.title : null;
            const createdAt = Number(header.createdAt ?? 0) || 0;
            const lastPromptAt = typeof meta?.lastPromptAt === 'number' ? meta.lastPromptAt : null;
            const updatedAt = Math.max(createdAt, lastPromptAt ?? 0);
            const disk = diskInfo(id);
            const group = owner.get(id);
            const diskCwd = cwd || group?.path || '';
            rows.push({
                id,
                title,
                groupKey: group?.key ?? '',
                groupLabel: group?.label ?? (diskCwd ? basename(diskCwd) || diskCwd : '未分组'),
                groupPath: group?.path ?? diskCwd,
                cwd,
                archived: archived.has(id),
                blank: meta?.blank ?? (live !== undefined ? live.seq === 0 : false),
                subagent: header.origin === 'subagent' || header.parentSession !== undefined,
                parentSessionId: header.parentSession ? String(header.parentSession) : null,
                live: live !== undefined || record.live === true,
                canClose: handles.has(id),
                running: agents && typeof agents.get === 'function' ? agents.get(id)?.status === 'running' : false,
                current: current !== null && id === current,
                seeded: header.isSeeded === true,
                diskOnly: false,
                diskNote: null,
                createdAt,
                updatedAt,
                lastPromptAt,
                turns: Number(stats?.turns ?? 0) || 0,
                steps: Number(stats?.steps ?? 0) || 0,
                sizeBytes: disk.sizeBytes,
                fileMtime: disk.fileMtime,
                dir: disk.dir,
            });
        }
        // ── 磁盘兜底：把官方读不到的会话（更高版本日志）作为只读条目补回来 ──
        // 不补的话，面板行数会**少于**真实会话数，而且归档集里的这类 id 会变成
        // "看不见的归档"——正是用户反馈的那个现象。
        const officialIds = new Set(rows.map((r) => r.id));
        let unreachable = 0;
        for (const entry of unreachableEntries(officialIds)) {
            const header = entry.header ?? {};
            const cwd = typeof header.cwd === 'string' ? header.cwd : '';
            // 分组：先按官方 sessionIds 归属；没有归属的留到下面统一次级匹配
            const group = owner.get(entry.id);
            const diskCwd = cwd || group?.path || '';
            const createdAt = Number(header.createdAt ?? 0) || 0;
            const updatedAt = Math.max(createdAt, entry.mtimeMs ?? 0);
            // 【修复 2026-11-09】区分两种「官方列表里没有」：
            //   (a) futureVersion 非空 → 日志版本真的比本进程可读上限高 → 只读，不可操作
            //   (b) futureVersion 为空 → 只是官方 listSessions 没返回它（典型：已归档会话），
            //       但 header 我们明明解析成功了 → **完全可读可管理**，绝不能标成只读。
            // 之前把 (b) 也当只读，导致 21 条已归档会话被锁死、还显示「v4 只认到 v4」这种自相矛盾的话。
            const trulyUnreadable = entry.futureVersion !== null;
            if (trulyUnreadable)
                unreachable += 1;
            rows.push({
                id: entry.id,
                title: null,
                groupKey: group?.key ?? '',
                groupLabel: group?.label ?? (diskCwd ? basename(diskCwd) || diskCwd : '未分组'),
                groupPath: group?.path ?? diskCwd,
                cwd,
                archived: archived.has(entry.id),
                blank: false,
                subagent: header.origin === 'subagent' || header.parentSession !== undefined,
                parentSessionId: header.parentSession ? String(header.parentSession) : null,
                live: false,
                canClose: false,
                running: false,
                current: current !== null && entry.id === current,
                seeded: header.isSeeded === true,
                diskOnly: trulyUnreadable,
                diskNote: trulyUnreadable
                    ? `日志为 v${entry.futureVersion} 格式，当前 DSH 只支持到 v${SESSION_FORMAT_READABLE}，无法读写正文`
                    : null,
                createdAt,
                updatedAt,
                lastPromptAt: null,
                turns: 0,
                steps: 0,
                sizeBytes: entry.sizeBytes,
                fileMtime: entry.mtimeMs,
                dir: entry.dir,
            });
        }
        if (unreachable > 0) {
            warnings.push(`另有 ${unreachable} 条会话的日志格式高于当前 DSH 可读上限，正文读不出，已标注为只读`);
        }
        /**
         * 统一的次级分组：对**所有**没有工作区归属的行做 cwd → 工作区路径等价匹配。
         *
         * 为什么必须对所有行都做，而不是只给磁盘兜底条目做：一旦网页端升到 0.2.0-rc.2，
         * 那些原本被格式版本挡住的会话就进入官方语料了，但它们的 id **仍然不在**
         * 任何 `workspaceRegistry.sessionIds` 里（sessionIds 是启动时按 header 索引
         * 校验出来的投影，新能读出来的会话要下一轮才进得去）。如果只按 sessionIds
         * 分组，这 20 条会全砸进"未分组"，把真正没有归属的会话淹掉——而且面板
         * （按 cwd 兜底）与 host 统计（按 sessionIds）会显示两个不同的未分组数，
         * 这正是"数字对不上"这类困惑的来源。口径统一在 host 这一层。
         */
        for (const row of rows) {
            if (row.groupKey !== '')
                continue;
            const match = byCwd.get(normCwd(row.cwd));
            if (match === undefined)
                continue;
            row.groupKey = match.key;
            row.groupLabel = match.label;
            row.groupPath = match.path;
        }
        // 与官方侧边栏一致：新→旧排序（补回来的条目一起参与排序，不能简单追加到末尾）
        rows.sort((a, b) => (b.updatedAt - a.updatedAt) || a.id.localeCompare(b.id));
        const orphanArchivedIds = archivedIds.filter((id) => !officialIds.has(id) && !diskIndex().has(id));
        return { rows, workspaces, archivedIds, orphanArchivedIds, current, warnings: condenseWarnings(warnings) };
    }
    /** 单条告警的展示上限（避免一个反复失败的原因刷屏几千行）。 */
    const MAX_WARNINGS = 4;
    /**
     * 收敛告警：同类消息只留前几条，其余折叠成一行计数。
     *
     * 为什么必须做：投影读取在**每个会话**上各失败一次，58 个会话就是 58 行
     * `⚠ 投影读取失败 …`，面板顶部直接被淹没，反而看不见真正的问题。
     */
    function condenseWarnings(list) {
        if (list.length <= MAX_WARNINGS)
            return list;
        const head = list.slice(0, MAX_WARNINGS);
        return [...head, `…另有 ${list.length - MAX_WARNINGS} 条同类提示（同一个原因会按会话重复出现）`];
    }
    /**
     * 冷会话投影读取：跨版本适配器。
     *
     * 0.3.0-rc.2 起 `ctx.sessionProjectionCache` 的 `cachedSnapshot(header, ...)` 与
     * `cachedPredecessorTitle(header)` 都已删除，官方改由
     * `ctx.sessionProjections.getProjectionsFromCache(header, keys, options)` 读取
     * （升级指南 `projection-cache-cached-snapshot-options`）。旧版签名：
     *
     * | 版本 | 签名 | 第二个参数 |
     * | --- | --- | --- |
     * | 桌面端 0.2.0-rc.2 | `cachedSnapshot(meta, keys)` | `keys` = 投影键数组 |
     * | 网页端 0.1.5-rc.2 | `cachedSnapshot(meta, inheritedEventCount, keys)` | `inheritedEventCount` = 数字 |
     *
     * 顺序：先新（0.3.0 的 getProjectionsFromCache；先按 summary key 集，再只读 title +
     * acceptLowerFormatVersion 兜旧格式记录）→ 后旧（cachedSnapshot 两档 + cachedPredecessorTitle）。
     * 任何一档抛错或返回空 values 就试下一档。
     *
     * @param projections - `ctx.sessionProjections`。
     * @param cache - `ctx.sessionProjectionCache`（旧版）。
     * @param header - 权威会话 header（身份见证）。
     * @returns 投影块（含 `values`），全部路径失败时返回 undefined。
     */
    function readColdBlock(projections, cache, header) {
        const attempts = [
            // 0.3.0-rc.2 起：官方零 I/O 读取；先用 summary key 集，再退回只读 title（接受更低格式版本的记录）
            () => projections.getProjectionsFromCache(header, LISTING_KEYS),
            () => projections.getProjectionsFromCache(header, ['title'], { acceptLowerFormatVersion: true }),
            // 0.1.5-rc.2 及以前：offset 在前、keys 在后
            () => cache.cachedSnapshot(header, 0, LISTING_KEYS),
            // 0.2.0-rc.2：keys 直接是第二个参数
            () => cache.cachedSnapshot(header, LISTING_KEYS),
            // 最后兜底：只取 title（内部固定 PREDECESSOR_TITLE_KEY）
            () => { try {
                return cache.cachedPredecessorTitle(header, 0);
            }
            catch {
                return cache.cachedPredecessorTitle(header);
            } },
        ];
        let lastError;
        for (const attempt of attempts) {
            let result;
            try {
                result = attempt();
            }
            catch (e) {
                lastError = e;
                continue;
            }
            if (result === undefined || result === null)
                continue;
            if (Object.keys(result.values ?? {}).length === 0)
                continue;
            return result;
        }
        if (lastError !== undefined)
            lastProjectionError = String(lastError);
        return undefined;
    }
    /** 最近一次投影读取失败的原因；仅用于把告警**去重**成一条。 */
    let lastProjectionError = null;
    // ───────── 可见性（官方同款） ─────────
    function visible(row, opts) {
        if (row.subagent && opts.subagents !== true)
            return false;
        if (row.archived && opts.archived !== true)
            return false;
        if (row.blank && !row.current && opts.blank !== true)
            return false;
        if (opts.workspace && row.groupKey !== opts.workspace)
            return false;
        return true;
    }
    function summarize(rows) {
        return {
            total: rows.length,
            visible: rows.filter((r) => visible(r, {})).length,
            archived: rows.filter((r) => r.archived).length,
            blank: rows.filter((r) => r.blank).length,
            subagent: rows.filter((r) => r.subagent).length,
            ungrouped: rows.filter((r) => r.groupKey === '').length,
            live: rows.filter((r) => r.live).length,
            running: rows.filter((r) => r.running).length,
            /** 官方语料读不到、由磁盘兜底补回来的只读条目。 */
            unreachable: rows.filter((r) => r.diskOnly).length,
            /** 归档集里已经没有会话目录的幽灵 id（面板会单列一栏）。 */
            orphanArchived: 0,
        };
    }
    /**
     * 收集某会话的全部后代（子代理会话，递归到叶子）。
     *
     * 为什么需要：官方的会话日志是"只追加"的，删父会话时子代理目录会变成孤儿
     * （`parentSession` 指向一个已不存在的 id）。插件以前只能靠「清理非活跃子代理」
     * 手动收，这里给出显式的"连带删除"能力；**默认仍然不连带**（见 withSubagents），
     * 因为删父会话时连带删掉还可能有用的子代理记录是破坏性更强的行为。
     *
     * @param root - 已收集的语料（含 parentSessionId）。
     * @param rootId - 父会话 id。
     * @returns 后代 id（不含 rootId，按层级由近到远）。
     */
    function collectDescendants(rows, rootId) {
        const byParent = new Map();
        for (const row of rows) {
            if (row.parentSessionId === null)
                continue;
            const bucket = byParent.get(row.parentSessionId);
            if (bucket)
                bucket.push(row.id);
            else
                byParent.set(row.parentSessionId, [row.id]);
        }
        const out = [];
        const seen = new Set([rootId]);
        const queue = [...(byParent.get(rootId) ?? [])];
        while (queue.length > 0) {
            const id = queue.shift();
            if (seen.has(id))
                continue;
            seen.add(id);
            out.push(id);
            queue.push(...(byParent.get(id) ?? []));
        }
        return out;
    }
    async function deleteSessionById(id, opts = {}) {
        if (deleting.has(id))
            return { ok: false, id, title: null, steps: [], error: '该会话正在删除' };
        deleting.add(id);
        try {
            return await deleteSessionUnlocked(id, opts);
        }
        finally {
            deleting.delete(id);
        }
    }
    async function deleteSessionUnlocked(id, opts = {}) {
        const title = null;
        const steps = [];
        if (!/^[a-zA-Z0-9_-]+$/.test(id))
            return { ok: false, id, title, steps, error: '无效的会话 ID' };
        const current = opts.current || process.env.DSH_SESSION_ID || null;
        if (current && id === current) {
            return { ok: false, id, title, steps, error: `不能删除当前正在使用的会话 ${id}（先切换到别的会话）` };
        }
        // 硬防线：diskOnly（日志版本高于当前 DSH 可读上限）只允许在面板里「看得见」，
        // 任何入口（单删、批量、prune、自动策略）都拒绝删除，绝不物理损毁读不了的日志。
        const futureVer = futureVersionOnDisk(id) ?? (diskIndex().get(id)?.futureVersion ?? null);
        if (futureVer !== null) {
            return { ok: false, id, title, steps, error: `只读会话（日志 v${futureVer} 高于当前 DSH 可读版本 v${SESSION_FORMAT_READABLE}），已拒绝删除` };
        }
        const store = svc(ctx, 'sessions');
        if (svc(ctx, 'agents')?.get?.(id)?.status === 'running')
            return { ok: false, id, title, steps, error: '运行中的会话不能删除' };
        const live = store && typeof store.get === 'function' ? store.get(id) : undefined;
        if (live !== undefined) {
            const handle = handles.get(id);
            if (!handle || agentRegistry?.get?.(id) !== handle.agent)
                return { ok: false, id, title, steps, error: '该会话早于「会话管理」插件加载（官方未提供按 id 关闭的公开接口，强行删目录会丢未落盘内容）。请重启一次 Harness 后再删除。' };
            if (handle.agent.status !== 'idle')
                return { ok: false, id, title, steps, error: '会话尚未空闲，请等待当前操作完成' };
            try {
                await handle.dispose();
            }
            catch (e) {
                return { ok: false, id, title, steps, error: `关闭会话失败，未删除日志: ${String(e)}` };
            }
            if (store.get(id) !== undefined || agentRegistry.get(id) !== undefined)
                return { ok: false, id, title, steps, error: '会话未完全关闭，未删除日志' };
            handles.delete(id);
            dirIndexAt = 0;
            steps.push('已关闭空闲会话并完成待写入数据');
        }
        // 1) 先删除磁盘会话目录（路径守卫：必须在 sessions 根内，防符号链接逃逸）。
        //    必须先确保目录删除成功，再摘工作区记录与归档标记——否则一旦删目录失败，
        //    会话已丢归属/归档标记而文件仍在，会变成难找回的半删孤儿。
        const dir = scanSessionDirs().get(id) ?? null;
        if (dir && existsSync(dir)) {
            try {
                removeSessionDir(dir, sessionsRoot);
                steps.push(`已删除会话目录: ${dir}`);
            }
            catch (e) {
                return { ok: false, id, title, steps, error: `会话目录删除失败，工作区记录已保留: ${String(e)}` };
            }
            diskIndexAt = 0; // 目录已删，让磁盘索引下次立即重扫
        }
        else {
            steps.push('未找到会话目录（可能此前已删除）');
        }
        // 2) 从所有占有它的工作区账号里摘除（官方领域写链：内存 + workspace.json + UI 事件）
        const registry = svc(ctx, 'workspaceRegistry');
        let detached = 0;
        try {
            for (const ws of registry?.list?.() ?? []) {
                const ids = Array.isArray(ws.sessionIds) ? [...ws.sessionIds] : [];
                if (!ids.includes(id))
                    continue;
                await ws.detachSession(id);
                detached += 1;
                steps.push(`已从工作区「${ws.title ?? ws.id}」移除会话记录`);
            }
            if (detached === 0)
                steps.push('该会话不在任何工作区账号中（无需摘除）');
        }
        catch (e) {
            // 目录已删，即使个别工作区写回失败也要如实记录并继续清理归档标记/缓存
            steps.push(`从工作区摘除失败（会话目录已删除）: ${String(e)}`);
        }
        // 3) 归档集：把 id 从 archivedSessionIds 里真正摘掉。
        //
        // 【修复 2026-11-09】原来只 push 一句"提示：仍在归档集"，**不真正清除**。
        // 注释的理由是"目录删除后不会再产生可见行"——但磁盘兜底（diskIndex）会把这个 id
        // 重新当成一条会话，于是留下「幽灵归档」：归档计数虚高、页面看不到对应会话。
        // 优先走官方 unarchiveSession（串行队列 + 最新 state），失败不影响删除本身。
        try {
            const archivedIds = [...(registry?.archivedSessionIds ?? [])].map(String);
            if (archivedIds.includes(id)) {
                await unarchiveIds([id]);
                steps.push('已从归档集移除该会话标记');
            }
        }
        catch (e) {
            steps.push(`归档集清理失败（不影响删除）: ${String(e)}`);
        }
        // 4) 顺手清掉投影缓存分片（否则同 id 重建时缓存里留着上一条会话的标题）
        try {
            const shard = join(projCacheShards, `${id}.json`);
            if (existsSync(shard)) {
                rmSync(shard, { force: false });
                steps.push('已清理投影缓存分片');
            }
        }
        catch { /* 缓存清理失败无碍（缓存本身按 identity 校验） */ }
        dirIndexAt = 0;
        // 【修复 2026-12-15】diskIndex 的缓存也要清掉这个 id：删除路径只清了
        // scanSessionDirs 的 5s 缓存（dirIndexAt），没有清 diskIndex，于是 collect() 的
        // unreachableEntries() 会从旧 diskIndex 里把它当「磁盘兜底条目」补回来——
        // title=null、turns/steps=0、sizeBytes 取旧 stat → 面板上就是一条
        // 「（无标题会话）」的幽灵行。这里只删这一条，不要整表清空（否则下一笔
        // collect() 会触发 3s 的全量磁盘冷扫描）。
        diskIndexCache?.delete(id);
        return { ok: true, id, title, steps };
    }
    /** 空会话（创建后从未提问过）——侧边栏本来就隐藏它们，属于「多余」的那类。 */
    /**
     * 「清理」的作用域：**只清已归档的**。
     *
     * 【安全修正 2026-11-09】原实现是 `blank && !r.archived` —— 也就是说点「清理空会话」
     * 删的是**还没归档**的会话。这是极其危险的默认：用户以为是"清垃圾"，
     * 实际把正常会话（只是内容为空）一并物理删除了，且本插件没有回收站。
     * 现在改为**必须先归档、才允许清理**：
     *   归档动作本身是用户的明确选择（"这条我不要了"），清理只是回收已归档的残骸。
     * 未归档的会话无论如何都不会被「清理」碰到。
     */
    function pruneCandidates(rows) {
        return rows.filter((r) => r.blank && r.archived && !r.running && !r.current && !r.diskOnly);
    }
    async function pruneBlank(opts) {
        const { rows } = await collect({ current: opts.current ?? null });
        const explicit = Array.isArray(opts.ids);
        // Revalidate after preview: a session may have gained content or been archived.
        const candidates = pruneCandidates(rows);
        const targets = explicit ? candidates.filter((r) => opts.ids.includes(r.id)) : candidates;
        if (opts.confirm !== true)
            return { ok: true, targets, deleted: [] };
        const deleted = [];
        for (const row of targets)
            deleted.push(await deleteSessionById(row.id, { current: opts.current ?? null }));
        return { ok: true, targets, deleted };
    }
    async function pruneSubagents(opts) {
        const { rows } = await collect({ current: opts.current ?? null });
        // 同样只清「已归档」的子代理（见 pruneCandidates 的说明）
        const targets = rows.filter((r) => r.subagent && r.archived && !r.running && !r.current && !r.diskOnly
            && (!Array.isArray(opts.ids) || opts.ids.includes(r.id)));
        const deleted = [];
        if (opts.confirm === true) {
            for (const row of targets)
                deleted.push(await deleteSessionById(row.id, { current: opts.current }));
        }
        return { targets, deleted };
    }
    // ───────── 文本渲染（host 工具） ─────────
    function fmtTime(ms) {
        if (!ms)
            return '—';
        const delta = Date.now() - ms;
        if (delta < 60_000)
            return '刚刚';
        if (delta < 3_600_000)
            return `${Math.floor(delta / 60_000)} 分钟前`;
        if (delta < 86_400_000)
            return `${Math.floor(delta / 3_600_000)} 小时前`;
        return new Date(ms).toLocaleString();
    }
    function fmtSize(bytes) {
        if (bytes === null)
            return '—';
        if (bytes < 1024)
            return `${bytes} B`;
        if (bytes < 1024 * 1024)
            return `${(bytes / 1024).toFixed(1)} KB`;
        return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
    }
    function flags(row) {
        const out = [];
        if (row.current)
            out.push('当前');
        if (row.running)
            out.push('运行中');
        else if (row.live)
            out.push('已打开');
        if (row.blank)
            out.push('空会话');
        if (row.archived)
            out.push('归档');
        if (row.subagent)
            out.push('子代理');
        if (row.diskOnly)
            out.push('只读·新版日志');
        return out.length > 0 ? ` [${out.join('·')}]` : '';
    }
    function formatList(rows, opts) {
        const list = rows.filter((r) => visible(r, opts));
        if (list.length === 0)
            return '（无会话）';
        const groups = new Map();
        for (const row of list) {
            const key = row.groupKey === '' ? `未分组 · ${row.groupLabel}` : row.groupLabel;
            const bucket = groups.get(key);
            if (bucket)
                bucket.push(row);
            else
                groups.set(key, [row]);
        }
        const out = [];
        for (const [label, members] of groups) {
            out.push(`▸ ${label}（${members.length}）`);
            for (const row of members) {
                out.push(`  ${row.title ?? '（无标题）'}${flags(row)}`);
                out.push(`    ${row.id}`);
                out.push(`    最近活动=${fmtTime(row.updatedAt)} 创建=${new Date(row.createdAt).toLocaleString()} 轮次=${row.turns} 步数=${row.steps} 日志=${fmtSize(row.sizeBytes)}`);
            }
        }
        return out.join('\n');
    }
    // ═══════ host 工具 ═══════
    const registerTool = (tool) => {
        ctx.effect(() => ctx.tools.register({
            ...tool,
            parameters: toJsonSchema(tool.parameters),
        }));
    };
    const renderText = (_args, value) => [{ type: 'text', text: String(value) }];
    registerTool({
        name: 'dsh_session_list',
        description: '列出 DSH 会话（按工作区分组，含标题 / 最近活动 / 轮次 / 日志大小）。默认与左侧列表可见性一致：隐藏空会话、归档会话与子代理会话',
        parameters: {
            showArchived: { type: 'boolean', description: '包含归档会话（默认 false）' },
            showBlank: { type: 'boolean', description: '包含空会话（创建后从未提问，默认 false）' },
            showSubagents: { type: 'boolean', description: '包含子代理会话（默认 false）' },
            workspace: { type: 'string', description: '只列某个工作区 id（见每个分组名后的 id 提示）' },
            all: { type: 'boolean', description: '等价于同时打开上面三个开关' },
        },
        output: { schema: { type: 'string' }, render: renderText },
        async execute(args) {
            const { rows, workspaces, warnings } = await collect();
            const text = formatList(rows, {
                archived: args?.all === true || args?.showArchived === true,
                blank: args?.all === true || args?.showBlank === true,
                subagents: args?.all === true || args?.showSubagents === true,
                workspace: args?.workspace ?? null,
            });
            const wsText = workspaces.length > 0
                ? '\n\n工作区：' + workspaces.map((w) => `${w.title}(${w.id.slice(0, 8)}…, ${w.count} 个)`).join('、')
                : '';
            const warnText = warnings.length > 0 ? '\n\n⚠ ' + warnings.join('\n⚠ ') : '';
            return text + wsText + warnText;
        },
    });
    registerTool({
        name: 'dsh_session_archived',
        description: '列出归档会话（workspaceRegistry.archivedSessionIds 中仍存在的会话）',
        parameters: {},
        output: { schema: { type: 'string' }, render: renderText },
        async execute() {
            const { rows, archivedIds } = await collect();
            const list = rows.filter((r) => r.archived);
            const missing = archivedIds.filter((id) => !rows.some((r) => r.id === id));
            const text = list.length === 0 ? '（无归档会话）' : formatList(list, { archived: true, blank: true, subagents: true });
            const tail = missing.length > 0 ? `\n\n归档集中有 ${missing.length} 条已无对应会话（目录已删除）：\n  ${missing.join('\n  ')}` : '';
            return text + tail;
        },
    });
    registerTool({
        name: 'dsh_session_delete',
        description: '删除指定 DSH 会话：先关闭已打开的空闲会话并等待写入结束，再删除工作区记录、日志及缓存。不能删当前或运行中的会话，也不能删 diskOnly（日志版本过高只读）会话。需 confirm=true；withSubagents=true 时连带删除其子代理会话（默认只删指定会话）',
        parameters: {
            id: { type: 'string', description: '完整会话 id' },
            ids: { type: 'array', description: '批量删除：多个完整会话 id（与 id 二选一）' },
            confirm: { type: 'boolean', required: false, description: '确认删除，必须为 true' },
            withSubagents: { type: 'boolean', required: false, description: 'true = 连带删除这些会话的子代理会话（递归后代）；默认 false 只删指定会话' },
        },
        output: { schema: { type: 'string' }, render: renderText },
        async execute(args) {
            const targets = [...(args?.ids ?? []), ...(args?.id ? [args.id] : [])].filter((x) => typeof x === 'string' && x.trim() !== '');
            if (targets.length === 0)
                return 'ERROR: 缺少 id / ids 参数';
            if (args?.confirm !== true)
                return 'ERROR: 请确认删除（confirm=true）后再执行';
            const queue = [];
            const queued = new Set();
            for (const target of targets) {
                const id = target.trim();
                queue.push(id);
                queued.add(id);
            }
            if (args?.withSubagents === true) {
                const { rows } = await collect();
                const expanded = [];
                for (const id of [...queued]) {
                    for (const child of collectDescendants(rows, id)) {
                        if (queued.has(child))
                            continue;
                        queued.add(child);
                        expanded.push(child);
                    }
                }
                queue.push(...expanded);
            }
            const results = [];
            let failed = 0;
            for (const id of queue) {
                const res = await deleteSessionById(id);
                if (res.ok)
                    results.push(`OK ${res.id}\n- ` + res.steps.join('\n- '));
                else {
                    failed += 1;
                    results.push(`FAIL ${res.id}: ${res.error}`);
                }
            }
            const head = failed === 0 ? `OK: 已处理 ${queue.length} 个会话\n\n` : `部分失败（${failed}/${queue.length}）\n\n`;
            const note = args?.withSubagents === true ? `（含连带删除的子代理会话）\n\n` : '';
            return head + note + results.join('\n\n');
        },
    });
    registerTool({
        name: 'dsh_session_prune',
        description: '清理「已归档空会话」（已归档、从未提问、非运行、非当前）。已打开的空闲会话会先关闭。默认只预览（dryRun），confirm=true 才真删',
        parameters: {
            confirm: { type: 'boolean', description: 'true = 真删；省略/false = 只预览' },
            ids: { type: 'array', description: '只清理指定 id（默认：全部已归档空会话）' },
        },
        output: { schema: { type: 'string' }, render: renderText },
        async execute(args) {
            const res = await pruneBlank({ confirm: args?.confirm === true, ids: args?.ids });
            if (res.targets.length === 0)
                return '没有可清理的已归档空会话';
            const preview = res.targets.map((r) => `  ${r.id}  工作区=${r.groupLabel}  创建=${new Date(r.createdAt).toLocaleString()}`).join('\n');
            if (args?.confirm !== true)
                return `预览：将清理 ${res.targets.length} 个已归档空会话（confirm=true 执行）\n${preview}`;
            const ok = res.deleted.filter((d) => d.ok).length;
            const bad = res.deleted.filter((d) => !d.ok);
            const tail = bad.length > 0 ? '\n失败：\n' + bad.map((d) => `  ${d.id}: ${d.error}`).join('\n') : '';
            return `已清理 ${ok}/${res.targets.length} 个已归档空会话\n${preview}${tail}`;
        },
    });
    // ═══════ webServer API（供 client 面板消费） ═══════
    /**
     * 本机来源判定（与 dsh-whale-widget 0.3.15 的加固同思路）。
     *
     * 这些路由里有 `POST /delete`、`/prune`、`/archive` 这类**破坏性写操作**，
     * 而 DSH 的 HTTP 端口在同一个环回地址上对所有本机进程开放。若不校验来源，
     * 任何本机程序（或浏览器里一段指向 127.0.0.1 的脚本）都能 POST 一下把会话删掉。
     * 所以：写操作必须来自回环 Host，且拒绝带跨站标记的请求。
     * 需要经反向代理/局域网访问时用 DSHW_ADMIN_HOSTS 显式放行（逗号分隔，可带端口）。
     */
    const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
    /**
     * 从归档集移除一组 id：优先走官方 `registry.unarchiveSession(id)`（内部串行队列 +
     * `requireState()` 重读最新 state，避免并发覆盖）；不支持时回退 setState，且必须
     * 每次基于最新 `requireState()` 计算，并检查当前最新 archivedSessionIds 是否还包含该 id。
     */
    async function unarchiveIds(ids) {
        if (ids.length === 0)
            return;
        const registry = svc(ctx, 'workspaceRegistry');
        if (registry === undefined)
            return;
        if (typeof registry.unarchiveSession === 'function') {
            for (const id of ids)
                await registry.unarchiveSession(id);
            return;
        }
        if (typeof registry.setState === 'function' && typeof registry.requireState === 'function') {
            for (const id of ids) {
                const latest = registry.requireState();
                if (!Array.isArray(latest.archivedSessionIds) || !latest.archivedSessionIds.includes(id))
                    continue;
                await registry.setState({ ...latest, archivedSessionIds: latest.archivedSessionIds.filter((x) => x !== id) });
            }
            return;
        }
        throw new Error('当前 Harness 未提供 unarchiveSession 或可写 state');
    }
    /** 解析 `host` 或 `host:port`（兼容 `[::1]:port`）。 */
    function parseHostPort(raw) {
        const s = String(raw ?? '').trim().toLowerCase();
        if (s === '')
            return null;
        if (s.startsWith('[')) {
            const end = s.indexOf(']');
            if (end < 0)
                return null;
            const name = s.slice(0, end + 1);
            const rest = s.slice(end + 1);
            if (rest === '')
                return { name, port: null };
            return /^\:\d+$/.test(rest) ? { name, port: rest.slice(1) } : null;
        }
        const parts = s.split(':');
        if (parts.length === 1)
            return { name: parts[0], port: null };
        if (parts.length === 2 && /^\d+$/.test(parts[1]))
            return { name: parts[0], port: parts[1] };
        return null;
    }
    function trustedEntries() {
        const extra = (process.env.DSHW_ADMIN_HOSTS ?? '').split(',').map((v) => v.trim().toLowerCase()).filter((v) => v !== '');
        const out = [];
        for (const h of ['127.0.0.1', 'localhost', '[::1]', '::1', ...extra]) {
            const parsed = parseHostPort(h);
            if (parsed)
                out.push(parsed);
        }
        return out;
    }
    function isTrustedLocal(req) {
        try {
            const headers = req?.headers ?? {};
            const hostHeader = String(headers.host ?? '').toLowerCase();
            const hostParsed = parseHostPort(hostHeader);
            if (!hostParsed)
                return false;
            const entries = trustedEntries();
            const reqPort = hostParsed.port ?? '80';
            const allowedHost = entries.some((e) => e.name === hostParsed.name && (e.port === null || e.port === hostParsed.port));
            if (!allowedHost)
                return false;
            // 浏览器跨站/同站跨源（same-site，如 evil.localhost）都拒绝；放行缺省 / none / same-origin
            const site = String(headers['sec-fetch-site'] ?? '').toLowerCase();
            if (site !== '' && site !== 'none' && site !== 'same-origin')
                return false;
            const origin = headers.origin;
            if (origin !== undefined && origin !== '') {
                if (typeof origin !== 'string' || origin.trim() === '' || origin.trim().toLowerCase() === 'null')
                    return false;
                let url;
                try {
                    url = new URL(origin);
                }
                catch {
                    return false;
                }
                if (url.protocol !== 'http:' && url.protocol !== 'https:')
                    return false;
                const oName = url.hostname.startsWith('[') ? url.hostname.toLowerCase() : url.hostname.toLowerCase();
                // URL.hostname 对 IPv6 不带方括号，与 parseHostPort 对齐
                const normalizedOName = oName.includes(':') && !oName.startsWith('[') ? `[${oName}]` : oName;
                const oPort = url.port || (url.protocol === 'https:' ? '443' : '80');
                if (oPort !== reqPort)
                    return false;
                if (!entries.some((e) => e.name === normalizedOName && (e.port === null || e.port === oPort)))
                    return false;
            }
            return true;
        }
        catch {
            return false;
        }
    }
    const registerApi = (webCtx) => {
        webCtx.effect(() => webCtx.webServer.register({
            kind: 'prefix',
            path: '/dsh-session-manager/api',
            handler: async (req, res) => {
                const send = (code, obj) => {
                    res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
                    res.end(JSON.stringify(obj));
                };
                try {
                    const url = new URL(req.url ?? '/', 'http://localhost');
                    const path = url.pathname.replace(/^\/dsh-session-manager\/api/, '') || '/';
                    // 只读放行；写操作（归档/删除/清理）必须来自可信本机来源。
                    const isRead = req.method === 'GET' || req.method === 'HEAD';
                    if (!isRead && !isTrustedLocal(req)) {
                        return send(403, { ok: false, error: '仅允许本机来源的写操作（如需远端管理请设置 DSHW_ADMIN_HOSTS）' });
                    }
                    if (req.method === 'GET' && path === '/sessions') {
                        const currentFromClient = url.searchParams.get('current');
                        const corpus = await collect({ current: currentFromClient });
                        const stats = summarize(corpus.rows);
                        stats.orphanArchived = corpus.orphanArchivedIds.length;
                        return send(200, {
                            ok: true,
                            generatedAt: Date.now(),
                            current: corpus.current,
                            sessions: corpus.rows,
                            workspaces: corpus.workspaces,
                            archivedIds: corpus.archivedIds,
                            orphanArchivedIds: corpus.orphanArchivedIds,
                            stats,
                            warnings: corpus.warnings,
                        });
                    }
                    if (req.method === 'POST' && path === '/archive') {
                        const body = await readJsonBody(req);
                        if (typeof body.id !== 'string' || !/^[a-zA-Z0-9_-]+$/.test(body.id))
                            return send(400, { ok: false, error: '无效的会话 ID' });
                        const { rows } = await collect({ current: typeof body.current === 'string' ? body.current : null });
                        const row = rows.find((r) => r.id === body.id);
                        if (!row)
                            return send(404, { ok: false, error: '会话不存在' });
                        if (row.diskOnly)
                            return send(400, { ok: false, error: `${row.diskNote ?? '该会话日志格式更新'}；当前 DSH 无法读取，已跳过归档以免产生看不见的归档标记` });
                        if (row.running)
                            return send(400, { ok: false, error: '运行中的会话不能归档' });
                        const registry = svc(ctx, 'workspaceRegistry');
                        if (typeof registry?.archiveSession !== 'function')
                            return send(503, { ok: false, error: '当前 Harness 未提供归档接口' });
                        await registry.archiveSession(row.id);
                        markArchivedAt(row.id);
                        return send(200, { ok: true, id: row.id });
                    }
                    if (req.method === 'POST' && path === '/attach') {
                        const body = await readJsonBody(req);
                        const id = typeof body.id === 'string' ? body.id.trim() : '';
                        const workspaceId = typeof body.workspaceId === 'string' ? body.workspaceId.trim() : '';
                        if (!/^[a-zA-Z0-9_-]+$/.test(id))
                            return send(400, { ok: false, error: '无效的会话 ID' });
                        if (workspaceId === '')
                            return send(400, { ok: false, error: '缺少 workspaceId' });
                        const registry = svc(ctx, 'workspaceRegistry');
                        if (registry === undefined || typeof registry.get !== 'function')
                            return send(503, { ok: false, error: '当前 Harness 未提供工作区接口' });
                        const { rows } = await collect({ current: typeof body.current === 'string' ? body.current : null });
                        const row = rows.find((r) => r.id === id);
                        if (!row)
                            return send(404, { ok: false, error: '会话不存在' });
                        if (row.diskOnly)
                            return send(400, { ok: false, error: `${row.diskNote ?? '该会话日志格式更新'}；当前 DSH 读不出它的 header，无法校验归属，已拒绝` });
                        const workspace = registry.get(workspaceId);
                        if (!workspace || typeof workspace.attachSession !== 'function')
                            return send(404, { ok: false, error: '工作区不存在或不可写' });
                        if (String(workspace.id) === row.groupKey)
                            return send(409, { ok: false, error: `该会话已在工作区「${workspace.title ?? workspace.id}」中` });
                        try {
                            await workspace.attachSession(id);
                        }
                        catch (e) {
                            // 官方 attachSession 的硬约束：会话 header 的 cwd 必须 realpath 到工作区路径，
                            // 且该目录必须真实存在。分叉会话之所以长期留在"未分组"，就是因为它的
                            // cwd 与任何已登记工作区都不相等（例如 cwd=E:\Desktop\langyangyang\WORD，
                            // 而工作区是 E:\Desktop\WORD）。这里把官方原话透出去，避免用户以为点了没反应。
                            return send(400, { ok: false, error: `归入失败：${String(e instanceof Error ? e.message : e)}` });
                        }
                        dirIndexAt = 0;
                        return send(200, { ok: true, id, workspaceId, workspace: String(workspace.title ?? workspace.id) });
                    }
                    if (req.method === 'POST' && path === '/restore-archive') {
                        // 【2026-11-09 新增】取消归档（恢复）。
                        //
                        // 优先用官方 `workspaceRegistry.unarchiveSession()`（内部串行队列 + requireState 重读）。
                        // 恢复只动归档标记，不改会话文件，可逆、无副作用。
                        const body = await readJsonBody(req);
                        const ids = [...(Array.isArray(body?.ids) ? body.ids : []), ...(body?.id ? [String(body.id)] : [])]
                            .map((x) => String(x).trim())
                            .filter((x) => x !== '' && /^[a-zA-Z0-9_-]+$/.test(x));
                        if (ids.length === 0)
                            return send(400, { ok: false, error: 'id 必填且必须是合法会话 id' });
                        const registry = svc(ctx, 'workspaceRegistry');
                        if (registry === undefined || (typeof registry.unarchiveSession !== 'function' && (typeof registry.setState !== 'function' || typeof registry.requireState !== 'function'))) {
                            return send(503, { ok: false, error: '当前 Harness 未提供 unarchiveSession 或可写的工作区状态（需要 setState + requireState）' });
                        }
                        let current = [];
                        try {
                            current = [...(registry.archivedSessionIds ?? [])].map(String);
                        }
                        catch {
                            return send(500, { ok: false, error: '读取归档集失败' });
                        }
                        const restoreSet = new Set(ids);
                        const restored = current.filter((id) => restoreSet.has(id));
                        if (restored.length === 0) {
                            return send(200, { ok: true, restored: [], archived: current.length, note: '这些会话本来就不在归档集里' });
                        }
                        const keep = current.filter((id) => !restoreSet.has(id));
                        try {
                            await unarchiveIds(restored);
                        }
                        catch (e) {
                            return send(500, { ok: false, error: `写归档集失败：${String(e)}` });
                        }
                        return send(200, { ok: true, restored, archived: keep.length });
                    }
                    if (req.method === 'POST' && path === '/repair-archives') {
                        const body = await readJsonBody(req);
                        // 幽灵归档标记自愈：DSH 只提供 archiveSession、没有 unarchive，而删除会话目录
                        // 之后归档标记会永久残留——面板统计的"归档 N"于是永远大于能看到的归档行数。
                        // 这里把「既不在语料、也不在磁盘」的 id 从归档集里摘掉，并同步内存状态
                        // （setState 同时写库并更新 registry 的内存快照，所以不需要重启）。
                        const registry = svc(ctx, 'workspaceRegistry');
                        if (registry === undefined || (typeof registry.unarchiveSession !== 'function' && (typeof registry.setState !== 'function' || typeof registry.requireState !== 'function'))) {
                            return send(503, { ok: false, error: '当前 Harness 未提供 unarchiveSession 或可写的工作区状态（需要 setState + requireState）' });
                        }
                        const { rows, archivedIds } = await collect({ current: typeof body?.current === 'string' ? body.current : null });
                        const known = new Set(rows.map((r) => r.id));
                        const disk = diskIndex();
                        const ghosts = archivedIds.filter((id) => !known.has(id) && !disk.has(id));
                        if (ghosts.length === 0)
                            return send(200, { ok: true, removed: [], archived: archivedIds.length });
                        const keep = archivedIds.filter((id) => !ghosts.includes(id));
                        try {
                            await unarchiveIds(ghosts);
                        }
                        catch (e) {
                            return send(500, { ok: false, error: `写归档集失败：${String(e)}` });
                        }
                        return send(200, { ok: true, removed: ghosts, archived: keep.length });
                    }
                    if (req.method === 'POST' && path === '/delete') {
                        const body = await readJsonBody(req);
                        const ids = [...(Array.isArray(body.ids) ? body.ids : []), ...(body.id ? [String(body.id)] : [])]
                            .map((x) => String(x).trim())
                            .filter((x) => x !== '');
                        if (ids.length === 0)
                            return send(400, { ok: false, error: 'id 必填' });
                        if (body.confirm !== true)
                            return send(400, { ok: false, error: '请确认删除（confirm=true）' });
                        const currentFromClient = typeof body.current === 'string' ? body.current : null;
                        const results = [];
                        const { rows } = await collect({ current: currentFromClient });
                        // withSubagents: 显式选择"连带删除子代理会话"时才把后代一起删（默认不连带）。
                        const withSubagents = body.withSubagents === true;
                        const queue = [];
                        const queued = new Set();
                        for (const raw of new Set(ids)) {
                            queue.push(raw);
                            queued.add(raw);
                        }
                        while (queue.length > 0) {
                            const id = queue.shift();
                            const row = rows.find((r) => r.id === id);
                            if (row && withSubagents) {
                                for (const child of collectDescendants(rows, id)) {
                                    if (queued.has(child))
                                        continue;
                                    queued.add(child);
                                    queue.push(child);
                                }
                            }
                            if (row?.current || row?.running) {
                                results.push({ ok: false, id, title: row.title ?? null, steps: [], error: row.current ? '当前会话不能删除，请先切换到其他会话' : '运行中的会话不能删除' });
                            }
                            else if (!row) {
                                // 不在官方语料（如 diskIndex 120s 缓存尚未收录的高版本日志目录）：
                                // 若磁盘上确有该目录，仍交给 deleteSessionById 走统一的 diskOnly/运行中/当前防线
                                dirIndexAt = 0;
                                if (scanSessionDirs().has(id))
                                    results.push(await deleteSessionById(id, { current: currentFromClient }));
                                else
                                    results.push({ ok: false, id, title: null, steps: [], error: '会话不存在' });
                            }
                            else if (row.diskOnly) {
                                // 只读兜底条目：当前进程解析不了它的正文，删目录是不可逆的破坏，
                                // 明确拒绝并说明原因（想删就在能读这个格式的 DSH 里删）。
                                results.push({ ok: false, id, title: row.title, steps: [], error: `${row.diskNote ?? '该会话日志格式更新'}；为避免误删更高版本 DSH 的会话记录，面板不删除这类条目` });
                            }
                            else
                                results.push(await deleteSessionById(id, { current: currentFromClient }));
                        }
                        const failed = results.filter((r) => !r.ok);
                        return send(failed.length === 0 ? 200 : 400, { ok: failed.length === 0, results });
                    }
                    if (req.method === 'POST' && (path === '/prune' || path === '/prune-subagents')) {
                        const body = await readJsonBody(req);
                        const res = await (path === '/prune-subagents' ? pruneSubagents : pruneBlank)({
                            confirm: body.confirm === true,
                            ids: Array.isArray(body.ids) ? body.ids : undefined,
                            current: typeof body.current === 'string' ? body.current : null,
                        });
                        return send(200, {
                            ok: true,
                            dryRun: body.confirm !== true,
                            targets: res.targets.map((r) => ({ id: r.id, title: r.title, groupLabel: r.groupLabel, createdAt: r.createdAt })),
                            deleted: res.deleted.map((d) => ({ id: d.id, ok: d.ok, error: d.error ?? null })),
                        });
                    }
                    return send(404, { ok: false, error: '接口不存在' });
                }
                catch (e) {
                    log('warn', '[session-console] API 处理失败: %s', String(e));
                    const status = e instanceof HttpBodyError ? e.status : 500;
                    return send(status, { ok: false, error: e instanceof Error ? e.message : String(e) });
                }
            },
        }), 'session-console: api');
    };
    try {
        const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
        if (webServer !== undefined && webServer !== null)
            registerApi(ctx);
        else if (typeof ctx.inject === 'function')
            ctx.inject(['webServer'], registerApi);
        else
            registerApi(ctx);
    }
    catch (e) {
        log('warn', '[session-console] webServer API 注册失败: %s', String(e));
    }
    // 【性能修复 2026-11-09】启动后台预热磁盘索引。
    //
    // 冷扫一次要 ~3.5s（198 个会话 / 269MB 日志）。不预热的话，用户第一次打开面板
    // 就要干等这么久。这里在启动 1.2s 后（错开启动高峰期）后台跑一次 diskIndex()，
    // 并把结果写进 120s 缓存；之后再每 100s 续期一次，保证缓存永远不过期。
    // 全部包在 ctx.effect 里，插件卸载自动清定时器。
    ctx.effect(() => {
        let warmTimer = null;
        const warm = () => {
            try {
                // 强制刷新：把 diskIndexAt 置 0 再扫描，避免 warm 命中缓存导致磁盘索引永不更新
                diskIndexAt = 0;
                diskIndex();
            }
            catch { /* 预热失败不影响功能，请求时还会再试 */ }
        };
        const kick = setTimeout(warm, 1200);
        warmTimer = setInterval(warm, 100000);
        // 不吊住进程退出（测试脚本与 CLI 场景同样需要）
        if (typeof kick?.unref === 'function')
            kick.unref();
        if (typeof warmTimer?.unref === 'function')
            warmTimer.unref();
        return () => {
            clearTimeout(kick);
            if (warmTimer !== null)
                clearInterval(warmTimer);
        };
    }, 'session-console: disk-index warmup');
    // ═══════ 自动策略（吸收自 dsh-session-archive）═══════
    /** 策略文件落在 $DSH_HOME/dsh-session-console/policy.json，原子写。 */
    const policyFile = join(dshHome, 'dsh-session-console', 'policy.json');
    /** 归档时间戳持久化：id -> 进入归档集的时间（ms），供「归档满 N 天」自动删除判定。 */
    const archiveTimesFile = join(dshHome, 'dsh-session-console', 'archive-times.json');
    const readArchiveTimes = () => {
        try {
            if (!existsSync(archiveTimesFile))
                return {};
            const parsed = JSON.parse(readFileSync(archiveTimesFile, 'utf8'));
            if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
                return {};
            const out = {};
            for (const [k, v] of Object.entries(parsed)) {
                if (typeof v === 'number' && Number.isFinite(v) && v > 0)
                    out[k] = v;
            }
            return out;
        }
        catch {
            return {};
        }
    };
    const markArchivedAt = (id) => {
        try {
            const times = readArchiveTimes();
            if (times[id] === undefined) {
                times[id] = Date.now();
                writeJsonAtomic(archiveTimesFile, times);
            }
        }
        catch (e) {
            log('warn', '[session-console] 归档时间写入失败: %s', String(e));
        }
    };
    /**
     * 同步归档时间与真实归档集：
     *  - 新进入归档集（或本插件首次观测到）的 id 记为 now（绝不沿用很久以前的 lastPromptAt）；
     *  - 已不在归档集的 id 从表里移除（取消归档后重新归档会重新计时）。
     */
    const syncArchiveTimes = (archivedIds, now) => {
        const times = readArchiveTimes();
        const alive = new Set();
        let changed = false;
        for (const raw of archivedIds) {
            const id = String(raw);
            alive.add(id);
            if (times[id] === undefined) {
                times[id] = now;
                changed = true;
            }
        }
        for (const key of Object.keys(times)) {
            if (!alive.has(key)) {
                delete times[key];
                changed = true;
            }
        }
        if (changed) {
            try {
                writeJsonAtomic(archiveTimesFile, times);
            }
            catch (e) {
                log('warn', '[session-console] 归档时间同步写盘失败: %s', String(e));
            }
        }
        return times;
    };
    const readPolicy = () => {
        try {
            if (!existsSync(policyFile))
                return { ...DEFAULT_AUTO_POLICY };
            return resolveAutoPolicy(JSON.parse(readFileSync(policyFile, 'utf8')));
        }
        catch {
            return { ...DEFAULT_AUTO_POLICY };
        }
    };
    /** 定时器重排句柄：由自动策略 effect 注册，策略保存成功后立即按新 checkIntervalMin 重排。 */
    let rescheduleAutoPolicy = null;
    const savePolicy = (next) => {
        const resolved = resolveAutoPolicy(next);
        const dir = join(dshHome, 'dsh-session-console');
        try {
            // 目录不存在时先建（writeJsonAtomic 只保证文件原子，不建目录）
            if (!existsSync(dir))
                mkdirSync(dir, { recursive: true });
            writeJsonAtomic(policyFile, resolved);
        }
        catch (e) {
            log('warn', '[session-console] 策略写入失败: %s', String(e));
            throw new Error(`策略写入失败（未生效）: ${String(e instanceof Error ? e.message : e)}`);
        }
        // 只有确认落盘成功后才触发立即重排
        try {
            rescheduleAutoPolicy?.();
        }
        catch { /* 重排失败不影响已落盘配置 */ }
        return resolved;
    };
    /**
     * 跑一次策略。confirm=false 时只算不动（dry-run），
     * 与 dsh-session-archive 的 plan-then-apply 同构。
     */
    async function runAutoPolicy(opts = {}) {
        const policy = readPolicy();
        const now = Date.now();
        const dryRun = opts.confirm !== true;
        const { rows } = await collect({ current: opts.current ?? null });
        // 按「归档时长」而非「最后提问时间」判定自动删除：先同步真实归档集得到归档时间
        const archiveTimes = syncArchiveTimes(svc(ctx, 'workspaceRegistry')?.archivedSessionIds ?? rows.filter((r) => r.archived).map((r) => r.id), now);
        const archiveTargets = policy.autoArchiveEnabled
            ? autoArchiveCandidates(rows, policy.autoArchiveDays, now)
            : [];
        // 删除只针对「已归档」的：先归档再生效，避免一次跑掉两份
        const deleteTargets = policy.autoDeleteEnabled
            ? autoDeleteCandidates(rows, policy.autoDeleteDays, now, policy.autoDeleteSubagents, (id) => archiveTimes[id])
            : [];
        const result = {
            ranAt: now,
            dryRun,
            policy,
            archiveCandidates: archiveTargets.map((r) => ({ id: r.id, title: r.title, lastPromptAt: r.lastPromptAt })),
            deleteCandidates: deleteTargets.map((r) => ({ id: r.id, title: r.title, lastPromptAt: r.lastPromptAt })),
            archived: 0,
            deleted: 0,
            errors: [],
        };
        if (dryRun)
            return result;
        const registry = svc(ctx, 'workspaceRegistry');
        for (const row of archiveTargets) {
            try {
                if (typeof registry?.archiveSession === 'function') {
                    await registry.archiveSession(row.id);
                    result.archived += 1;
                    markArchivedAt(row.id);
                }
                else {
                    result.errors.push(`${row.id}: 当前 Harness 未提供 archiveSession`);
                }
            }
            catch (e) {
                result.errors.push(`${row.id}: 归档失败 ${String(e)}`);
            }
        }
        if (result.archived > 0)
            dirIndexAt = 0;
        for (const row of deleteTargets) {
            try {
                const r = await deleteSessionById(row.id, { current: opts.current ?? null });
                if (r.ok)
                    result.deleted += 1;
                else
                    result.errors.push(`${row.id}: ${r.error}`);
            }
            catch (e) {
                result.errors.push(`${row.id}: 删除失败 ${String(e)}`);
            }
        }
        return result;
    }
    registerTool({
        name: 'dsh_session_auto_config',
        description: '查看或修改会话自动策略（自动归档 / 自动删除）。不传参数=只读当前配置；传参数=写回并返回生效值。所有数值都有上限：天数 1-3650，检查间隔 1-1440 分钟',
        parameters: {
            autoArchiveEnabled: { type: 'boolean', description: '开启自动归档（默认 false）' },
            autoArchiveDays: { type: 'number', description: '超过这么多天没提问的会话自动归档（1-3650，默认 7）' },
            autoDeleteEnabled: { type: 'boolean', description: '开启自动删除（默认 false）' },
            autoDeleteDays: { type: 'number', description: '已归档且超过这么多天没提问的会话自动删除（1-3650，默认 7）' },
            autoDeleteSubagents: { type: 'boolean', description: '自动删除时是否也清「已归档的子代理」（默认 false：只清主会话）' },
            checkIntervalMin: { type: 'number', description: '定时检查间隔分钟（1-1440，默认 60）' },
        },
        output: { schema: { type: 'string' }, render: renderText },
        async execute(args) {
            const hasArg = args && typeof args === 'object' && Object.keys(args).length > 0;
            const policy = hasArg ? savePolicy({ ...readPolicy(), ...args }) : readPolicy();
            const lines = [
                '会话自动策略' + (hasArg ? '（已写入）' : ''),
                `  自动归档: ${policy.autoArchiveEnabled ? '开' : '关'}  超过 ${policy.autoArchiveDays} 天`,
                `  自动删除: ${policy.autoDeleteEnabled ? '开' : '关'}  已归档且超过 ${policy.autoDeleteDays} 天${policy.autoDeleteSubagents ? '（含子代理）' : '（不含子代理）'}`,
                `  检查间隔: 每 ${policy.checkIntervalMin} 分钟`,
                `  配置文件: ${policyFile}`,
            ];
            return lines.join('\n');
        },
    });
    registerTool({
        name: 'dsh_session_auto_run',
        description: '立即按当前策略跑一次（默认 dry-run 只报候选，不删不改）。confirm=true 才真正执行归档与删除',
        parameters: {
            confirm: { type: 'boolean', description: 'true=真正执行；不传或 false=只预览' },
        },
        output: { schema: { type: 'string' }, render: renderText },
        async execute(args) {
            const res = await runAutoPolicy({ confirm: args?.confirm === true });
            const out = [
                `自动策略执行（${res.dryRun ? '预览，未改动' : '已执行'}）`,
                `  归档候选 ${res.archiveCandidates.length} 个${res.dryRun ? '' : `，成功 ${res.archived}`}`,
            ];
            for (const c of res.archiveCandidates.slice(0, 20)) {
                out.push(`    [归档] ${c.title ?? '（无标题）'} — ${c.id.slice(0, 12)}…`);
            }
            out.push(`  删除候选 ${res.deleteCandidates.length} 个${res.dryRun ? '' : `，成功 ${res.deleted}`}`);
            for (const c of res.deleteCandidates.slice(0, 20)) {
                out.push(`    [删除] ${c.title ?? '（无标题）'} — ${c.id.slice(0, 12)}…`);
            }
            if (res.errors.length > 0) {
                out.push(`  ⚠ 失败 ${res.errors.length} 条:`);
                for (const e of res.errors.slice(0, 10))
                    out.push('    ' + e);
            }
            return out.join('\n');
        },
    });
    // ═══════ 定时器：包在 ctx.effect 里，插件卸载自动清 ═══════
    ctx.effect(() => {
        let timer = null;
        let stopped = false;
        const tick = async () => {
            if (stopped)
                return;
            try {
                const policy = readPolicy();
                if (!policy.autoArchiveEnabled && !policy.autoDeleteEnabled)
                    return;
                const res = await runAutoPolicy({ confirm: true });
                if (res.archived > 0 || res.deleted > 0 || res.errors.length > 0) {
                    log('info', '[session-console] 自动策略: 归档 %d / 删除 %d / 失败 %d', res.archived, res.deleted, res.errors.length);
                }
            }
            catch (e) {
                log('warn', '[session-console] 自动策略执行失败: %s', String(e));
            }
            // 每轮重新按当前配置排下一次：改 checkIntervalMin 立刻生效，无需重启
            schedule();
        };
        const schedule = () => {
            if (stopped)
                return;
            if (timer !== null)
                clearInterval(timer);
            let ms = DEFAULT_AUTO_POLICY.checkIntervalMin * 60_000;
            try {
                ms = readPolicy().checkIntervalMin * 60_000;
            }
            catch { /* 用默认 */ }
            timer = setInterval(() => { void tick(); }, ms);
            // Node 下别让定时器拖住进程退出
            if (typeof timer?.unref === 'function')
                timer.unref();
        };
        schedule();
        rescheduleAutoPolicy = schedule;
        // 卸载钩子：清定时器（ctx.effect 的回调返回值即 disposer）
        return () => {
            stopped = true;
            if (rescheduleAutoPolicy === schedule)
                rescheduleAutoPolicy = null;
            if (timer !== null) {
                clearInterval(timer);
                timer = null;
            }
        };
    }, 'session-console: auto-policy timer');
    // ═══════ 策略 API（面板可读可写）═══════
    try {
        const webServer = typeof ctx.get === 'function' ? ctx.get('webServer') : undefined;
        const registerPolicyApi = (w) => {
            w.effect(() => w.webServer.register({
                kind: 'prefix',
                path: '/dsh-session-manager/policy',
                handler: async (req, res) => {
                    const send = (code, obj) => {
                        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify(obj));
                    };
                    try {
                        const isRead = req.method === 'GET' || req.method === 'HEAD';
                        if (!isRead && !isTrustedLocal(req)) {
                            return send(403, { ok: false, error: '仅允许本机来源的写操作' });
                        }
                        if (isRead)
                            return send(200, { ok: true, policy: readPolicy() });
                        if (req.method === 'POST') {
                            const body = await readJsonBody(req);
                            if (body && body.run === true) {
                                const result = await runAutoPolicy({
                                    confirm: body.confirm === true,
                                    current: typeof body.current === 'string' ? body.current : null,
                                });
                                return send(200, { ok: true, result });
                            }
                            // 【修复 2026-11-09】原来是 `savePolicy(body)` —— body 只带一个字段时，
                            // 其余字段会被 resolveAutoPolicy 回落成默认值，等于**静默重置用户的其他设置**
                            // （实测：只发 {autoDeleteSubagents:true} 会把 autoDeleteEnabled 打回 false）。
                            // 现在跟工具 dsh_session_auto_config 一致，先与当前策略合并再保存。
                            return send(200, { ok: true, policy: savePolicy({ ...readPolicy(), ...body }) });
                        }
                        return send(405, { ok: false, error: 'method not allowed' });
                    }
                    catch (e) {
                        return send(e instanceof HttpBodyError ? e.status : 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
                    }
                },
            }), 'session-console: policy api');
        };
        const registerOpenFolderApi = (w) => {
            w.effect(() => w.webServer.register({
                kind: 'exact',
                path: '/dsh-session-manager/open-folder',
                handler: async (req, res) => {
                    const send = (code, obj) => {
                        res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify(obj));
                    };
                    try {
                        if (req.method !== 'POST')
                            return send(405, { ok: false, error: 'method not allowed' });
                        if (!isTrustedLocal(req))
                            return send(403, { ok: false, error: '仅允许本机来源的请求' });
                        const body = await readJsonBody(req);
                        const raw = typeof body?.path === 'string' ? body.path.trim() : '';
                        if (!raw || raw.length > 1024 || /[\u0000-\u001f"<>|]/.test(raw)) {
                            return send(400, { ok: false, error: '路径格式不合法' });
                        }
                        const target = resolve(raw);
                        if (!existsSync(target) || !statSync(target).isDirectory()) {
                            return send(404, { ok: false, error: '目录不存在：' + target });
                        }
                        // 立即响应客户端（窗口弹出由 OS 异步完成），并先发送响应头再拉起进程减少网络等待
                        res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
                        res.end(JSON.stringify({ ok: true, path: target }));
                        setImmediate(() => {
                            try {
                                const cmd = process.platform === 'win32' ? process.env.SystemRoot ? process.env.SystemRoot + '\\explorer.exe' : 'explorer.exe' : process.platform === 'darwin' ? 'open' : 'xdg-open';
                                const child = spawn(cmd, [target], { detached: true, stdio: 'ignore', shell: false, windowsHide: false });
                                child.on('error', () => { });
                                child.unref();
                            }
                            catch { /* 已先回复 200，失败静默记录 */ }
                        });
                        return;
                    }
                    catch (e) {
                        return send(e instanceof HttpBodyError ? e.status : 500, { ok: false, error: e instanceof Error ? e.message : String(e) });
                    }
                },
            }), 'session-console: open folder api');
        };
        if (webServer !== undefined && webServer !== null)
            registerOpenFolderApi(ctx);
        else if (typeof ctx.inject === 'function')
            ctx.inject(['webServer'], registerOpenFolderApi);
        if (webServer !== undefined && webServer !== null)
            registerPolicyApi(ctx);
        else if (typeof ctx.inject === 'function')
            ctx.inject(['webServer'], registerPolicyApi);
    }
    catch (e) {
        log('warn', '[session-console] policy API 注册失败: %s', String(e));
    }
}
//# sourceMappingURL=index.js.map