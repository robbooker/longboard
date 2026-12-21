// Import graph reader for the Trading Desk wall (scripts/desk-wall/check.mjs) and for
// lib/__tests__/chatAppsImportGraph.test.ts. No dependencies beyond the TypeScript compiler that
// is already in node_modules: it parses each file and resolves each import the way the app's
// tsconfig.json does (the "@/..." alias, re-exports, type-only imports, literal dynamic imports).
//
// Every import target becomes one of:
//   "lib/foo.ts"        a file in this repo (path from the repo root, forward slashes)
//   "pkg:stripe"        an npm package (the package name, whatever sub-path was imported)
//   "node:crypto"       a Node built-in (always written with the node: prefix)
// An import the reader cannot follow is returned with target null and a `problem`:
//   "computed"          import(someVariable) or require(someVariable)
//   "unresolved"        a relative or "@/..." import that points at no file
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { builtinModules, createRequire } from "node:module";
import path from "node:path";

const ts = createRequire(import.meta.url)("typescript");

const CODE_FILE = /\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/;
const BUILTINS = new Set(builtinModules);

const posix = (p) => p.split(path.sep).join("/");

/** "@scope/name/sub" -> "@scope/name"; "name/sub" -> "name". */
export function packageName(spec) {
  const parts = spec.split("/");
  return spec.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
}

/** A tiny glob: "**" crosses folders, "*" stays inside one name. Case-sensitive. */
export function globToRegExp(glob) {
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*" && glob[i + 1] === "*") {
      out += ".*";
      i++;
      if (glob[i + 1] === "/") i++;
    } else if (c === "*") out += "[^/]*";
    else out += c.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
  }
  return new RegExp(`^${out}$`);
}

export function matcher(globs) {
  const res = (globs ?? []).map(globToRegExp);
  return (id) => res.some((re) => re.test(id));
}

function typeOnlyNamed(bindings) {
  return !!bindings && bindings.elements.length > 0 && bindings.elements.every((el) => el.isTypeOnly);
}

/** Every import in one source file: { spec, typeOnly, how, line } (spec null when computed). */
export function readImports(fileName, text) {
  const kind = /\.tsx$/.test(fileName) ? ts.ScriptKind.TSX : /\.(jsx|js|mjs|cjs)$/.test(fileName) ? ts.ScriptKind.JSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, false, kind);
  const found = [];
  const add = (node, spec, typeOnly, how) =>
    found.push({ spec, typeOnly, how, line: source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1 });
  const literal = (node) => (node && (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) ? node.text : null);

  const visit = (node) => {
    if (ts.isImportDeclaration(node)) {
      const clause = node.importClause;
      const typeOnly =
        !!clause &&
        (clause.isTypeOnly ||
          (!clause.name && !!clause.namedBindings && ts.isNamedImports(clause.namedBindings) && typeOnlyNamed(clause.namedBindings)));
      add(node, literal(node.moduleSpecifier), typeOnly, "import");
    } else if (ts.isExportDeclaration(node) && node.moduleSpecifier) {
      const typeOnly =
        node.isTypeOnly || (!!node.exportClause && ts.isNamedExports(node.exportClause) && typeOnlyNamed(node.exportClause));
      add(node, literal(node.moduleSpecifier), typeOnly, "re-export");
    } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference)) {
      add(node, literal(node.moduleReference.expression), node.isTypeOnly, "import");
    } else if (ts.isImportTypeNode(node)) {
      // typeof import("x") / import("x").Thing in a type position: never loaded at run time.
      const arg = node.argument;
      add(node, ts.isLiteralTypeNode(arg) ? literal(arg.literal) : null, true, "import");
    } else if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === "require" && node.arguments.length === 1;
      if (isImport || isRequire) add(node, literal(node.arguments[0]), false, isImport ? "dynamic import" : "require");
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

function loadCompilerOptions(root) {
  const fallback = { allowJs: true, jsx: ts.JsxEmit.Preserve, module: ts.ModuleKind.ESNext, moduleResolution: ts.ModuleResolutionKind.Bundler };
  const configPath = path.join(root, "tsconfig.json");
  if (!existsSync(configPath)) return fallback;
  const read = ts.readConfigFile(configPath, ts.sys.readFile);
  if (read.error) return fallback;
  // readDirectory returns nothing: only the options are wanted, not the project's file list.
  const host = { ...ts.sys, readDirectory: () => [] };
  return ts.parseJsonConfigFileContent(read.config, host, root).options;
}

/**
 * The import graph of the repo at `root`. Files are read and resolved on first use and remembered.
 *   graph.imports(file)                 -> [{ target, typeOnly, how, line, spec, problem? }]
 *   graph.files(scan, ignore)           -> the code files under the scan folders
 *   graph.reach(start, { runtimeOnly }) -> Map of everything reached -> the id that led there
 *   graph.chain(reached, target)        -> the path from the start to target, as a list of ids
 */
