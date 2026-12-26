import * as vscode from "vscode"
import * as path from "path"
import * as fs from "fs"
import type { CangjieSymbolIndex } from "./CangjieSymbolIndex"
import { parseCangjieDefinitions, type CangjieDef } from "../tree-sitter/cangjieParser"
import { t } from "../../i18n"
import { logger } from "../../shared/logger"
import { inferCangjiePackageFromSrcLayout } from "./cangjieSourceLayout"
import { extractCangjiePackageName, rewriteImportGroups } from "./cangjieImportPaths"
import { maskCangjieSource } from "../tree-sitter/cangjieSourceScanner"

const PACKAGE_DECL_RE = /^([ \t]*(?:(?:public|protected|internal)\s+)?(?:macro\s+)?package\s+)([\w.]+)/m
/** Definitions that other files cannot import by their name. */
const NOT_IMPORTABLE_KINDS = new Set(["package", "import", "main", "init", "operator", "extend", "enum_case"])
const MAX_FILES_TO_UPDATE = 2_000

interface PackageMove {
	oldPackage: string
	newPackage: string
	movedSymbols: ReadonlySet<string>
	oldPackageHasFiles: boolean
	/** Subpackages stay where they are. */
	oldSubpackages: ReadonlySet<string>
}

/**
 * Resolve the real path of a file or directory, handling non-existent paths
 * by walking up to the nearest existing parent and resolving its real path.
 * This prevents symlink-based path traversal attacks where a symlink inside
 * the workspace points to a location outside the workspace.
 */
function resolveRealPath(filePath: string): string {
	try {
		return fs.realpathSync(filePath)
	} catch {
		// Path doesn't exist — walk up to nearest existing parent.
		let current = filePath
		const missingParts: string[] = []

		while (true) {
			const parent = path.dirname(current)
			if (parent === current) {
				// Reached root without finding an existing parent.
				return filePath
			}

			try {
				const realParent = fs.realpathSync(parent)
				// Reconstruct with real parent + the first missing segment + remaining parts.
				return path.join(realParent, path.basename(current), ...missingParts)
			} catch {
				missingParts.unshift(path.basename(current))
				current = parent
			}
		}
	}
}

/**
 * Verify that a resolved absolute path is within the real workspace root.
 */
function isPathWithinWorkspace(realWorkspaceRoot: string, absolutePath: string): boolean {
	try {
		const realPath = fs.realpathSync(absolutePath)
		const rel = path.relative(realWorkspaceRoot, realPath)
		return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
	} catch {
		// If the path doesn't exist, check its nearest existing parent.
		const realParent = resolveRealPath(path.dirname(absolutePath))
		const rel = path.relative(realWorkspaceRoot, realParent)
		return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel))
	}
}

/** Names of the top-level declarations, without members and local variables. */
function getTopLevelNames(content: string): Set<string> {
	const definitions = parseCangjieDefinitions(content).filter((def) => !["package", "import"].includes(def.kind))
	const isNested = (def: CangjieDef, position: number) =>
		definitions.some(
			(outer, i) =>
				i !== position &&
				outer.startLine <= def.startLine &&
				def.endLine <= outer.endLine &&
				(outer.startLine < def.startLine || def.endLine < outer.endLine || i < position),
		)
	return new Set(
		definitions
			.filter((def, position) => !NOT_IMPORTABLE_KINDS.has(def.kind) && !isNested(def, position))
			.map((def) => def.name),
	)
}

/**
 * Provides refactoring code actions for Cangjie files:
 *  - Extract Function: extract selected code into a new function
 *  - Move File: move a .cj file and update package declarations + imports
 */
export class CangjieRefactoringProvider implements vscode.CodeActionProvider {
	static readonly providedCodeActionKinds = [vscode.CodeActionKind.RefactorExtract, vscode.CodeActionKind.Refactor]

	constructor(private readonly index: CangjieSymbolIndex) {}

	provideCodeActions(
		document: vscode.TextDocument,
		range: vscode.Range | vscode.Selection,
		_context: vscode.CodeActionContext,
		_token: vscode.CancellationToken,
	): vscode.CodeAction[] {
		const actions: vscode.CodeAction[] = []

		if (!range.isEmpty) {
			const extractAction = new vscode.CodeAction(
				"Extract Function (Cangjie)",
				vscode.CodeActionKind.RefactorExtract,
			)
			extractAction.command = {
				command: "njust-ai.cangjieExtractFunction",
				title: "Extract Function",
				arguments: [document, range],
			}
			actions.push(extractAction)
		}

		return actions
	}

