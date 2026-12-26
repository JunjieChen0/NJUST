import * as vscode from "vscode"
import * as path from "path"
import * as fs from "fs"
import { logger } from "../../shared/logger"

interface CjpmPackageInfo {
	name: string
	srcDir: string
}

function readCjpmPackage(projectRoot: string): CjpmPackageInfo | undefined {
	const tomlPath = path.join(projectRoot, "cjpm.toml")
	if (!fs.existsSync(tomlPath)) return undefined
	try {
		const section = fs.readFileSync(tomlPath, "utf-8").match(/^\s*\[package\]([\s\S]*?)(?=^\s*\[|(?![\s\S]))/m)?.[1]
		const name = section?.match(/^\s*name\s*=\s*"([^"]+)"/m)?.[1]
		if (!name) return undefined
		return { name, srcDir: section?.match(/^\s*src-dir\s*=\s*"([^"]+)"/m)?.[1] ?? "src" }
	} catch (error) {
		logger.debug("CangjieSourceLayout", `Cannot read ${tomlPath}`, error)
		return undefined
	}
}

/** `name` of the `[package]` section in `cjpm.toml`. */
export function readCjpmPackageName(projectRoot: string): string | undefined {
	return readCjpmPackage(projectRoot)?.name
}

function relativeInside(parent: string, dir: string): string | undefined {
	const rel = path.relative(parent, dir)
	return rel.startsWith("..") || path.isAbsolute(rel) ? undefined : rel
}

/**
 * Infer `package root.a.b` for a file in the source folder of the nearest `cjpm.toml`, or in a
 * parallel `test/` tree. cjpm requires every package name to start with the project's own name.
 */
export function inferCangjiePackageFromSrcLayout(documentUri: vscode.Uri): string | undefined {
	const folder = vscode.workspace.getWorkspaceFolder(documentUri)
	if (!folder) return undefined

	const dir = path.dirname(documentUri.fsPath)
	let projectRoot = dir
	let info = readCjpmPackage(projectRoot)
	while (!info) {
		const parent = path.dirname(projectRoot)
		if (parent === projectRoot || relativeInside(folder.uri.fsPath, parent) === undefined) return undefined
		projectRoot = parent
		info = readCjpmPackage(projectRoot)
	}

	const rel =
		relativeInside(path.join(projectRoot, info.srcDir), dir) ?? relativeInside(path.join(projectRoot, "test"), dir)
	if (rel === undefined) return undefined
	return [info.name, ...rel.split(path.sep).filter(Boolean)].join(".")
}
