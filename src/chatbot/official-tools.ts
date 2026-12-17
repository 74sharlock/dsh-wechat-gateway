/**
 * 官方工具清单：从本机装的 DSH 里现读，不写死工具名。
 *
 * 宿主不向插件暴露「某个工具是谁注册的」，唯一现成的判据是工具包的归属：装在
 * DSH 自己安装目录下的 @deepseek-ai 包算官方。启动时先看 DSH 的版本，版本没变
 * 直接用缓存；变了（或没有缓存）才重新扫一遍官方包，把工具名记下来。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

const DSH_PACKAGE = "@deepseek-ai/dsh";
const SCOPE = "@deepseek-ai";
const CACHE_FILENAME = "official-tools.json";

interface OfficialToolsCache {
  version: string;
  tools: string[];
}

/** DSH 主目录（允许用 DSH_HOME 覆盖，默认 ~/.dsh）。 */
function dshHome(): string {
  const fromEnv = process.env.DSH_HOME?.trim();
  return fromEnv && fromEnv.length > 0 ? fromEnv : join(homedir(), ".dsh");
}

/** 缓存文件位置：跟 bot 数据放同一个目录。 */
function cacheFile(): string {
  return join(dshHome(), "dsh-wechat-gateway-bots", CACHE_FILENAME);
}

/** 向上逐级找 package.json 是 @deepseek-ai/dsh 的那一层。 */
function findPackageRoot(start: string): string | undefined {
  let dir = start;
  for (let i = 0; i < 16; i++) {
    try {
      const pj = join(dir, "package.json");
      if (existsSync(pj)) {
        const parsed = JSON.parse(readFileSync(pj, "utf-8")) as { name?: unknown };
        if (parsed.name === DSH_PACKAGE) return dir;
      }
    } catch {
      /* 这一层读不了就继续往上 */
    }
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** 当前进程里装着的 DSH 安装目录。 */
export function findDshRoot(): string | undefined {
  const entry = process.argv[1];
  if (typeof entry === "string" && entry.length > 0) {
    const fromEntry = findPackageRoot(dirname(entry));
    if (fromEntry !== undefined) return fromEntry;
  }
  return findPackageRoot(process.cwd());
}

/** 读 DSH 版本。 */
function readDshVersion(dshRoot: string): string | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(dshRoot, "package.json"), "utf-8")) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.length > 0 ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

