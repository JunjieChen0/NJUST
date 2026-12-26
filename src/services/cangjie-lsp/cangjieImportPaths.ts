/**
 * Pure helpers for extracting Cangjie import package prefixes from source text.
 * Used for prompt context (no vscode dependency).
 */
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"

/** `import a.b.*`, `import a.B as C`, `import a.b.{C, d.*}`, `import {a.b.C, d.*}`, each with an optional access modifier. */
const IMPORT_RE =
	/^[ \t]*(?:(?:public|protected|internal|private)[ \t]+)?import[ \t]+(?:([\w.]+(?:\*)?)[ \t]*)?(\{[^}]*\}|as[ \t]+\w+)?/gm
const FROM_IMPORT_RE = /^[ \t]*from[ \t]+([\w.]+)[ \t]+import[ \t]+/gm

const PACKAGE_RE = /^\s*(?:(?:public|protected|internal)\s+)?(?:macro\s+)?package\s+([\w.]+)/m

/** The package a file declares, ignoring comments and strings. */
export function extractCangjiePackageName(content: string): string | undefined {
	return maskCangjieSource(content).match(PACKAGE_RE)?.[1]
}

/** Packages a dotted path may refer to: whether `a.b.c` names a package or a declaration is not visible here. */
function packagesOfPath(importPath: string): string[] {
	if (importPath.endsWith(".*")) return [importPath.slice(0, -2)]
	const lastDot = importPath.lastIndexOf(".")
	if (lastDot === -1) return [importPath]
	const parent = importPath.slice(0, lastDot)
	const isTypeName = /^[A-Z]/.test(importPath.slice(lastDot + 1))
	return isTypeName ? [parent] : [importPath, ...(parent === "std" ? [] : [parent])]
}

/** The items of a group such as `{a.B, c.* , D as E}`; `alias` includes the word `as`. */
function parseImportGroup(braces: string): Array<{ path: string; alias: string }> {
	return [...braces.matchAll(/([\w.]+\*?|\*)(\s+as\s+[\w.*]+)?/g)].map(([, path, alias = ""]) => ({
		path: path!,
		alias,
	}))
}

export interface ImportGroupEdit {
	start: number
	end: number
	text: string
}

/**
 * Changes group imports such as `import a.{B, C}` and `import {a.B, c.D}`. `mapPath` returns the full
 * paths that replace one full path. Items that no longer fit the prefix of their group get a line of their own.
 */
export function rewriteImportGroups(source: string, mapPath: (path: string) => string[]): ImportGroupEdit[] {
	const groups = maskCangjieSource(source).matchAll(
		/^([ \t]*(?:\w+[ \t]+)?import\s+)(?:([\w.]+)\s*\.\s*)?(\{[^}]*\})/gm,
	)
	const edits: ImportGroupEdit[] = []
	for (const { index, 0: whole, 1: lead = "", 2: parent, 3: braces = "" } of groups) {
		// The indentation can be a comment, which is blank here
		const keyword = lead.trimStart()
		const start = index + lead.length - keyword.length
		const prefix = parent ? `${parent}.` : ""
		const before = parseImportGroup(braces).map(({ path, alias }) => ({ path: prefix + path, alias }))
		const after = before.flatMap(({ path, alias }) => mapPath(path).map((mapped) => ({ path: mapped, alias })))
		if (JSON.stringify(after) === JSON.stringify(before)) continue

		const inGroup = after.filter(({ path }) => path.startsWith(prefix))
		const items = inGroup.map(({ path, alias }) => path.slice(prefix.length) + alias).join(", ")
		const lines = [
			...(items ? [`${keyword}${prefix}{${items}}`] : []),
			...after.filter((item) => !inGroup.includes(item)).map(({ path, alias }) => `${keyword}${path}${alias}`),
		]
		edits.push({ start, end: index + whole.length, text: lines.join("\n") })
	}
	return edits
}

/** Every imported path, such as `a.b.*` or `a.B`; `alias` is empty unless it is renamed. */
export function extractCangjieImports(source: string): Array<{ path: string; alias: string }> {
	return [...maskCangjieSource(source).matchAll(IMPORT_RE)].flatMap(([, importPath, rest = ""]) => {
		if (!rest.startsWith("{")) return importPath ? [{ path: importPath, alias: rest }] : []
		const prefix = importPath ? `${importPath.replace(/\.+$/, "")}.` : ""
		return parseImportGroup(rest).map(({ path, alias }) => ({ path: prefix + path, alias }))
	})
}

/** Package prefixes like `std.io`, `foo.bar` (no trailing dot). */
export function extractCangjieImportPackagePrefixes(source: string): string[] {
	const packages = extractCangjieImports(source).flatMap(({ path }) => packagesOfPath(path))
	const legacy = [...maskCangjieSource(source).matchAll(FROM_IMPORT_RE)].map((match) => match[1]!)
	return [...new Set([...packages, ...legacy])]
}
