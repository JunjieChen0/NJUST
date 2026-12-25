/** Column of `name` as a whole word, so `t` in `let t = 1` is not found inside `let`. -1 when absent. */
export function findNameColumn(lineText: string, name: string): number {
	if (!name) return -1
	for (let from = lineText.indexOf(name); from !== -1; from = lineText.indexOf(name, from + 1)) {
		const before = lineText[from - 1]
		const after = lineText[from + name.length]
		if (!(before && /\w/.test(before)) && !(after && /\w/.test(after))) return from
	}
	return -1
}
