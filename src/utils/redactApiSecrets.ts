/**
 * Removes likely API key material from strings before logging or surfacing errors.
 */

// A credential has a digit, "=" or mixed case or is long, unlike the words of "basic usage" or "bearer token".
const BEARER_RE = /\b(?:[Bb]earer|BEARER)\s+(?=\S*(?:[\d=]|[a-z][A-Z]|\S{24}))[A-Za-z0-9\-._~+/=]{8,}/g
// Keys such as sk-ant-api03-... and sk-proj-... contain dashes.
const SK_PREFIX_RE = /\bsk-(?:[A-Za-z0-9_-]{20,}|[A-Za-z0-9]{8,}(?![\w-]))/g
const AWS_ACCESS_KEY_RE = /\bAKIA[0-9A-Z]{16}\b/g
const GOOGLE_API_KEY_RE = /\bAIza[A-Za-z0-9\-_]{35}\b/g
const BASIC_AUTH_RE = /\b(?:[Bb]asic|BASIC)\s+(?=\S*(?:[\d=]|[a-z][A-Z]|\S{24}))[A-Za-z0-9+/=]{8,}/g

export function redactApiSecrets(text: string): string {
	if (!text) {
		return text
	}
	let s = text
	s = s.replace(BEARER_RE, "Bearer [REDACTED]")
	s = s.replace(SK_PREFIX_RE, "sk-[REDACTED]")
	s = s.replace(AWS_ACCESS_KEY_RE, "AKIA[REDACTED]")
	s = s.replace(GOOGLE_API_KEY_RE, "AIza[REDACTED]")
	s = s.replace(BASIC_AUTH_RE, "Basic [REDACTED]")
	s = s.replace(
		/\b(api[_-]?key|apikey|authorization|x-api-key)\s*[=:]\s*["']?(?:(?:Bearer|Basic|Token)\s+)?[^\s"'<>\r\n]{6,}/gi,
		"$1=[REDACTED]",
	)
	return s
}

export function redactApiSecretsFromErrorMessage(err: unknown): string {
	if (err instanceof Error) {
		return redactApiSecrets(err.message)
	}
	return redactApiSecrets(String(err))
}
