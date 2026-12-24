// A program name, optionally with its folder: rm, /bin/rm, "C:\Program Files\Git\cmd\git.exe"
const START = String.raw`(?:^|[\s;&|("'{])(?:[^\s;&|("'{]*[\\/](?![^\s;&|("'{\\/]*[\\/]))?`
const VALUE = String.raw`(?:"[^"]*"|[^\s"]\S*)`
const GIT = String.raw`${START}git(?:\.exe)?["']?(?:\s+(?:-[cC]\s+${VALUE}|--[\w-]+(?:=${VALUE})?|-[pP]))*\s+`
const ARGS = String.raw`[^\n;&|]*`
const DELETE = String.raw`${START}(?:rm|rmdir|rd|del|erase|Remove-Item|ri)(?:\.exe)?(?=[\s"'/])`
// Arguments up to the next delete command, which is checked on its own. Keeps repeated names cheap.
const DELETE_ARGS = String.raw`(?:(?!${DELETE})[^\n;&|])*`
const pattern = (source: string) => new RegExp(source, "i")

/**
 * Bulk deletion or lost history: a bare "*" allowlist entry does not cover these.
 * See `needsConfirmationInBypass` for the wider list that applies in bypass mode.
 *
 * This is a guard against accidents, not a security boundary: scripts and
 * interpreters can still delete files. Run untrusted tasks in the Docker sandbox.
 */
const IRREVERSIBLE_COMMAND_PATTERNS: readonly RegExp[] = [
	// Recursive or forced: rm -rf, Remove-Item -Recurse
	pattern(
		String.raw`${DELETE}${DELETE_ARGS}\s["']?-(?:[dfirv]*[rf][dfirv]*|re\w*|fo\w*|-recursive|-force)(?=$|[\s;&|"':])`,
	),
	// cmd.exe recursion: rd /s /q, del/s
	pattern(String.raw`${DELETE}(?:${DELETE_ARGS}\s)?(?:/[a-z])*/s(?:/[a-z])*(?=$|[\s;&|"'])`),
	// Wildcards: del *.ts
	pattern(String.raw`${DELETE}${DELETE_ARGS}\*`),
	pattern(String.raw`${START}(?:shred|Clear-Disk|Format-Volume|diskpart|mkfs[.\w]*)(?=$|[\s"'])`),
	pattern(String.raw`${START}format(?:\.com)?["']?\s+[a-z]:`),
	pattern(String.raw`${START}find["']?\s${ARGS}\s-delete\b`),
	pattern(String.raw`${START}truncate["']?\s+(?:-s\s*|--size[=\s]\s*)0\b`),
	new RegExp(
		String.raw`${GIT}(?:${[
			// The end-of-word check exempts --force-with-lease and --force-if-includes.
			String.raw`push\b${ARGS}\s(?:-[a-z]*f[a-z]*|-d|--force|--delete|--mirror|\+\S+)(?=$|[\s;&|"'])`,
			String.raw`reset\b${ARGS}\s--hard\b`,
			String.raw`clean\b${ARGS}\s(?:-[a-z]*[fdx][a-z]*|--force)(?=$|[\s;&|"'])`,
			String.raw`checkout\b${ARGS}\s(?:--|\.|-f|--force)(?=$|[\s;&|"'])`,
			String.raw`restore\b(?!${ARGS}\s--staged\b)`,
			String.raw`stash\s+(?:drop|clear)\b`,
		].join("|")})`,
		"i",
	),
	// Case-sensitive: `git branch -d` refuses to drop unmerged work.
	new RegExp(String.raw`${GIT}branch\b${ARGS}\s-D\b`),
	// Encoded PowerShell hides what it runs.
	pattern(String.raw`${START}(?:powershell|pwsh)(?:\.exe)?["']?\s${ARGS}[-/]e(?:c|nc\w*)?\s`),
	pattern(String.raw`\bchmod\s+(?:-R\s+)?0?777\b`),
	pattern(String.raw`\bDROP\s+(?:TABLE|DATABASE|SCHEMA)\b`),
	pattern(String.raw`\bTRUNCATE\s+(?:TABLE\s+)?[\w"[]`),
	// Fork bomb
	/:\s*\(\s*\)\s*\{\s*:\s*\|\s*:\s*&\s*\}/,
]

/**
 * Matching cost grows quadratically with the length of one command segment.
 * Longer segments are treated as irreversible instead of freezing the host.
 */
const MAX_SEGMENT_LENGTH = 8_192

export function isIrreversibleCommand(command: string): boolean {
	if (command.split(/[\n;&|]/).some((segment) => segment.length > MAX_SEGMENT_LENGTH)) return true
	return IRREVERSIBLE_COMMAND_PATTERNS.some((entry) => entry.test(command))
}

const DELETE_OR_COMMIT_PATTERNS: readonly RegExp[] = [pattern(DELETE), pattern(String.raw`${GIT}commit(?=$|[\s;&|"'])`)]

/** Commands that need a human even in bypass mode: every delete and commit, plus the irreversible ones. */
export function needsConfirmationInBypass(command: string): boolean {
	return isIrreversibleCommand(command) || DELETE_OR_COMMIT_PATTERNS.some((entry) => entry.test(command))
}

/**
 * True when an allowlisted command could still write a file through output
 * redirection, or through Git options that write files or run helpers.
 *
 * Deliberately parser-free: cmd.exe, PowerShell and POSIX shells disagree on
 * quoting, so any redirection not provably harmless counts as a write.
 */
export function mayWriteFiles(command: string): boolean {
	const hasEscapedQuote = /[\\^`]["']/.test(command)
	const unquoted = hasEscapedQuote ? command : command.replace(/"[^"]*"/g, '""')
	const withoutHarmlessRedirects = unquoted
		.replace(/\d?>&\d(?=$|[\s;&|)])/g, " ")
		.replace(/[\d&]?>{1,2}\s*(?:\/dev\/null|nul|\$null)(?=$|[\s;&|)])/gi, " ")
	if (withoutHarmlessRedirects.includes(">")) return true

	const withoutQuoting = command.replace(/["'^\\]/g, "")
	return (
		/\bgit\b/i.test(withoutQuoting) &&
		/(?:^|\s)--(?:output(?:-directory)?|ext-diff)(?=$|[\s=])/i.test(withoutQuoting)
	)
}
