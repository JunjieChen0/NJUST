import { ExecaTerminal } from "../ExecaTerminal"
import type { RooTerminalCallbacks, RooTerminalProcess } from "../types"

const callbacks: RooTerminalCallbacks = {
	onLine: vi.fn(),
	onCompleted: vi.fn(),
	onShellExecutionStarted: vi.fn(),
	onShellExecutionComplete: vi.fn(),
}

function completedProcess(output: string): RooTerminalProcess {
	let remaining = output
	return {
		getUnretrievedOutput: () => {
			const result = remaining
			remaining = ""
			return result
		},
		hasUnretrievedOutput: () => remaining !== "",
		trimRetrievedOutput: () => {},
		emit: () => true,
	} as Partial<RooTerminalProcess> as RooTerminalProcess
}

describe("ExecaTerminal output", () => {
	it("returns a last line without a line break once the command has finished", async () => {
		const terminal = new ExecaTerminal(1, process.cwd())

		const running = terminal.runCommand(`node -e "process.stdout.write('one\\ntwo')"`, callbacks)
		running.continue()
		await vi.waitFor(() => expect(callbacks.onCompleted).toHaveBeenCalled(), { timeout: 10_000 })

		expect(terminal.getUnretrievedOutput()).toBe("one\ntwo")
	})

	it("returns the output of finished commands in the order they ran", () => {
		const terminal = new ExecaTerminal(2, process.cwd())
		for (const output of ["first\n", "second\n"]) {
			terminal.process = completedProcess(output)
			terminal.shellExecutionComplete({ exitCode: 0 })
		}

		expect(terminal.getUnretrievedOutput()).toBe("first\nsecond\n")
	})

	it("is free again after a command is blocked", async () => {
		const terminal = new ExecaTerminal(3, process.cwd())

		await expect(terminal.runCommand("echo $(whoami)", callbacks)).rejects.toThrow("Command blocked for security")

		expect(terminal.busy).toBe(false)
	})
})
