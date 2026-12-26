/**
 * Cangjie (.cj) source code parser that extracts definitions without tree-sitter.
 *
 * Two strategies are available:
 *  1. Regex-based heuristic parser (fast, no external dependency)
 *  2. `cjc --dump-ast` integration (optional, requires the Cangjie SDK)
 *
 * The regex parser is always used as the primary parser for
 * `parseSourceCodeDefinitionsForFile` (folded context).
 * The cjc-based parser is attempted first when configured; the regex
 * parser serves as the fallback.
 */

import * as vscode from "vscode"
import { execFile } from "child_process"
import { logger } from "../../shared/logger"
import { promisify } from "util"
import * as path from "path"
import * as fs from "fs"
import { QueryCapture } from "web-tree-sitter"
import { Package } from "../../shared/package"
import { findNameColumn } from "../cangjie-lsp/nameColumn"
import { maskCangjieSource } from "./cangjieSourceScanner"

const execFileAsync = promisify(execFile)

// ─── MockNode / MockCapture (same pattern as markdownParser.ts) ───

interface MockNode {
	startPosition: { row: number }
	endPosition: { row: number }
	text: string
	parent?: MockNode
}

interface MockCapture {
	node: MockNode
	name: string
	patternIndex: number
}

// ─── Definition types we look for ───

export type CangjieDefKind =
	| "class"
	| "struct"
	| "interface"
	| "enum"
	| "func"
	| "extend"
	| "type_alias"
	| "var"
	| "let"
	| "main"
	| "macro"
	| "package"
	| "import"
	| "prop"
	| "init"
	| "operator"
	| "enum_case"

export interface CangjieDef {
	kind: CangjieDefKind
	name: string
	startLine: number // 0-based
	endLine: number // 0-based
	signature?: string
}

export type CangjieSymbolVisibility = "public" | "internal" | "protected" | "private"

export interface CangjieDeclarationMeta {
	visibility: CangjieSymbolVisibility
	modifiers: string[]
	/** Generic parameter list including angle brackets, e.g. `<T, U>` */
	typeParams?: string
}

const LEADING_DECL_MODIFIER_RE =
	/^(public|protected|private|internal|open|abstract|sealed|override|redef|static|mut|const|unsafe|foreign|operator)\s+/

function scanCangjieTextStateUpTo(
	s: string,
	endExclusive: number,
): {
	inString: boolean
	inChar: boolean
	inLineComment: boolean
	inBlock: number
} {
	let inString = false
	let inChar = false
	let inLineComment = false
	let inBlock = 0 // Counter for nested /* */
	let i = 0
	while (i < endExclusive && i < s.length) {
		const ch = s[i]
		const next = i + 1 < s.length ? s[i + 1] : ""

		if (inLineComment) {
			if (ch === "\n") inLineComment = false
			i++
			continue
		}
		if (inBlock > 0) {
			if (ch === "*" && next === "/") {
				inBlock--
				i += 2
				continue
			}
			i++
			continue
		}
		if (inString) {
			if (ch === "\\") {
				// Skip known escape sequences (\", \\, \n, \t, \r, \uXXXX).
				// Unknown escapes (\z etc.) are treated as literal backslash + char;
				// they won't cause index out of bounds due to the i+=2 guard.
				i += 2
				continue
			}
			if (ch === '"') inString = false
			i++
			continue
		}
		if (inChar) {
			if (ch === "\\") {
				i += 2
				continue
			}
			if (ch === "'") inChar = false
			i++
			continue
		}

		if (ch === "/" && next === "/") {
			inLineComment = true
			i += 2
			continue
		}
		if (ch === "/" && next === "*") {
			inBlock++
			i += 2
			continue
		}
		if (ch === '"') {
			inString = true
			i++
			continue
		}
		if (ch === "'") {
			inChar = true
			i++
			continue
		}
		i++
	}
	return { inString, inChar, inLineComment, inBlock }
}

/**
 * From `s[openIdx] === '<'`, find the matching `>` index (inclusive) with nesting,
 * ignoring `<`/`>` inside line comments, block comments, `"`, and `'`.
 * `openIdx` may be mid-string: if that `<` lies inside a string or comment, returns `-1`.
 */
