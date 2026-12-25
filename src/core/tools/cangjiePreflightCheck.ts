import { STDLIB_CRITICAL_SIGNATURES, parseCjpmToml } from "../prompts/sections/cangjie-context"
import * as path from "path"
import { findNearestCjpmRoot } from "../verification/projectRoot"
import { logger } from "../../shared/logger"
import {
	extractCangjieImportPackagePrefixes,
	extractCangjiePackageName,
} from "../../services/cangjie-lsp/cangjieImportPaths"
import { maskCangjieSource } from "../../services/tree-sitter/cangjieSourceScanner"

/**
 * Pre-built set of std.* module keys that have detailed parameter-level signatures
 * in STDLIB_CRITICAL_SIGNATURES. Modules in this set are exempt from search gate warnings.
 */
export const CRITICAL_SIGNATURE_MODULES: ReadonlySet<string> = new Set(Object.keys(STDLIB_CRITICAL_SIGNATURES))

export interface PreflightResult {
	pass: boolean
	warnings: string[]
	errors: string[]
}

/**
 * Known std.* top-level modules in Cangjie stdlib.
 * Used for import path validation and search gate filtering.
 */
export const KNOWN_STD_MODULES = new Set([
	"std.argopt",
	"std.ast",
	"std.binary",
	"std.collection",
	"std.console",
	"std.convert",
	"std.core",
	"std.crypto",
	"std.database",
	"std.deriving",
	"std.env",
	"std.fs",
	"std.io",
	"std.math",
	"std.net",
	"std.objectpool",
	"std.overflow",
	"std.posix",
	"std.process",
	"std.random",
	"std.ref",
	"std.reflect",
	"std.regex",
	"std.runtime",
	"std.sort",
	"std.sync",
	"std.time",
	"std.unicode",
	"std.unittest",
])

/**
 * Basic modules that are too common / trivial to trigger search gate warnings.
 */
export const SEARCH_GATE_EXEMPT_MODULES = new Set(["std.core", "std.console"])

/**
 * Infer the expected `package` declaration from a file's relative path within a cjpm project.
 * For `src/foo/bar/baz.cj`, the expected package is `rootPackageName.foo.bar`.
 * For `src/main.cj` or `src/lib.cj`, the expected package is `rootPackageName` (from cjpm.toml).
 */
export function inferPackageFromPath(relPath: string, _cwd: string, rootPackageName?: string): string | null {
	const normalized = relPath.replace(/\\/g, "/")
	const afterSrc = normalized.match(/(?:^|\/)src\/(.*)$/)?.[1]
	if (afterSrc === undefined) return null

	const parts = afterSrc.split("/")
	if (parts.length <= 1) {
		return rootPackageName ?? null
	}
	// Nested packages retain the cjpm root package prefix.
	return [rootPackageName, ...parts.slice(0, -1)].filter(Boolean).join(".")
}

/**
 * Extract std.* top-level module names from import statements in Cangjie source code.
 */
export function extractStdImports(content: string): string[] {
	const modules = extractCangjieImportPackagePrefixes(content)
		.filter((imp) => imp.startsWith("std."))
		.map((imp) => imp.split(".").slice(0, 2).join("."))
	return [...new Set(modules)]
}

/** The declarations directly inside a struct: `source` starts at its `{`, nested bodies are left out. */
function structMemberText(source: string): string {
	let depth = 0
	let members = ""
	for (const char of source) {
		if (char === "}" && --depth === 0) break
		if (depth === 1) members += char
		if (char === "{") depth++
	}
	return members
}

/** Whether a struct holds itself by value; `?Name`, `Array<Name>` and static members are allowed. */
function containsItself(name: string, body: string): boolean {
	const field = new RegExp(`(\\bstatic\\b[^\\n;]*?)?\\b(?:let|var)\\s+\\w+\\s*:\\s*${name}\\b(?!\\?)`, "g")
	return [...structMemberText(body).matchAll(field)].some((match) => !match[1])
}

/**
 * Lightweight pre-write checks for `.cj` files. All checks are O(1) regex-based
 * (no compiler invocation). Errors block the write; warnings are appended to tool_result.
 * Note: All error/warning strings below are agent-facing (embedded in tool_result sent to the AI),
 * intentionally kept in Chinese as the Cangjie LLM responds better to Chinese technical feedback.
 */
