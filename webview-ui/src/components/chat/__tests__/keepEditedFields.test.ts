import { keepEditedFields } from "../utils/keepEditedFields"

describe("keepEditedFields", () => {
	it("keeps a value that was typed while the previous one was being saved", () => {
		const submitted = { key: "A", url: "http://a" }
		const saved = { key: "stored", url: "http://a" }

		expect(keepEditedFields(submitted, submitted, saved)).toEqual(saved)
		expect(keepEditedFields({ key: "B", url: "http://a" }, submitted, saved)).toEqual({ key: "B", url: "http://a" })
	})
})
