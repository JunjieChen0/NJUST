/**
 * Pure helpers for extracting Cangjie import package prefixes from source text.
 * Used for prompt context (no vscode dependency).
 */
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"

/** `import a.b.*`, `import a.b.{C, d.*}`, `import {a.b.C, d.*}`, each with an optional access modifier. */
const IMPORT_RE =
	/^[ \t]*(?:(?:public|protected|internal|private)[ \t]+)?import[ \t]+(?:([\w.]+(?:\*)?)[ \t]*)?(\{[^}]*\})?/gm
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

/** Package prefixes like `std.io`, `foo.bar` (no trailing dot). */
export function extractCangjieImportPackagePrefixes(source: string): string[] {
	const content = maskCangjieSource(source)
	const packages = [...content.matchAll(IMPORT_RE)].flatMap(([, importPath, braces]) => {
		if (importPath && braces) return [importPath.replace(/\.+$/, "")]
		if (importPath) return packagesOfPath(importPath)
		return (braces?.match(/[\w.]+\*?/g) ?? []).filter((item) => item.includes(".")).flatMap(packagesOfPath)
	})
	const legacy = [...content.matchAll(FROM_IMPORT_RE)].map((match) => match[1]!)
	return [...new Set([...packages, ...legacy])]
}