export function cangjiePreflightCheck(
	content: string,
	targetRelPath: string,
	cwd: string,
	rootPackageName?: string,
): PreflightResult {
	const warnings: string[] = []
	const errors: string[] = []
	const code = maskCangjieSource(content)

	// 1. package declaration vs target path consistency
	const declaredPackage = extractCangjiePackageName(content)
	if (declaredPackage) {
		const expected = inferPackageFromPath(targetRelPath, cwd, rootPackageName)
		if (expected && declaredPackage !== expected) {
			errors.push(
				`package 声明 "${declaredPackage}" 与目标路径推断的 "${expected}" 不一致。` +
					`仓颉要求 package 声明与 src/ 下目录结构严格对应。`,
			)
		}
	}

	// 2. main() signature validation
	const mainMatch = code.match(/^(?:func[ \t]+)?main\s*\(([^)]*)\)\s*(?::\s*(\w+))?/m)
	if (mainMatch) {
		const parameters = mainMatch[1]!.trim()
		const returnType = mainMatch[2]
		const validParameters = parameters.length === 0 || /^\w+\s*:\s*Array\s*<\s*String\s*>$/.test(parameters)
		const validReturnTypes = /^(?:Unit|U?Int(?:8|16|32|64|Native))$/
		if (!validParameters) {
			errors.push(
				`main() parameters must be empty or a single Array<String> parameter; received "${parameters}".`,
			)
		}
		if (returnType && !validReturnTypes.test(returnType)) {
			errors.push(`main() return type must be Unit or an integer type; received "${returnType}".`)
		}
	}

	// 3. struct self-reference check (value types cannot be recursive)
	for (const struct of code.matchAll(/\bstruct\s+(\w+)[^{]*/g)) {
		const name = struct[1]!
		if (containsItself(name, code.slice(struct.index + struct[0].length))) {
			errors.push(`struct ${name} 不能直接自引用（值类型无限递归）。改用 class 或 ?${name}（Option）包装。`)
		}
	}

	// 4. import path basic validation
	for (const topModule of extractStdImports(content)) {
		if (!KNOWN_STD_MODULES.has(topModule)) {
			warnings.push(`标准库中没有模块 "${topModule}"，请核对 import 路径（HTTP、JSON、日志等在 stdx 中）。`)
		}
	}

	return { pass: errors.length === 0, warnings, errors }
}

/**
 * Build a search gate warning for .cj files that use std.* modules
 * not previously searched via search_files in the current session.
 * Note: The returned warning is agent-facing (embedded in tool_result sent to the AI),
 * intentionally kept in Chinese.
 */
export function buildSearchGateWarning(
	content: string,
	searchHistory: ReadonlySet<string>,
	criticalSignatureModules: ReadonlySet<string>,
): string | null {
	const usedModules = extractStdImports(content)
	const unsearched = usedModules.filter(
		(m) => !searchHistory.has(m) && !criticalSignatureModules.has(m) && !SEARCH_GATE_EXEMPT_MODULES.has(m),
	)

	if (unsearched.length === 0) return null

	return (
		`\n\n<cangjie_search_gate>\n` +
		`警告：代码使用了以下标准库模块但本轮未通过 search_files 查询过其 API 签名：\n` +
		unsearched.map((m) => `- ${m}`).join("\n") +
		`\n` +
		`建议在下次修改前用 search_files(path=CangjieCorpus路径, semantic_query="...") 确认 API 签名，避免参数类型或方法名错误。\n` +
		`</cangjie_search_gate>`
	)
}

/**
 * Extract std module names mentioned in a search_files query
 * (from regex pattern or semantic_query text).
 */
export function extractStdModulesFromQuery(regex?: string, semanticQuery?: string): string[] {
	const result = new Set<string>()
	const combined = `${regex ?? ""} ${semanticQuery ?? ""}`
	const re = /\bstd\.(\w+)/g
	let m: RegExpExecArray | null
	while ((m = re.exec(combined)) !== null) {
		result.add(`std.${m[1]}`)
	}
	return [...result]
}

/**
 * Resolve the root package name from cjpm.toml. Returns undefined on failure
 * or if not a cjpm project. Result is cheap to call (parseCjpmToml uses mtime-based cache).
 */
export async function resolveRootPackageName(cwd: string): Promise<string | undefined> {
	try {
		const info = await parseCjpmToml(cwd)
		return info?.name || undefined
	} catch (error) {
		logger.debug("CangjiePreflight", "Cannot resolve root package name", error)
		return undefined
	}
}

/** Local dependencies and workspace members have their own package/source layout. */
export async function resolvePreflightProject(cwd: string, target: string) {
	const absolute = path.resolve(cwd, target)
	const projectRoot = (await findNearestCjpmRoot(path.dirname(absolute))) ?? cwd
	return {
		cwd: projectRoot,
		path: path.relative(projectRoot, absolute),
		rootPackageName: await resolveRootPackageName(projectRoot),
	}
}
