import { logger } from "../../shared/logger"

/** Check if a process with the given PID is still alive. */
export function isProcessAlive(pid: number): boolean {
	try {
		process.kill(pid, 0)
		return true
	} catch (error) {
		logger.debug("DockerSandboxRunner", "Process is not alive or belongs to another user", { pid, error })
		return (error as NodeJS.ErrnoException).code === "EPERM"
	}
}

export function isMissingContainerError(error: unknown): boolean {
	const detail = error as { message?: string; stderr?: string }
	return /no such (?:container|object)/i.test(`${detail.message ?? ""}\n${detail.stderr ?? ""}`)
}