export function findClosingAngleBracketIndex(s: string, openIdx: number): number {
	if (openIdx < 0 || openIdx >= s.length || s[openIdx] !== "<") return -1

	const prefix = scanCangjieTextStateUpTo(s, openIdx)
	if (prefix.inString || prefix.inChar || prefix.inLineComment || prefix.inBlock) return -1

	let depth = 0
	let i = openIdx
	let inString = false
	let inChar = false
	let inLineComment = false
	let inBlock = 0 // Counter for nested /* */ comments

	while (i < s.length) {
		const ch = s[i]
		const next = i + 1 < s.length ? s[i + 1] : ""

		if (inLineComment) {
			if (ch === "\n") inLineComment = false
			i++
			continue
		}
		if (inBlock) {
			if (ch === "*" && next === "/") {
				inBlock--
				i += 2
				continue
			}
			i++
			continue
		}
		if (inString) {
			if (ch === "\\") {
				i += 2
				continue
			}
			if (ch === '"') inString = false
			i++
			continue
		}
		if (inChar) {
			if (ch === "\\") {
				i += 2
				continue
			}
			if (ch === "'") inChar = false
			i++
			continue
		}

		if (ch === "/" && next === "/") {
			inLineComment = true
			i += 2
			continue
		}
		if (ch === "/" && next === "*") {
			inBlock++
			i += 2
			continue
		}
		if (ch === '"') {
			inString = true
			i++
			continue
		}
		if (ch === "'") {
			inChar = true
			i++
			continue
		}

		// `->`, `=>` and `<:` are not brackets.
		if (((ch === "-" || ch === "=") && next === ">") || (ch === "<" && next === ":")) {
			i += 2
			continue
		}
		if (ch === "<") {
			depth++
			i++
			continue
		}
		if (ch === ">") {
			depth--
			if (depth === 0) return i
			i++
			continue
		}
		i++
	}
	return -1
}

/** Remove annotations before a declaration on the same line, such as `@Test` or `@TestCase[x in [1, 2]]`. */
function withoutAnnotations(maskedLine: string): string {
	let rest = maskedLine
	for (;;) {
		let end = rest.match(/^\s*@!?\w+/)?.[0].length
		if (end === undefined) return rest
		if (rest[end] === "[") {
			let depth = 0
			do {
				if (rest[end] === "[") depth++
				else if (rest[end] === "]") depth--
				end++
			} while (depth > 0 && end < rest.length)
		}
		rest = rest.slice(end)
	}
}

interface MaskedLines {
	/** Without comments and literals */
	code: string[]
	/** Without comments only */
	text: string[]
}

const maskedLinesCache = new WeakMap<string[], MaskedLines>()

/** The lines of a whole file, as a comment or string can start long before the line of a declaration. */
function getMaskedLines(lines: string[]): MaskedLines {
	const cached = maskedLinesCache.get(lines)
	if (cached) return cached
	const source = lines.join("\n")
	const masked = {
		code: maskCangjieSource(source).split("\n"),
		text: maskCangjieSource(source, { keepLiterals: true }).split("\n"),
	}
	maskedLinesCache.set(lines, masked)
	return masked
}

/**
 * Parse leading visibility / modifiers on the declaration start line, and `<...>` after `name`
 * using up to {@link SIGNATURE_SCAN_MAX_LINES_TYPE} lines (multi-line generic bounds; string/comment-safe).
 */
