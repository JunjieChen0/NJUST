import * as vscode from "vscode"
import * as path from "path"
import * as fs from "fs"
import { buildCangjieToolEnv, resolveCangjieToolPath } from "./cangjieToolUtils"

const CJPM_TASK_TYPE = "cjpm"

interface CjpmTaskDefinition extends vscode.TaskDefinition {
	command: string
	args?: string[]
}

/** VS Code shows and looks up a task as `<source>: <label>`, for example `cjpm: build`. */
const CJPM_COMMANDS: { command: string; label: string; group?: vscode.TaskGroup; args?: string[] }[] = [
	{ command: "build", label: "build", group: vscode.TaskGroup.Build },
	{ command: "build", label: "build (debug)", group: vscode.TaskGroup.Build, args: ["-g"] },
	{ command: "run", label: "run" },
	{ command: "test", label: "test", group: vscode.TaskGroup.Test },
	{ command: "bench", label: "bench", group: vscode.TaskGroup.Test },
	{ command: "check", label: "check" },
	{ command: "clean", label: "clean", group: vscode.TaskGroup.Clean },
	{ command: "init", label: "init" },
	{ command: "update", label: "update" },
	{ command: "tree", label: "tree" },
]

export class CjpmTaskProvider implements vscode.TaskProvider, vscode.Disposable {
	private disposables: vscode.Disposable[] = []
	private fileWatcher: vscode.FileSystemWatcher | undefined

	constructor(private readonly outputChannel: vscode.OutputChannel) {
		this.disposables.push(vscode.tasks.registerTaskProvider(CJPM_TASK_TYPE, this))

		this.fileWatcher = vscode.workspace.createFileSystemWatcher("**/cjpm.toml")
		this.fileWatcher.onDidCreate(() => this.onCjpmTomlChanged())
		this.fileWatcher.onDidDelete(() => this.onCjpmTomlChanged())
		this.disposables.push(this.fileWatcher)
	}

	private onCjpmTomlChanged(): void {
		// `workbench.action.tasks.refreshTasks` is missing in some VS Code / Cursor builds and
		// rejects with "command not found". Use the public Tasks API to re-query providers instead.
		void vscode.tasks.fetchTasks({ type: CJPM_TASK_TYPE }).then(undefined, () => {
			// ignore — workspace may have no folders yet
		})
	}

	// eslint-disable-next-line @typescript-eslint/require-await
	async provideTasks(): Promise<vscode.Task[]> {
		const workspaceFolders = vscode.workspace.workspaceFolders
		if (!workspaceFolders) return []

		const tasks: vscode.Task[] = []

		for (const folder of workspaceFolders) {
			const cjpmToml = path.join(folder.uri.fsPath, "cjpm.toml")
			if (!fs.existsSync(cjpmToml)) continue

			for (const cmd of CJPM_COMMANDS) {
				const task = this.createTask(
					{ type: CJPM_TASK_TYPE, command: cmd.command, args: cmd.args },
					cmd.label,
					folder,
					cmd.group,
				)
				if (task) tasks.push(task)
			}
		}

		return tasks
	}

	resolveTask(task: vscode.Task): vscode.Task | undefined {
		const definition = task.definition as CjpmTaskDefinition
		if (definition.type !== CJPM_TASK_TYPE || !definition.command) {
			return undefined
		}

		const folder = typeof task.scope === "object" ? task.scope : vscode.workspace.workspaceFolders?.[0]
		if (!folder) return undefined

		return this.createTask(definition, task.name, folder)
	}

	/** `definition` is passed through as is: VS Code rejects a resolved task with another definition object. */
	private createTask(
		definition: CjpmTaskDefinition,
		label: string,
		folder: vscode.WorkspaceFolder,
		group?: vscode.TaskGroup,
	): vscode.Task | undefined {
		const cjpmPath = resolveCangjieToolPath("cjpm", "cangjieTools.cjpmPath")
		if (!cjpmPath) return undefined

		const args = [definition.command, ...(definition.args ?? [])]
		const execution = new vscode.ShellExecution(cjpmPath, args, {
			cwd: folder.uri.fsPath,
			env: buildCangjieToolEnv(),
		})

		const task = new vscode.Task(definition, folder, label, CJPM_TASK_TYPE, execution, "$cjc")

		if (group) {
			task.group = group
		}

		task.presentationOptions = {
			reveal: vscode.TaskRevealKind.Always,
			panel: vscode.TaskPanelKind.Shared,
		}

		return task
	}

	dispose(): void {
		this.disposables.forEach((d) => d.dispose())
	}
}