	/**
	 * Extract the selected code into a new function.
	 * Performs basic analysis of free variables in the selection to build the parameter list.
	 */
	async extractFunction(document: vscode.TextDocument, range: vscode.Range): Promise<void> {
		const selectedText = document.getText(range)
		if (!selectedText.trim()) return

		const funcName = await vscode.window.showInputBox({
			prompt: t("info.cangjie_lsp.new_function_name_prompt"),
			value: "extractedFunction",
			validateInput: (v) => (/^[a-z_]\w*$/i.test(v) ? null : t("errors.cangjie_lsp.invalid_identifier")),
		})
		if (!funcName) return

		const freeVars = this.detectFreeVariables(document, range, selectedText)
		const paramList = freeVars.length > 0 ? freeVars.map((v) => `${v.name}: ${v.inferredType}`).join(", ") : ""
		const argList = freeVars.map((v) => v.name).join(", ")

		const indentAt = (line: number) => document.lineAt(line).text.match(/^(\s*)/)?.[1] ?? ""
		const selectionIndent = indentAt(range.start.line)
		const bodyLines = selectedText.split(/\r?\n/)

		// Outermost function around the selection: a nested function would have to be declared before its use.
		const enclosing = parseCangjieDefinitions(document.getText())
			.filter(
				(d: CangjieDef) =>
					d.startLine <= range.start.line &&
					d.endLine >= range.end.line &&
					["func", "main", "init", "operator", "macro", "prop"].includes(d.kind),
			)
			.sort((a: CangjieDef, b: CangjieDef) => a.startLine - b.startLine)[0]
		const indent = enclosing ? indentAt(enclosing.startLine) : selectionIndent
		const indentedBody = bodyLines
			.map((line) => (line.startsWith(selectionIndent) ? line.slice(selectionIndent.length) : line.trimStart()))
			.map((line) => (line.trim() ? `${indent}\t${line}` : ""))
			.join("\n")
			.trimEnd()

		const funcDef = `\n${indent}func ${funcName}(${paramList}): Unit {\n${indentedBody}\n${indent}}\n`
		const startsAtLineStart = range.start.character === 0
		const callSite = `${startsAtLineStart ? selectionIndent : ""}${funcName}(${argList})${/\n\s*$/.test(selectedText) ? "\n" : ""}`

		const edit = new vscode.WorkspaceEdit()
		edit.replace(document.uri, range, callSite)

		const insertionLine = (enclosing?.endLine ?? range.end.line) + 1
		const insertPos = new vscode.Position(Math.min(insertionLine, document.lineCount), 0)
		edit.insert(document.uri, insertPos, funcDef)

		await vscode.workspace.applyEdit(edit)
	}

