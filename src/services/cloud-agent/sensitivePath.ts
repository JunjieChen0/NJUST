/**
 * Sensitive-file guard for Cloud Agent deferred tool calls.
 *
 * The deferred protocol lets a REMOTE server choose which local files the
 * client reads and sends back via `resume`. Local `read_file` is auto-approved
 * by design, but a server-selected read has a different trust boundary: a
 * compromised or malicious Cloud Agent could otherwise exfiltrate `.env`,
 * private keys, or credential files from inside the workspace.
 *
 * This denylist is a hard stop — it is applied even when the user has opted
 * out of per-call approval — so a single mis-click cannot leak these files.
 * It intentionally matches relative / basename shapes (paths are confined to
 * the workspace by `ensureWithinWorkspace`), not just absolute shell paths.
 */

import * as path from "path"

import { parse } from "shell-quote"

import { canonicalWindowsPathSegment } from "../../utils/windowsPathSegment"

const SENSITIVE_FILE_RULES: Array<{ pattern: RegExp; reason: string }> = [
	// `.env`, `.env.local`, `.env.production` … but NOT the commonly committed
	// templates `.env.example` / `.env.sample` / `.env.template`, which contain
	// placeholders rather than secrets.
	{
		pattern: /(^|\/)\.env(\.(?!example|sample|template|dist|default)[^/]*)?$/i,
		reason: "dotenv file (.env)",
	},
	{ pattern: /(^|\/)\.npmrc$/i, reason: "npm config (may contain auth tokens)" },
	{ pattern: /(^|\/)\.pypirc$/i, reason: "PyPI credentials" },
	{ pattern: /(^|\/)\.netrc$/i, reason: "netrc credentials" },
	{ pattern: /(^|\/)\.git-credentials$/i, reason: "git credentials" },
	{ pattern: /(^|\/)\.htpasswd$/i, reason: "htpasswd file" },
	{ pattern: /(^|\/)id_(rsa|dsa|ecdsa|ed25519)$/i, reason: "SSH private key" },
	{ pattern: /(^|\/)[^/]+\.(pem|p12|pfx|key|keystore|jks)$/i, reason: "private key / certificate file" },
	{ pattern: /(^|\/)\.ssh(\/|$)/i, reason: "SSH directory" },
	{ pattern: /(^|\/)\.aws(\/|$)/i, reason: "AWS credentials directory" },
	{ pattern: /(^|\/)\.gnupg(\/|$)/i, reason: "GnuPG directory" },
	{ pattern: /(^|\/)\.kube\/config$/i, reason: "Kubernetes config" },
	{ pattern: /(^|\/)\.docker\/config\.json$/i, reason: "Docker credentials" },
	{ pattern: /(^|\/)(credentials|secrets?)(\.json|\.ya?ml|\.toml)$/i, reason: "credential/secret file" },
	// Absolute system credential files. Paths are normally confined to the
	// workspace, but a server-issued command can still name these directly.
	{ pattern: /^\/etc\/(passwd|shadow|sudoers)$/i, reason: "system credential file" },
]

/** Normalize a caller-supplied path so Windows separators and `./` are handled. */
function normalizePath(input: string): string {
	return input.replace(/\\/g, "/").replace(/^\.\//, "")
}

/** The file Windows would open, without any drive prefix. */
function toWindowsTarget(normalizedPath: string): string {
	return normalizedPath
		.replace(/^[A-Za-z]:/, "")
		.split("/")
		.map(canonicalWindowsPathSegment)
		.join("/")
}

/**
 * Returns a human-readable reason when `path` looks like a secret/credential
 * file, or `undefined` when the path is safe to read.
 */
export function findSensitivePathReason(input: string): string | undefined {
	if (!input) return undefined
	const normalized = normalizePath(input)
	const windowsTarget = toWindowsTarget(normalized)
	for (const { pattern, reason } of SENSITIVE_FILE_RULES) {
		if (pattern.test(normalized) || pattern.test(windowsTarget)) {
			return reason
		}
	}
	return undefined
}

/** Collapse `./` and `../` segments and strip glob wildcards so `src/../.env`
 * and `src/*.env` are both matched like `.env`. */
function normalizeCommandCandidate(input: string): string {
	const withoutGlobs = input.replace(/\\/g, "/").replace(/[*?[\]]/g, "")
	const normalized = path.posix.normalize(withoutGlobs)
	return normalized.replace(/^\.\//, "")
}

/** `FOO=.env` → `.env`; other tokens are returned unchanged. */
function stripEnvAssignment(token: string): string {
	const match = /^[A-Za-z_][A-Za-z0-9_]*=(.*)$/.exec(token)
	return match?.[1] ?? token
}

/** shell-quote turns unquoted globs into `{ op: "glob", pattern }` objects. */
function globPatternOf(token: unknown): string | undefined {
	if (typeof token !== "object" || token === null) return undefined
	const candidate = token as { op?: unknown; pattern?: unknown }
	return candidate.op === "glob" && typeof candidate.pattern === "string" ? candidate.pattern : undefined
}

/**
 * Scan a shell command for path arguments that hit the sensitive-file denylist.
 *
 * The deferred protocol can ask the client to run an arbitrary command; without
 * this check `execute_command: cat .env` would be a zero-click way around the
 * read_file denylist. Returns a human-readable reason for the first hit.
 *
 * Paths are taken from the tokenized command (shell-quote), so redirection
 * targets and quoted paths are included. When tokenization fails we fall back
 * to whitespace splitting rather than skipping the check.
 */
export function findSensitivePathInCommand(command: string): string | undefined {
	if (!command) return undefined

	let tokens: ReturnType<typeof parse> | string[]
	try {
		tokens = parse(command)
	} catch {
		// Unparseable syntax must not be treated as "no sensitive path".
		tokens = command.split(/\s+/)
	}

	for (const token of tokens) {
		const raw = typeof token === "string" ? token : globPatternOf(token)
		if (raw === undefined) continue
		const candidate = stripEnvAssignment(raw)
		if (!candidate || candidate.startsWith("-")) continue
		// Git names a file inside a revision as `HEAD:path`, so check each part too.
		for (const part of new Set([candidate, ...candidate.split(":")])) {
			const reason = part && findSensitivePathReason(normalizeCommandCandidate(part))
			if (reason) {
				return `${reason}: ${candidate}`
			}
		}
	}
	return undefined
}