/** 从某一层开始向上找依赖包的 node_modules/<name>。 */
function resolvePackageDir(from: string, name: string): string | undefined {
  let dir = from;
  for (let i = 0; i < 16; i++) {
    const candidate = join(dir, "node_modules", name);
    if (existsSync(join(candidate, "package.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return undefined;
}

/** 官方包所在的目录：DSH 安装目录下的 @deepseek-ai 包，加上 package.json 依赖里列出的。 */
function officialPackageDirs(dshRoot: string): string[] {
  const dirs = new Set<string>();
  const scopeDir = join(dshRoot, "node_modules", SCOPE);
  try {
    for (const entry of readdirSync(scopeDir, { withFileTypes: true })) {
      if (entry.isDirectory()) dirs.add(join(scopeDir, entry.name));
    }
  } catch {
    /* 这个 node_modules 布局没有就用依赖名单兜底 */
  }
  try {
    const parsed = JSON.parse(readFileSync(join(dshRoot, "package.json"), "utf-8")) as {
      dependencies?: Record<string, string>;
    };
    for (const name of Object.keys(parsed.dependencies ?? {})) {
      if (!name.startsWith(`${SCOPE}/`)) continue;
      const found = resolvePackageDir(dshRoot, name);
      if (found !== undefined) dirs.add(found);
    }
  } catch {
    /* 依赖名单读不了就只用目录扫描 */
  }
  return [...dirs];
}

/** name 写成字符串字面量的定义：defineTool({ name: "x" })、new PtcToolRegistry(ctx, { name: "x" })。 */
const LITERAL_NAME_PATTERNS = [
  /defineTool\s*\(\s*\{[^{}]{0,300}?name\s*:\s*(["'])([A-Za-z][A-Za-z0-9_]*)\1/g,
  /(?:PtcToolRegistry|NativeToolRegistry)\s*\(\s*[^)]{0,300}?name\s*:\s*(["'])([A-Za-z][A-Za-z0-9_]*)\1/g,
];

/** name 写成标识符的定义（name: toolName），值要回包里找。 */
const SYMBOL_NAME_PATTERNS = [
  /defineTool\s*\(\s*\{[^{}]{0,300}?name\s*:\s*([A-Za-z_$][\w$]*)/g,
  /(?:PtcToolRegistry|NativeToolRegistry)\s*\(\s*[^)]{0,300}?name\s*:\s*([A-Za-z_$][\w$]*)/g,
];

/** 把 name: <标识符> 里的标识符解析成它声明的字面量。 */
function resolveSymbolNames(symbols: readonly string[], sources: readonly string[]): string[] {
  const found: string[] = [];
  for (const symbol of symbols) {
    const patterns = [
      new RegExp(`(?:const|let|var)\\s+${symbol}\\s*=\\s*(["'])([a-z][A-Za-z0-9_]*)\\1`, "g"),
      new RegExp(`${symbol}\\s*:\\s*z\\.string\\(\\)\\.default\\((["'])([a-z][A-Za-z0-9_]*)\\1\\)`, "g"),
      new RegExp(`${symbol}\\s*=\\s*[^;\\n]{0,160}?\\?\\?\\s*(["'])([a-z][A-Za-z0-9_]*)\\1`, "g"),
    ];
    for (const source of sources) {
      for (const pattern of patterns) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(source)) !== null) found.push(match[2]);
      }
    }
  }
  return found;
}

/** 扫描一个官方包 lib 下所有 js 的工具名。 */
function collectToolNamesFromPackage(pkgDir: string, out: Set<string>): void {
  const sources: string[] = [];
  const stack = [join(pkgDir, "lib")];
  while (stack.length > 0) {
    const dir = stack.pop();
    if (dir === undefined) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(path);
      } else if (entry.name.endsWith(".js")) {
        try {
          sources.push(readFileSync(path, "utf-8"));
        } catch {
          /* 单个文件读不了不影响其它文件 */
        }
      }
    }
  }
  const symbols = new Set<string>();
  for (const source of sources) {
    for (const pattern of LITERAL_NAME_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) out.add(match[2]);
    }
    for (const pattern of SYMBOL_NAME_PATTERNS) {
      pattern.lastIndex = 0;
      let match: RegExpExecArray | null;
      while ((match = pattern.exec(source)) !== null) symbols.add(match[1]);
    }
  }
  for (const name of resolveSymbolNames([...symbols], sources)) out.add(name);
}

/** 扫描 DSH 安装目录下所有官方包，返回排序后的工具名。 */
export function scanOfficialToolNames(dshRoot: string): string[] {
  const names = new Set<string>();
  for (const dir of officialPackageDirs(dshRoot)) collectToolNamesFromPackage(dir, names);
  return [...names].sort();
}

function readCache(path: string): OfficialToolsCache | undefined {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf-8")) as { version?: unknown; tools?: unknown };
    if (typeof parsed.version !== "string" || !Array.isArray(parsed.tools)) return undefined;
    const tools = parsed.tools.filter((name): name is string => typeof name === "string" && name.length > 0);
    if (parsed.version.length === 0 || tools.length === 0) return undefined;
    return { version: parsed.version, tools };
  } catch {
    return undefined;
  }
}

function writeCache(path: string, record: OfficialToolsCache): void {
  try {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(record, null, 2)}\n`, "utf-8");
  } catch {
    /* 写不了缓存就下次再扫 */
  }
}

let memo: ReadonlySet<string> | undefined;

/**
 * 官方工具名集合。按 DSH 版本命中缓存直接返回；版本变了才重扫，扫不出来就
 * 用上一份缓存；全都没有时返回空集合（调用方据此跳过工具白名单）。
 */
export function officialToolNames(): ReadonlySet<string> {
  if (memo !== undefined) return memo;
  const cached = readCache(cacheFile());
  const root = findDshRoot();
  if (root !== undefined) {
    const version = readDshVersion(root);
    if (cached !== undefined && version !== undefined && cached.version === version) {
      memo = new Set(cached.tools);
      return memo;
    }
    const scanned = scanOfficialToolNames(root);
    if (scanned.length > 0) {
      if (version !== undefined) writeCache(cacheFile(), { version, tools: scanned });
      console.log(`[gateway] 已扫描官方工具清单：${scanned.length} 个`);
      memo = new Set(scanned);
      return memo;
    }
  }
  if (cached !== undefined) {
    memo = new Set(cached.tools);
    return memo;
  }
  memo = new Set();
  return memo;
}

/** 给测试用：清掉 memo，下一次重新读缓存/扫描。 */
export function resetOfficialToolNamesForTest(): void {
  memo = undefined;
}