export function extractCangjieDeclarationMeta(
	lines: string[],
	startLine: number,
	name: string,
): CangjieDeclarationMeta {
	const { code } = getMaskedLines(lines)
	const line = code[startLine] ?? ""
	const modifiers: string[] = []
	let visibility: CangjieSymbolVisibility = "internal"
	let s = withoutAnnotations(line).trimStart()
	for (;;) {
		const m = s.match(LEADING_DECL_MODIFIER_RE)
		if (!m) break
		const w = m[1]!
		if (w === "public" || w === "protected" || w === "private" || w === "internal") {
			visibility = w
		} else {
			modifiers.push(w)
		}
		s = s.slice(m[0].length)
	}

	let typeParams: string | undefined
	const nameIdx = findNameColumn(line, name)
	if (nameIdx >= 0) {
		const lastLine = Math.min(startLine + SIGNATURE_SCAN_MAX_LINES_TYPE - 1, lines.length - 1)
		const buffer = code.slice(startLine, lastLine + 1).join("\n")
		let pos = nameIdx + name.length
		if (buffer[pos] === "`") pos++
		while (pos < buffer.length && /\s/.test(buffer[pos]!)) pos++
		if (buffer[pos] === "<" && buffer[pos + 1] !== ":") {
			const close = findClosingAngleBracketIndex(buffer, pos)
			if (close >= 0) typeParams = buffer.slice(pos, close + 1)
		}
	}

	return { visibility, modifiers, typeParams }
}

// ─── Regex-based heuristic parser ───

const MODIFIERS = `(?:(?:public|protected|private|internal|open|abstract|sealed|override|redef|static|mut|const|unsafe|foreign|operator)\\s+)*`
const NAME = "`?(\\w+)`?"
const declaration = (rest: string) => new RegExp(`^\\s*${MODIFIERS}${rest}`)

