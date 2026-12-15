/**
 * 客户端 bundle 构建：把 client/ 下的源码打包成宿主唯一加载的 lib/client.js。
 *
 * 为什么需要这一步：宿主通过 exports["./client"] 只加载一个文件，而客户端代码
 * 必须拆成多个源文件才能守住单文件行数上限。于是源码分文件、产物单文件，
 * 打包器用仓库里已装的 esbuild，不引入新依赖。
 *
 * 构建前先做行数体检：任一源文件超过 300 行（非空行）或 400 行（总行）直接失败，
 * 避免「先加进去、等写完发现太长再回头拆」。
 */
import { build } from 'esbuild'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('..', import.meta.url))
const SOURCE_DIR = join(ROOT, 'client')
const ENTRY = join(SOURCE_DIR, 'index.js')
const OUTFILE = join(ROOT, 'lib', 'client.js')

/** 单文件上限：超过 300 非空行即视为需要拆分。 */
const LINE_TARGET = 300
/** 硬上限，任何情况下都不允许超过。 */
const LINE_LIMIT = 400

/** 递归收集源码文件。 */
function collect(dir) {
  const out = []
  for (const name of readdirSync(dir)) {
    const full = join(dir, name)
    if (statSync(full).isDirectory()) out.push(...collect(full))
    else if (name.endsWith('.js')) out.push(full)
  }
  return out
}

/** 行数体检：返回违规文件清单。 */
function checkLineCounts(files) {
  const problems = []
  for (const file of files) {
    const lines = readFileSync(file, 'utf8').split('\n')
    const total = lines.length
    const nonEmpty = lines.filter((line) => line.trim().length > 0).length
    if (nonEmpty > LINE_TARGET || total > LINE_LIMIT) {
      problems.push(`${relative(ROOT, file).split(sep).join('/')}：${nonEmpty} 非空行 / ${total} 行`)
    }
  }
  return problems
}

const sources = collect(SOURCE_DIR)
const problems = checkLineCounts(sources)
if (problems.length > 0) {
  console.error('构建中止：以下源文件超过行数上限，先拆再构建')
  for (const line of problems) console.error('  ' + line)
  process.exit(1)
}

await build({
  entryPoints: [ENTRY],
  outfile: OUTFILE,
  bundle: true,
  // 宿主用 <script> 标签加载 bundle，必须是经典脚本而不是 ESM
  format: 'iife',
  platform: 'browser',
  target: ['es2020'],
  legalComments: 'none',
  // 中文原样输出：默认会把非 ASCII 转成 \uXXXX，产物既不可读、也无谓变大
  charset: 'utf8',
  // 产物要脱注释：走发布包的代码不该把源码里的解释文字一起发出去。
  // 只开空白/语法压缩、不动标识符，出错时栈里还能认出函数名。
  minifyWhitespace: true,
  minifySyntax: true,
  logLevel: 'warning',
})

const bytes = statSync(OUTFILE).size
console.log(`client bundle 已生成：lib/client.js（${bytes} 字节，源码 ${sources.length} 个文件，行数体检通过）`)
