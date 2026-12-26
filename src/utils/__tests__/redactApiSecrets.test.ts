import { redactApiSecrets } from "../redactApiSecrets"

describe("redactApiSecrets", () => {
	it.each([
		["sk-ant-api03-", "AbCd_1234-efgh5678IJKL"],
		["sk-proj-", "AbCd_1234-efgh5678IJKL"],
		["sk-or-v1-", "0123456789abcdef0123456789abcdef"],
		["sk-", "abcdefgh12345678"],
	])("removes a key that starts with %s", (prefix, value) => {
		expect(redactApiSecrets(`key ${prefix}${value} end`)).toBe("key sk-[REDACTED] end")
	})

	it.each(["Bearer abc12345", "Basic dXNlcjpwYXNz", "Token ghp_abc123"])(
		"removes the credential of the header %s",
		(value) => {
			expect(redactApiSecrets(`Authorization: ${value}`)).toBe("Authorization=[REDACTED]")
		},
	)

	it("removes credentials outside a header", () => {
		expect(redactApiSecrets("Basic dXNlcjpwYXNz, Bearer eyJhbGciOi.J9")).toBe("Basic [REDACTED], Bearer [REDACTED]")
	})

	it.each(["# Basic usage", "Basic authentication", "the bearer token expired", "class sk-container-id"])(
		"keeps ordinary text: %s",
		(text) => {
			expect(redactApiSecrets(text)).toBe(text)
		},
	)
})
