// 这里用静态导入图 + minimatch 做一次几秒钟的机械核验，不真正打包：从
// server.js 出发，只走相对路径的 ESM 静态 import/export-from/动态 import()
// （bare specifier 一律当 npm 包跳过，不递归进 node_modules），收集所有落在
// src/** 下、真正会被 require 到的文件；再用与 electron-builder 相同的
// "按顺序逐条 pattern 累积 include/exclude"语义重放 package.json 的
// build.files，断言这些文件全部仍在打包范围内。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { minimatch } from 'minimatch';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
const buildFiles = pkg.build?.files;
assert.ok(Array.isArray(buildFiles) && buildFiles.length > 0, 'package.json 的 build.files 必须是非空数组');

const extraResources = pkg.build?.extraResources;
assert.ok(Array.isArray(extraResources) && extraResources.length > 0, 'package.json 的 build.extraResources 必须是非空数组');

// 对每个 extraResources 条目，"from" 目录
// 本身不得是一个 npm 包根——是的话，一次 npm install/ci 就会在它的直接子目录下
// 长出字面名为 "node_modules" 的目录，electron-builder 会把它整棵静默跳过。
//
// 两条判据并存、都要拦截，而不是二选一：
// ① "from 目录下是否存在 package.json"——这是主判据，不随本机磁盘状态漂移：
//   package.json 是随仓库检出（clone/checkout）就存在的文件（不是"git 追踪"这个
//   动作本身在做判断——这里就是普通 fs.existsSync 查工作树，只是工作树里这份
//   文件的存在不依赖有没有跑过 npm install，这一点与 node_modules 不同）。
// ② "from 目录下是否存在 node_modules"——这曾经是这里唯一的判据，单独用时在
//   一次全新 clone / CI checkout（从未跑过 npm ci --ignore-scripts 装 runtime
//   依赖）上这棵目录天然不存在，会让断言在唯一真正会把坑带进发行产物的环境里
//   必然放行、只在开发者本机凑巧手动装过依赖时才生效——但反过来单独留着①也有
//   盲区：万一某个 from 目录下有 node_modules 却没有 package.json（例如把
//   node_modules 手工搬到别处、package.json 留在别的层级），①会看不见。两条都
//   查，任意一条命中就拦截，本机状态漂移只影响②是否命中，不影响①，合起来才是
//   真正不随环境漂移的守卫。
for (const entry of extraResources) {
  if (!entry || typeof entry.from !== 'string') continue;
  const fromDir = path.join(REPO_ROOT, entry.from);
  const packageJsonAtFrom = path.join(fromDir, 'package.json');
  const nodeModulesAtFrom = path.join(fromDir, 'node_modules');
  assert.ok(
    !fs.existsSync(packageJsonAtFrom),
    `build.extraResources 条目 from:"${entry.from}" 的目录下存在 package.json（是一个 npm 包根）——一次 npm install/ci 会在它的直接子目录下长出字面名为 "node_modules" 的目录，electron-builder 的 extraResources 复制会把它整棵静默跳过（app-builder-lib 的 createFilter()：相对 from 的路径恰好等于 "node_modules" 时无条件返回 false，不报错也不警告）。请把 "from" 指向更高一级目录，让 node_modules 变成 "xxx/node_modules" 这样的相对路径（不再字面等于 "node_modules"），再用 filter 精确圈定要复制的子树。`
  );
  assert.ok(
    !fs.existsSync(nodeModulesAtFrom),
    `build.extraResources 条目 from:"${entry.from}" 的目录下已经存在字面名为 "node_modules" 的子目录——即使这里没有 package.json，electron-builder 的 extraResources 复制同样会把它整棵静默跳过（判据同上一条断言，见本文件顶部注释）。请把 "from" 指向更高一级目录。`
  );
}

