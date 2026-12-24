/**
 * Drop what Windows ignores when it opens one path segment: a stream suffix and
 * trailing dots or spaces. `.env::$DATA` opens `.env`, and `.git.` opens `.git`.
 * Applied on every platform so that path rules behave the same everywhere.
 */
export function canonicalWindowsPathSegment(segment: string): string {
	if (segment === "." || segment === "..") return segment
	return segment.replace(/:.*$/, "").replace(/[. ]+$/, "")
}