	/**
	 * Move a .cj file to a new directory and update package declarations
	 * and import references across the workspace.
	 */
	async moveFile(sourceUri: vscode.Uri): Promise<void> {
		const workspaceFolder = vscode.workspace.getWorkspaceFolder(sourceUri)
		if (!workspaceFolder) return

		const relSource = path.relative(workspaceFolder.uri.fsPath, sourceUri.fsPath).replace(/\\/g, "/")

		const targetPath = await vscode.window.showInputBox({
			prompt: t("info.cangjie_lsp.target_path_prompt"),
			value: relSource,
		})
		if (!targetPath || targetPath === relSource) return

		// Security: prevent symlink-based path traversal.
		// Resolve the REAL path of the workspace root and the nearest existing
		// parent of the target to detect symlinks that point outside the workspace.
		const workspaceRoot = path.resolve(workspaceFolder.uri.fsPath)
		const realWorkspaceRoot = resolveRealPath(workspaceRoot)

		const absTarget = path.resolve(workspaceFolder.uri.fsPath, targetPath)
		const targetDir = path.dirname(absTarget)
		const realTargetParent = resolveRealPath(targetDir)

		// Use path.relative to detect escapes: if the relative path starts with
		// ".." then the real target parent is outside the real workspace root.
		const relFromRoot = path.relative(realWorkspaceRoot, realTargetParent)
		if (relFromRoot.startsWith("..") && relFromRoot !== "") {
			void vscode.window.showErrorMessage(t("errors.cangjie_lsp.invalid_target_path", { path: targetPath }))
			return
		}

		// The file is read from disk below and then removed, which would drop unsaved edits.
		const openSource = vscode.workspace.textDocuments.find((doc) => doc.uri.fsPath === sourceUri.fsPath)
		if (openSource?.isDirty && !(await openSource.save())) return

		if (!fs.existsSync(targetDir)) {
			fs.mkdirSync(targetDir, { recursive: true })
		}

		const content = fs.readFileSync(sourceUri.fsPath, "utf-8")

		const declaration = maskCangjieSource(content).match(PACKAGE_DECL_RE)
		const oldPackage = declaration?.[2] ?? inferCangjiePackageFromSrcLayout(sourceUri)
		const newPackage = inferCangjiePackageFromSrcLayout(vscode.Uri.file(absTarget))

		let updatedContent = content
		if (declaration && oldPackage && newPackage && oldPackage !== newPackage) {
			const nameStart = declaration.index! + declaration[1]!.length
			updatedContent = content.slice(0, nameStart) + newPackage + content.slice(nameStart + oldPackage.length)
		}

		// Write using O_EXCL to avoid following symlinks on the final path
		// component. O_EXCL fails if the file already exists (including symlinks).
		try {
			const fd = fs.openSync(absTarget, "wx")
			try {
				fs.writeSync(fd, updatedContent, 0, "utf-8")
			} finally {
				fs.closeSync(fd)
			}
		} catch (writeErr: unknown) {
			const code = (writeErr as NodeJS.ErrnoException).code
			if (code === "EEXIST") {
				void vscode.window.showErrorMessage(t("errors.cangjie_lsp.target_file_exists", { path: targetPath }))
			} else {
				void vscode.window.showErrorMessage(
					t("errors.cangjie_lsp.write_failed", { path: targetPath, error: String(writeErr) }),
				)
			}
			return
		}

		// Re-verify the written target is still within workspace before deleting source.
		if (!isPathWithinWorkspace(realWorkspaceRoot, absTarget)) {
			// Target escaped the workspace after write — clean up and abort.
			try {
				fs.unlinkSync(absTarget)
			} catch {
				// Best-effort cleanup.
			}
			void vscode.window.showErrorMessage(t("errors.cangjie_lsp.invalid_target_path", { path: targetPath }))
			return
		}

		fs.unlinkSync(sourceUri.fsPath)

		if (oldPackage && newPackage && oldPackage !== newPackage) {
			const remaining = fs.readdirSync(path.dirname(sourceUri.fsPath))
			await this.updateImportReferences({
				oldPackage,
				newPackage,
				movedSymbols: getTopLevelNames(content),
				oldPackageHasFiles: remaining.some((name) => name.endsWith(".cj")),
				oldSubpackages: new Set(remaining.filter((name) => path.extname(name) === "")),
			})
		}

		const doc = await vscode.workspace.openTextDocument(absTarget)
		await vscode.window.showTextDocument(doc)
	}