export function createGraph(root) {
  root = path.resolve(root);
  const options = loadCompilerOptions(root);
  const cache = ts.createModuleResolutionCache(root, (name) => name, options);
  const aliases = Object.entries(options.paths ?? {})
    .filter(([pattern]) => pattern.endsWith("/*"))
    .map(([pattern, targets]) => ({ prefix: pattern.slice(0, -1), targets: targets.map((t) => t.replace(/\*$/, "")) }));
  const base = options.pathsBasePath ?? options.baseUrl ?? root;
  const importCache = new Map();
  const bareCache = new Map();

  const isLocalSpec = (spec) => spec.startsWith(".") || spec.startsWith("/") || aliases.some((a) => spec.startsWith(a.prefix));
  const inRepo = (abs) => {
    const rel = path.relative(root, abs);
    return !rel.startsWith("..") && !path.isAbsolute(rel) && !posix(rel).split("/").includes("node_modules");
  };

  /** A file that is not code (a stylesheet, an image, JSON read some other way) still counts as a file. */
  function assetOnDisk(spec, fromAbs) {
    const clean = spec.replace(/[?#].*$/, "");
    const candidates = [];
    if (clean.startsWith(".")) candidates.push(path.resolve(path.dirname(fromAbs), clean));
    for (const alias of aliases) {
      if (!clean.startsWith(alias.prefix)) continue;
      for (const target of alias.targets) candidates.push(path.resolve(base, target, clean.slice(alias.prefix.length)));
    }
    return candidates.find((p) => inRepo(p) && existsSync(p) && statSync(p).isFile()) ?? null;
  }

  function resolve(spec, fromAbs) {
    const bare = spec.replace(/^node:/, "");
    if (spec.startsWith("node:") || BUILTINS.has(bare) || BUILTINS.has(bare.split("/")[0])) return { target: `node:${bare}` };
    const local = isLocalSpec(spec);
    if (!local && bareCache.has(spec)) return bareCache.get(spec);
    const hit = ts.resolveModuleName(spec, fromAbs, options, ts.sys, cache).resolvedModule;
    let result;
    if (hit && inRepo(hit.resolvedFileName)) result = { target: posix(path.relative(root, hit.resolvedFileName)) };
    else if (hit || !local) result = { target: `pkg:${packageName(spec)}` };
    else {
      const asset = assetOnDisk(spec, fromAbs);
      result = asset ? { target: posix(path.relative(root, asset)) } : { target: null, problem: "unresolved" };
    }
    if (!local) bareCache.set(spec, result);
    return result;
  }

  function imports(file) {
    if (importCache.has(file)) return importCache.get(file);
    const abs = path.join(root, file);
    let list = [];
    if (CODE_FILE.test(file) && !file.endsWith(".d.ts") && existsSync(abs)) {
      list = readImports(abs, readFileSync(abs, "utf8")).map((found) => {
        if (found.spec === null) return { ...found, target: null, problem: "computed" };
        return { ...found, ...resolve(found.spec, abs) };
      });
    }
    importCache.set(file, list);
    return list;
  }

  function files(scan, ignore = []) {
    const ignored = matcher(ignore);
    const out = [];
    const walk = (rel) => {
      const abs = path.join(root, rel);
      if (!existsSync(abs)) return;
      if (statSync(abs).isDirectory()) {
        for (const name of readdirSync(abs).sort()) {
          if (name === "node_modules" || name.startsWith(".")) continue;
          walk(`${rel}/${name}`);
        }
      } else if (CODE_FILE.test(rel) && !rel.endsWith(".d.ts") && !ignored(rel)) out.push(rel);
    };
    for (const entry of scan) walk(entry.replace(/\/+$/, ""));
    return out;
  }

  /** Breadth-first, so the chain to anything reached is a shortest one. `skip` files are not entered. */
  function reach(start, { runtimeOnly = false, skip = () => false } = {}) {
    const cameFrom = new Map([[start, null]]);
    const queue = [start];
    for (let i = 0; i < queue.length; i++) {
      for (const found of imports(queue[i])) {
        if (!found.target || (runtimeOnly && found.typeOnly) || cameFrom.has(found.target)) continue;
        cameFrom.set(found.target, queue[i]);
        if (!found.target.startsWith("pkg:") && !found.target.startsWith("node:") && !skip(found.target)) queue.push(found.target);
      }
    }
    return cameFrom;
  }

  function chain(cameFrom, target) {
    const out = [];
    for (let at = target; at != null; at = cameFrom.get(at)) out.unshift(at);
    return out;
  }

  return { root, imports, files, reach, chain };
}
