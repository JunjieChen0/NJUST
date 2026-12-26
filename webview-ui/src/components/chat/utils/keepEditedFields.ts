/** The saved values, except for the fields that were changed since `submitted`, the last known state. */
export function keepEditedFields<T extends object>(current: T, submitted: T, saved: T): T {
	const edited = Object.entries(current).filter(([field, value]) => value !== submitted[field as keyof T])
	return { ...saved, ...Object.fromEntries(edited) }
}
