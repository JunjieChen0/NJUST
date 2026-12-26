import path from "path"

/**
 * Device files and special paths that should never be read.
 * Reading these can cause infinite loops, hangs, or other dangerous behavior.
 * Inspired by Claude Code's FileReadTool BLOCKED_DEVICE_PATHS.
 */
const BLOCKED_DEVICE_PATHS = new Set([
	"/dev/zero",
	"/dev/random",
	"/dev/urandom",
	"/dev/null",
	"/dev/stdin",
	"/dev/stdout",
	"/dev/stderr",
])

/**
 * Windows special device names (case-insensitive).
 * These can appear as bare names or with extensions (e.g., CON.txt).
 */
const BLOCKED_WINDOWS_DEVICES = new Set([
	"con",
	"prn",
	"aux",
	"nul",
	"com1",
	"com2",
	"com3",
	"com4",
	"com5",
	"com6",
	"com7",
	"com8",
	"com9",
	"lpt1",
	"lpt2",
	"lpt3",
	"lpt4",
	"lpt5",
	"lpt6",
	"lpt7",
	"lpt8",
	"lpt9",
])

/**
 * Checks if a file path refers to a blocked device or special file.
 */
export function isBlockedDevicePath(filePath: string): boolean {
	const normalized = filePath.replace(/\\/g, "/").toLowerCase()

	// Check Unix device paths
	if (BLOCKED_DEVICE_PATHS.has(normalized)) return true

	// Win32 device namespaces: \\.\PhysicalDrive0, \\?\GLOBALROOT\..., \\.\pipe\...
	// After slash normalization these begin with "//./" or "//?/".
	if (normalized.startsWith("//./") || normalized.startsWith("//?/")) return true

	// Console handles (CONIN$ / CONOUT$) are special even though they are not in the name list.
	const bare = path.basename(filePath).toLowerCase()
	if (bare === "conin$" || bare === "conout$") return true

	// Check Windows device names (can appear as bare name or with extensions)
	const basename = bare.split(".")[0]!
	if (BLOCKED_WINDOWS_DEVICES.has(basename)) return true

	return false
}