	/**
	 * Point imports at the package the file moved to. While the old package still has other files, its
	 * wildcard imports stay and get a second line, and named imports change only for the moved symbols.
	 * Files of the new package lose these imports instead, as a package cannot import itself.
	 */
	private async updateImportReferences(move: PackageMove): Promise<void> {
		const files = await vscode.workspace.findFiles("**/*.cj", "**/target/**", MAX_FILES_TO_UPDATE)
		const edit = new vscode.WorkspaceEdit()
		const importPattern = /^(\s*)((?:\w+\s+)?import\s+)([\w.]+\.(?:\*|\w+))(\s+as\s+\w+)?\s*$/

		const isImportOfNewPackage = (importPath: string): boolean => {
			const lastDot = importPath.lastIndexOf(".")
			if (lastDot === -1) return false // `import {app, std.io.*}` also names whole packages
			const imported = importPath.slice(lastDot + 1)
			// A lower-case name can be a subpackage
			const isDeclaration = /^(?:\*|[A-Z]\w*)$/.test(imported) || move.movedSymbols.has(imported)
			return importPath.slice(0, lastDot) === move.newPackage && isDeclaration
		}
		const movePath = (importPath: string): string[] => {
			const lastDot = importPath.lastIndexOf(".")
			if (lastDot === -1 || importPath.slice(0, lastDot) !== move.oldPackage) return [importPath]
			const imported = importPath.slice(lastDot + 1)
			const updated = `${move.newPackage}.${imported}`
			const isLeft = move.oldPackageHasFiles || move.oldSubpackages.has(imported)
			if (!isLeft || move.movedSymbols.has(imported)) return [updated]
			return imported === "*" ? [importPath, updated] : [importPath]
		}

		for (const uri of files) {
			try {
				const doc = await vscode.workspace.openTextDocument(uri)
				const text = doc.getText()

				const positionAt = (offset: number) => {
					const before = text.slice(0, offset).split("\n")
					return new vscode.Position(before.length - 1, before.at(-1)!.length)
				}
				const isInNewPackage =
					(extractCangjiePackageName(text) ?? inferCangjiePackageFromSrcLayout(uri)) === move.newPackage
				const mapPath = (importPath: string) =>
					movePath(importPath).filter((updated) => !isInNewPackage || !isImportOfNewPackage(updated))
				for (const { start, end, text: updated } of rewriteImportGroups(text, mapPath)) {
					edit.replace(uri, new vscode.Range(positionAt(start), positionAt(end)), updated)
				}

				// Without comments and strings, which can contain imports as well
				const lines = maskCangjieSource(text).split(/\r?\n/)
				lines.forEach((line, i) => {
					const match = line.match(importPattern)
					if (!match) return
					const [whole, indent = "", keyword, importPath = "", alias = ""] = match
					const paths = mapPath(importPath)
					const added = paths.find((updated) => updated !== importPath)
					if (!paths.includes(importPath)) {
						const updated = added ? `${keyword}${added}${alias}` : ""
						edit.replace(uri, new vscode.Range(i, indent.length, i, whole.trimEnd().length), updated)
					} else if (added) {
						edit.insert(uri, new vscode.Position(i, indent.length), `${keyword}${added}\n${indent}`)
					}
				})
			} catch (error) {
				logger.debug("CangjieRefactoring", `Cannot update imports in ${uri.fsPath}`, error)
			}
		}

		if (edit.size > 0) {
			await vscode.workspace.applyEdit(edit)
		}
	}

	/**
	 * Simple free-variable detection: find identifiers in the selection
	 * that are defined outside it (variable declarations above).
	 */
	private detectFreeVariables(
		document: vscode.TextDocument,
		range: vscode.Range,
		selectedText: string,
	): Array<{ name: string; inferredType: string }> {
		const identRe = /\b([A-Za-z_]\w*)\b/g
		const usedInSelection = new Set<string>()
		let m: RegExpExecArray | null
		while ((m = identRe.exec(selectedText)) !== null) {
			usedInSelection.add(m[1]!)
		}

		const keywords = new Set([
			"let",
			"var",
			"if",
			"else",
			"for",
			"while",
			"match",
			"case",
			"return",
			"import",
			"package",
			"func",
			"class",
			"struct",
			"interface",
			"enum",
			"in",
			"true",
			"false",
			"this",
			"super",
			"public",
			"private",
			"protected",
			"static",
			"open",
			"override",
			"abstract",
			"sealed",
			"spawn",
			"try",
			"catch",
			"finally",
			"throw",
			"break",
			"continue",
			"mut",
			"init",
			"extend",
		])

		const declRe = /(?:let|var)\s+([a-z_]\w*)\s*(?::\s*(\w[\w<>?,\s]*))?/g
		const contextStart = Math.max(0, range.start.line - 30)
		const contextText = document.getText(new vscode.Range(contextStart, 0, range.start.line, 0))

		const declared = new Map<string, string>()
		while ((m = declRe.exec(contextText)) !== null) {
			declared.set(m[1]!, m[2] ?? "/* infer */")
		}

		const result: Array<{ name: string; inferredType: string }> = []
		for (const name of usedInSelection) {
			if (keywords.has(name)) continue
			if (declared.has(name)) {
				result.push({ name, inferredType: declared.get(name)! })
			}
		}
		return result
	}

	dispose(): void {
		// No resources to dispose
	}
}