// 只认这几种可静态识别、不跨越表达式的 import 写法——这份代码库统一走这几种
// 风格（见既有 src/**/*.js 的既有写法），不追求覆盖任意合法 JS 语法，只求对
// 真实用到的写法零漏判。
const FROM_IMPORT_RE = /\b(?:import|export)\b[^;'"]*?\bfrom\s*['"]([^'"]+)['"]/gs;
const BARE_IMPORT_RE = /\bimport\s*['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
const RESOLVABLE_EXT = ['', '.js', '.mjs', '.cjs', '/index.js'];

function extractSpecifiers(source) {
  const specs = new Set();
  for (const re of [FROM_IMPORT_RE, BARE_IMPORT_RE, DYNAMIC_IMPORT_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(source))) specs.add(m[1]);
  }
  return specs;
}

function resolveRelativeImport(fromFile, spec) {
  if (!spec.startsWith('.') && !spec.startsWith('/')) return null; // 裸说明符：npm 包/node:内置，不追踪
  const base = spec.startsWith('/') ? path.join(REPO_ROOT, spec) : path.resolve(path.dirname(fromFile), spec);
  for (const ext of RESOLVABLE_EXT) {
    const candidate = base + ext;
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return candidate;
  }
  return null;
}

// BFS：从 server.js 出发，只在能读成文本的 .js/.mjs/.cjs 文件里继续找 import——
// 二进制/JSON/其它资源文件不含 import 语句，读到即止不再展开。
const entry = path.join(REPO_ROOT, 'server.js');
assert.ok(fs.existsSync(entry), 'server.js 必须存在于仓库根目录');
const visited = new Set([entry]);
const queue = [entry];
const unresolved = [];

while (queue.length) {
  const file = queue.shift();
  let source;
  try {
    source = fs.readFileSync(file, 'utf8');
  } catch {
    continue; // 非文本文件（理论上不会进队列，防御性兜底）
  }
  for (const spec of extractSpecifiers(source)) {
    if (!spec.startsWith('.') && !spec.startsWith('/')) continue;
    const resolved = resolveRelativeImport(file, spec);
    if (!resolved) {
      unresolved.push(`${path.relative(REPO_ROOT, file)} -> ${spec}`);
      continue;
    }
    if (visited.has(resolved)) continue;
    visited.add(resolved);
    if (/\.(js|mjs|cjs)$/.test(resolved)) queue.push(resolved);
  }
}

assert.equal(
  unresolved.length, 0,
  `打包守卫无法解析以下相对 import（新增文件/改名后请检查本探针的解析规则是否需要跟进）：\n${unresolved.join('\n')}`
);

// electron-builder 的 files 语义：按顺序逐条 pattern 累积 include（无 '!'）/
// exclude（'!' 前缀），后面的 pattern 覆盖前面的判断——与 .gitignore 的"后写
// 的规则优先"是同一套心智模型，这里原样重放，不引入第二套语义。
function includedByBuildFiles(relPath, patterns) {
  let included = false;
  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      if (minimatch(relPath, pattern.slice(1), { dot: true })) included = false;
    } else if (minimatch(relPath, pattern, { dot: true })) {
      included = true;
    }
  }
  return included;
}

const srcFilesReached = [...visited]
  .map((abs) => path.relative(REPO_ROOT, abs).split(path.sep).join('/'))
  .filter((rel) => rel.startsWith('src/'));

assert.ok(srcFilesReached.length > 10, `导入图遍历结果异常地少（${srcFilesReached.length} 个 src/** 文件）——探针本身可能没有正确递归，请检查`);

assert.deepEqual(srcFilesReached.filter((rel) => rel.startsWith('src/agent/')), [], '服务端不应再依赖内置助理');

const excludedButReachable = srcFilesReached.filter((rel) => !includedByBuildFiles(rel, buildFiles));

assert.deepEqual(
  excludedButReachable, [],
  `以下 src/** 文件被 server.js 的静态 import 图实际用到，但 package.json 的 build.files 会把它们排除在打包产物之外——electron-builder 出包后 node server.js 会在 listen 之前 ERR_MODULE_NOT_FOUND：\n${excludedButReachable.join('\n')}`
);

console.log(`打包清单守卫：server.js 可达的 ${srcFilesReached.length} 个 src/** 文件全部未被 build.files 排除`);