const DEF_PATTERNS: { kind: CangjieDefKind; re: RegExp }[] = [
	{ kind: "package", re: declaration("(?:macro\\s+)?package\\s+(\\S+)") },
	{ kind: "import", re: declaration("import\\s+(\\S+)") },
	{ kind: "class", re: declaration(`class\\s+${NAME}`) },
	{ kind: "struct", re: declaration(`struct\\s+${NAME}`) },
	{ kind: "interface", re: declaration(`interface\\s+${NAME}`) },
	{ kind: "enum", re: declaration(`enum\\s+${NAME}`) },
	{ kind: "operator", re: declaration("operator\\s+func\\s+(\\(\\)|[^\\s(<]+|<[<=]?)") },
	{ kind: "func", re: declaration(`func\\s+${NAME}`) },
	{ kind: "macro", re: declaration(`macro\\s+${NAME}`) },
	{ kind: "init", re: declaration("~?init\\s*\\(") },
	{ kind: "prop", re: declaration(`prop\\s+${NAME}`) },
	{ kind: "extend", re: declaration("extend(?:\\s*<[^>]*>)?\\s+([\\w.]+)") },
	{ kind: "type_alias", re: declaration(`type\\s+${NAME}\\s*(?:<[^=]*>)?\\s*=`) },
	{ kind: "var", re: declaration(`var\\s+${NAME}`) },
	{ kind: "let", re: declaration(`let\\s+${NAME}`) },
	{ kind: "let", re: declaration(`const\\s+${NAME}\\s*[:=]`) },
	{ kind: "main", re: /^\s*main\s*\(/ },
]

const BLOCK_KINDS: ReadonlySet<CangjieDefKind> = new Set([
	"class",
	"struct",
	"interface",
	"enum",
	"func",
	"extend",
	"main",
	"macro",
	"init",
	"prop",
	"operator",
])

function matchDefinition(maskedLine: string): { kind: CangjieDefKind; name: string } | undefined {
	const line = withoutAnnotations(maskedLine)
	for (const { kind, re } of DEF_PATTERNS) {
		const match = line.match(re)
		if (match) return { kind, name: match[1] ?? kind }
	}
	return undefined
}

/** Line of the `}` that matches the first `{` from the given position; `maskedLines` has no strings or comments. */
function findClosingBrace(maskedLines: string[], openLine: number, openColumn = 0): number {
	let depth = 0
	for (let i = openLine; i < maskedLines.length; i++) {
		for (const ch of i === openLine ? maskedLines[i]!.slice(openColumn) : maskedLines[i]!) {
			if (ch === "{") depth++
			else if (ch === "}" && --depth === 0) return i
		}
	}
	// Unfinished code: treat the file end as the boundary.
	logger.debug("CangjieParser", `Unmatched { at line ${openLine}`)
	return Math.max(openLine, maskedLines.length - 1)
}

/** Whether a declaration goes on after blank lines, which comments in its header leave behind. */
function continuesAfterBlankLines(maskedLines: string[], blankLine: number): boolean {
	let next = blankLine + 1
	while (maskedLines[next]?.trim() === "") next++
	return /^\s*(?:\{|<:|&|where\b)/.test(maskedLines[next] ?? "")
}

/** Last line of a declaration: its closing brace, or the end of its header when it has no body. */
function findDeclarationEnd(maskedLines: string[], startLine: number): number {
	let parenDepth = 0
	let lastHeaderLine = startLine
	for (let i = startLine; i < maskedLines.length; i++) {
		const text = maskedLines[i]!.trim()
		if (i > startLine && parenDepth <= 0) {
			// Members of an interface and abstract or foreign functions have no body.
			if (text === "" && continuesAfterBlankLines(maskedLines, i)) continue
			if (text === "" || text.startsWith("}") || text.startsWith("@") || matchDefinition(text)) break
		}
		for (const [column, ch] of [...maskedLines[i]!].entries()) {
			if (ch === "(" || ch === "[") parenDepth++
			else if (ch === ")" || ch === "]") parenDepth--
			else if (ch === "{" && parenDepth <= 0) return findClosingBrace(maskedLines, i, column)
		}
		if (text !== "") lastHeaderLine = i
	}
	return lastHeaderLine
}

/** Constructors of an enum, as in `| Red | Green(Int64)`; they come before its other members. */
function findEnumCases(maskedLines: string[], startLine: number, endLine: number): CangjieDef[] {
	const cases: CangjieDef[] = []
	let braceDepth = 0
	let parenDepth = 0
	for (let i = startLine; i <= endLine; i++) {
		if (braceDepth === 1 && parenDepth === 0 && matchDefinition(maskedLines[i]!)) break
		let constructors = ""
		for (const ch of maskedLines[i]!) {
			if (ch === "}") braceDepth--
			else if (ch === ")") parenDepth--
			else if (ch === "(") parenDepth++
			else if (braceDepth === 1 && parenDepth === 0) constructors += ch
			if (ch === "{") braceDepth++
		}
		for (const part of constructors.split("|")) {
			const name = part.trim().match(/^`?([A-Za-z_]\w*)`?$/)?.[1]
			if (name) cases.push({ kind: "enum_case", name, startLine: i, endLine: i })
		}
	}
	return cases
}

/** Fast pattern-based parser. Returns the definitions found in the source, in line order. */
export function parseCangjieDefinitions(content: string): CangjieDef[] {
	const lines = maskCangjieSource(content).split("\n")
	return lines.flatMap((line, startLine) => {
		const match = matchDefinition(line)
		if (!match) return []
		const { kind, name } = match
		let endLine = startLine
		if (BLOCK_KINDS.has(kind)) endLine = findDeclarationEnd(lines, startLine)
		// A lambda or block as the initial value
		else if ((kind === "var" || kind === "let") && line.includes("{")) endLine = findClosingBrace(lines, startLine)

		const def: CangjieDef = { kind, name, startLine, endLine }
		return kind === "enum" ? [def, ...findEnumCases(lines, startLine, endLine)] : [def]
	})
}

/** Max lines to scan for a multi-line signature ending at `{` (func / macro / main). */
export const SIGNATURE_SCAN_MAX_LINES_FUNC = 12
/** Max lines for class / struct / interface / enum / extend / type_alias headers. */
export const SIGNATURE_SCAN_MAX_LINES_TYPE = 8

/**
 * Build a display signature from source lines: for declarations that may span lines,
 * concatenate from startLine until the opening `{` of the body (exclusive), capped by maxLines.
 * Falls back to the first line only for import/package and simple top-level var/let.
 */
export function computeCangjieSignature(
	lines: string[],
	def: Pick<CangjieDef, "kind" | "startLine" | "endLine">,
): string {
	const { code, text } = getMaskedLines(lines)
	const first = text[def.startLine]?.trim() ?? ""
	if (!first) return ""

	const multilineFuncKinds: CangjieDefKind[] = ["func", "macro", "main"]
	const multilineTypeKinds: CangjieDefKind[] = ["class", "struct", "interface", "enum", "extend", "type_alias"]

	let maxScan: number
	if (multilineFuncKinds.includes(def.kind)) {
		maxScan = SIGNATURE_SCAN_MAX_LINES_FUNC
	} else if (multilineTypeKinds.includes(def.kind)) {
		maxScan = SIGNATURE_SCAN_MAX_LINES_TYPE
	} else {
		return first
	}

	const lastLine = Math.min(def.startLine + maxScan - 1, def.endLine, lines.length - 1)
	const bodyStart = findBodyStart(code.slice(def.startLine, lastLine + 1).join("\n"))
	const header = text
		.slice(def.startLine, lastLine + 1)
		.join("\n")
		.slice(0, bodyStart)
	return header.replace(/\s+/g, " ").trim() || first
}

/** Offset of the `{` that opens the body, not one of a lambda among the parameters; undefined without a body. */
function findBodyStart(maskedSource: string): number | undefined {
	let parenDepth = 0
	for (let i = 0; i < maskedSource.length; i++) {
		if (maskedSource[i] === "(") parenDepth++
		else if (maskedSource[i] === ")") parenDepth--
		else if (maskedSource[i] === "{" && parenDepth <= 0) return i
	}
	return undefined
}

/** Lines inside class/struct/interface bodies that look like members (heuristic). */
const TYPE_MEMBER_LINE_RE =
	/^\s*(?:public|protected|private|internal|open|abstract|static|mut|override|redef|const|unsafe|sealed|\s)*(?:(?:var|let|func|prop|operator\s+func)\s+|~?init\s*\()/

/** Enum variants: `| Name` / `| Name(Type)` / `Name | Name` */
const ENUM_VARIANT_LINE_RE = /^\s*(?:\|\s*.+|\w+(?:\([^)]*\))?\s*\|(?!\|).*)/

type TypeMemberBucket = "methods" | "properties" | "operators" | "inits" | "enumCases"

export interface TypeMemberSummaryResult {
	/** Flat list (first `maxMembers` lines), for backward compatibility. */
	members: string[]
	methods: string[]
	properties: string[]
	operators: string[]
	inits: string[]
	enumCases: string[]
	totalMatchingLines: number
}

function classifyTypeMemberLine(trimmed: string): TypeMemberBucket | null {
	if (ENUM_VARIANT_LINE_RE.test(trimmed)) return "enumCases"
	if (/operator\s+func\b/.test(trimmed)) return "operators"
	if (/\binit\s*\(/.test(trimmed)) return "inits"
	if (
		/\bprop\b/.test(trimmed) ||
		/^\s*(?:public|protected|private|internal|open|static|mut|override|redef|unsafe|sealed|\s)*(?:var|let)\s+/.test(
			trimmed,
		)
	) {
		return "properties"
	}
	if (/\bfunc\s+/.test(trimmed)) return "methods"
	return null
}

/**
 * Scan the body between the first `{` on/after `declStartLine` and `declEndLine`
 * for var/let/func/prop-like lines. Caps listed members at `maxMembers`.
 */
export function extractTypeMemberSummaries(
	lines: string[],
	declStartLine: number,
	declEndLine: number,
	maxMembers = 12,
): TypeMemberSummaryResult {
	const empty: TypeMemberSummaryResult = {
		members: [],
		methods: [],
		properties: [],
		operators: [],
		inits: [],
		enumCases: [],
		totalMatchingLines: 0,
	}

	const maskedLines = maskCangjieSource(lines.join("\n")).split("\n")
	const headerOffset = maskedLines.slice(declStartLine, declStartLine + 26).findIndex((line) => line.includes("{"))
	if (headerOffset === -1) return empty
	const openLine = declStartLine + headerOffset

	const members: string[] = []
	const methods: string[] = []
	const properties: string[] = []
	const operators: string[] = []
	const inits: string[] = []
	const enumCases: string[] = []
	let totalMatchingLines = 0

	const pushBucket = (bucket: string[], line: string, cap: number) => {
		if (bucket.length < cap) bucket.push(line)
	}

	let depth = 0
	for (let i = openLine; i <= declEndLine && i < lines.length; i++) {
		// Deeper lines belong to the body of a member.
		const isMemberLevel = i > openLine && depth === 1
		for (const ch of maskedLines[i]!) {
			if (ch === "{") depth++
			else if (ch === "}") depth--
		}
		const code = maskedLines[i]!.trim()
		const trimmed = lines[i]!.trim()
		if (!isMemberLevel || !(TYPE_MEMBER_LINE_RE.test(code) || ENUM_VARIANT_LINE_RE.test(code))) continue

		totalMatchingLines++
		const normalized = trimmed.replace(/\s+/g, " ")
		if (members.length < maxMembers) {
			members.push(normalized)
		}

		const kind = classifyTypeMemberLine(code)
		const cap = Math.max(4, Math.floor(maxMembers / 2))
		if (kind === "methods") pushBucket(methods, normalized, cap)
		else if (kind === "properties") pushBucket(properties, normalized, cap)
		else if (kind === "operators") pushBucket(operators, normalized, cap)
		else if (kind === "inits") pushBucket(inits, normalized, cap)
		else if (kind === "enumCases") pushBucket(enumCases, normalized, cap)
	}

	return {
		members,
		methods,
		properties,
		operators,
		inits,
		enumCases,
		totalMatchingLines,
	}
}

/**
 * Convert extracted definitions into mock QueryCaptures compatible with
 * processCaptures() in tree-sitter/index.ts.
 */
export function cangjieDefsToCaptures(defs: CangjieDef[], _lines: string[]): QueryCapture[] {
	const captures: MockCapture[] = []

	for (const def of defs) {
		// Skip imports / package headers — they are single-line and not structural
		if (def.kind === "import" || def.kind === "package") continue

		const node: MockNode = {
			startPosition: { row: def.startLine },
			endPosition: { row: def.endLine },
			text: def.name,
		}

		captures.push({
			node,
			name: `name.definition.${def.kind}`,
			patternIndex: 0,
		})

		captures.push({
			node,
			name: `definition.${def.kind}`,
			patternIndex: 0,
		})
	}

	return captures as QueryCapture[]
}

/**
 * High-level entry: parse a Cangjie source string and return mock captures.
 */
export function parseCangjie(content: string): QueryCapture[] {
	if (!content || content.trim() === "") return []
	const defs = parseCangjieDefinitions(content)
	return cangjieDefsToCaptures(defs, content.split("\n"))
}

// ─── cjc --dump-ast integration (optional, best-effort) ───

interface CjcAstNode {
	type: string
	name?: string
	startLine?: number
	endLine?: number
	children: CjcAstNode[]
}

const CJC_DECL_KINDS: Record<string, CangjieDefKind> = {
	ClassDecl: "class",
	StructDecl: "struct",
	InterfaceDecl: "interface",
	EnumDecl: "enum",
	FuncDecl: "func",
	MacroDecl: "macro",
	VarDecl: "var",
	MainDecl: "main",
	ExtendDecl: "extend",
	TypeAliasDecl: "type_alias",
}

/** Compilers that are missing or reject `--dump-ast` (cjc 1.x does); not started again for every file. */
const compilersWithoutAstDump = new Set<string>()

/**
 * Resolve the `cjc` executable path from configuration or environment.
 */
function resolveCjcPath(): string | undefined {
	const configured = vscode.workspace.getConfiguration(Package.name).get<string>("cangjieLsp.cjcPath", "")

	if (configured) {
		const resolved = path.resolve(configured)
		if (fs.existsSync(resolved)) return resolved
		return undefined
	}

	const cangjieHome = process.env.CANGJIE_HOME
	if (cangjieHome) {
		const candidates = [path.join(cangjieHome, "bin", "cjc.exe"), path.join(cangjieHome, "bin", "cjc")]
		for (const c of candidates) {
			if (fs.existsSync(c)) return c
		}
	}

	return process.platform === "win32" ? "cjc.exe" : "cjc"
}

/**
 * Parse the tree-structured text output of `cjc --dump-ast --dump-to-screen`.
 *
 * Example fragment:
 * ```
 * ClassDecl {
 *   -identifier: Token {
 *     value: "Data"
 *     kind: IDENTIFIER
 *     pos: 1: 7
 *   }
 *   ...
 * }
 * ```
 */
function parseCjcDumpOutput(output: string): CjcAstNode[] {
	const nodes: CjcAstNode[] = []
	const lines = output.split("\n")

	const nodeStartRe = /^(\s*)(?:-?\w+:\s*)?(\w+)\s*\{/
	const identifierValueRe = /^\s*value:\s*"(.+)"/
	const posRe = /^\s*pos:\s*(\d+):\s*(\d+)/

	interface ParseCtx {
		type: string
		indent: number
		name?: string
		startLine?: number
	}

	const stack: ParseCtx[] = []

	for (let i = 0; i < lines.length; i++) {
		const line = lines[i]!

		const startMatch = line.match(nodeStartRe)
		if (startMatch) {
			const indent = startMatch[1]!.length
			const nodeType = startMatch[2]!
			stack.push({ type: nodeType, indent })
			continue
		}

		if (stack.length > 0) {
			const current = stack[stack.length - 1]!

			const idMatch = line.match(identifierValueRe)
			if (idMatch && !current.name) {
				current.name = idMatch[1]!
			}

			const posMatch = line.match(posRe)
			if (posMatch && current.startLine === undefined) {
				current.startLine = parseInt(posMatch[1]!) - 1 // Convert to 0-based
			}
		}

		if (line.trim() === "}") {
			const finished = stack.pop()
			if (finished) {
				if (finished.type in CJC_DECL_KINDS) {
					nodes.push({
						type: finished.type,
						name: finished.name,
						startLine: finished.startLine,
						children: [],
					})
				}
			}
		}
	}

	return nodes
}

/**
 * Run `cjc --dump-ast --dump-to-screen` on a file and convert the output
 * to CangjieDef[]. Returns undefined if cjc is not available or fails.
 */
export async function parseCangjieCjcAst(filePath: string): Promise<CangjieDef[] | undefined> {
	const cjcPath = resolveCjcPath()
	if (!cjcPath || compilersWithoutAstDump.has(cjcPath)) return undefined

	try {
		const { stdout } = await execFileAsync(cjcPath, ["--dump-ast", "--dump-to-screen", filePath], {
			timeout: 15_000,
			maxBuffer: 10 * 1024 * 1024,
		})

		const astNodes = parseCjcDumpOutput(stdout)
		if (astNodes.length === 0) return undefined

		// Read the source file to compute end-lines via brace matching
		const content = fs.readFileSync(filePath, "utf-8")
		const sourceLines = maskCangjieSource(content).split("\n")

		return astNodes.map((node) => {
			const startLine = node.startLine ?? 0
			let endLine = startLine

			if (
				[
					"ClassDecl",
					"StructDecl",
					"InterfaceDecl",
					"EnumDecl",
					"FuncDecl",
					"MacroDecl",
					"ExtendDecl",
					"MainDecl",
				].includes(node.type)
			) {
				// Find the closing brace from source
				for (let j = startLine; j < Math.min(startLine + 3, sourceLines.length); j++) {
					if (sourceLines[j]!.includes("{")) {
						endLine = findClosingBrace(sourceLines, j)
						break
					}
				}
			}

			return {
				kind: CJC_DECL_KINDS[node.type]!,
				name: node.name ?? node.type,
				startLine,
				endLine,
			}
		})
	} catch (error) {
		const { code, stderr } = error as { code?: unknown; stderr?: string }
		if (code === "ENOENT" || stderr?.includes("invalid option")) compilersWithoutAstDump.add(cjcPath)
		logger.debug("CangjieParser", "cjc AST dump failed, using the built-in parser", error)
		return undefined
	}
}

/**
 * Try cjc AST first, fall back to regex parser.
 * Used for code-index integration where richer structure is beneficial.
 */
export async function parseCangjieWithFallback(filePath: string, content: string): Promise<CangjieDef[]> {
	const cjcDefs = await parseCangjieCjcAst(filePath)
	if (cjcDefs && cjcDefs.length > 0) return cjcDefs
	return parseCangjieDefinitions(content)
}
