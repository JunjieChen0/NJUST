import { describe, it, expect } from "vitest"

import { applyChunksToContent, ApplyPatchError, processAllHunks } from "../apply"
import type { UpdateFileChunk } from "../parser"

describe("apply-patch apply", () => {
	describe("processAllHunks", () => {
		const replace = (from: string, to: string): UpdateFileChunk => ({
			changeContext: null,
			oldLines: [from],
			newLines: [to],
			isEndOfFile: false,
		})

		it("combines several updates of the same file", async () => {
			const changes = await processAllHunks(
				[
					{ type: "UpdateFile", path: "a.txt", movePath: null, chunks: [replace("one", "1")] },
					{ type: "UpdateFile", path: "a.txt", movePath: null, chunks: [replace("two", "2")] },
				],
				async () => "one\ntwo\n",
			)

			expect(changes).toHaveLength(1)
			expect(changes[0]).toMatchObject({ originalContent: "one\ntwo\n", newContent: "1\n2\n" })
		})

		it.each([
			["a differently written path", { path: "src/a.txt", movePath: null }, "./src/a.txt", { path: "src/a.txt" }],
			["a moved file", { path: "a.txt", movePath: "b.txt" }, "b.txt", { path: "a.txt", movePath: "b.txt" }],
		])("combines updates of %s", async (_case, first, secondPath, expected) => {
			const changes = await processAllHunks(
				[
					{ type: "UpdateFile", ...first, chunks: [replace("one", "1")] },
					{ type: "UpdateFile", path: secondPath, movePath: null, chunks: [replace("two", "2")] },
				],
				async () => "one\ntwo\n",
			)

			expect(changes).toHaveLength(1)
			expect(changes[0]).toMatchObject({ ...expected, newContent: "1\n2\n" })
		})

		it.each([
			["deletes the target in between", { type: "DeleteFile" as const, path: "b.txt" }],
			["swaps two files", { type: "UpdateFile" as const, path: "b.txt", movePath: "a.txt", chunks: [] }],
		])("rejects a patch that moves a file twice and %s", async (_case, between) => {
			const move = (path: string, movePath: string) => ({
				type: "UpdateFile" as const,
				path,
				movePath,
				chunks: [],
			})

			await expect(
				processAllHunks([move("a.txt", "tmp.txt"), between, move("tmp.txt", "b.txt")], async () => "x\n"),
			).rejects.toThrow("Cannot move tmp.txt to b.txt")
		})

		it("updates a file that the same patch creates", async () => {
			const changes = await processAllHunks(
				[
					{ type: "AddFile", path: "a.txt", contents: "one\ntwo\n" },
					{ type: "UpdateFile", path: "a.txt", movePath: null, chunks: [replace("two", "2")] },
				],
				async () => {
					throw new Error("ENOENT")
				},
			)

			expect(changes).toEqual([{ type: "add", path: "a.txt", newContent: "one\n2\n" }])
		})

		it("keeps the content of a file that is only renamed", async () => {
			const changes = await processAllHunks(
				[{ type: "UpdateFile", path: "a.txt", movePath: "b.txt", chunks: [] }],
				async () => "no newline at the end",
			)

			expect(changes[0]).toMatchObject({ movePath: "b.txt", newContent: "no newline at the end" })
		})

		it("keeps the edited content when a later part only renames the file", async () => {
			const update = { type: "UpdateFile", path: "a.txt" } as const
			const changes = await processAllHunks(
				[
					{ ...update, movePath: null, chunks: [] },
					{ ...update, movePath: "b.txt", chunks: [] },
				],
				async () => "",
			)

			expect(changes).toHaveLength(1)
			expect(changes[0]).toMatchObject({ movePath: "b.txt", newContent: "" })
		})
	})

	describe("applyChunksToContent", () => {
		it("should apply simple replacement", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["foo", "bar"],
					newLines: ["foo", "baz"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\nbaz\n")
		})

		it("should keep Windows line endings", () => {
			const chunks: UpdateFileChunk[] = [
				{ changeContext: null, oldLines: ["bar"], newLines: ["baz", "qux"], isEndOfFile: false },
			]
			expect(applyChunksToContent("foo\r\nbar\r\n", "test.txt", chunks)).toBe("foo\r\nbaz\r\nqux\r\n")
		})

		it("should apply insertion", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["foo"],
					newLines: ["foo", "inserted"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\ninserted\nbar\n")
		})

		it("should apply deletion", () => {
			const original = "foo\nbar\nbaz\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["foo", "bar"],
					newLines: ["foo"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\nbaz\n")
		})

		it("should apply multiple chunks", () => {
			const original = "foo\nbar\nbaz\nqux\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["foo", "bar"],
					newLines: ["foo", "BAR"],
					isEndOfFile: false,
				},
				{
					changeContext: null,
					oldLines: ["baz", "qux"],
					newLines: ["baz", "QUX"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\nBAR\nbaz\nQUX\n")
		})

		it("should use context to find location", () => {
			const original = "class Foo:\n    def bar(self):\n        pass\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: "def bar(self):",
					oldLines: ["        pass"],
					newLines: ["        return 123"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.py", chunks)
			expect(result).toBe("class Foo:\n    def bar(self):\n        return 123\n")
		})

		it("should throw when context not found", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: "nonexistent",
					oldLines: ["foo"],
					newLines: ["baz"],
					isEndOfFile: false,
				},
			]
			expect(() => applyChunksToContent(original, "test.txt", chunks)).toThrow(ApplyPatchError)
			expect(() => applyChunksToContent(original, "test.txt", chunks)).toThrow("Failed to find context")
		})

		it("should throw when old lines not found", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["nonexistent"],
					newLines: ["baz"],
					isEndOfFile: false,
				},
			]
			expect(() => applyChunksToContent(original, "test.txt", chunks)).toThrow(ApplyPatchError)
			expect(() => applyChunksToContent(original, "test.txt", chunks)).toThrow("Failed to find expected lines")
		})

		it("should handle pure addition (empty oldLines)", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: [],
					newLines: ["added"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			// Pure addition goes at the end
			expect(result).toBe("foo\nbar\nadded\n")
		})

		it("should handle isEndOfFile flag", () => {
			const original = "foo\nbar\nbaz\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["baz"],
					newLines: ["BAZ", "qux"],
					isEndOfFile: true,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\nbar\nBAZ\nqux\n")
		})

		it("should handle interleaved changes", () => {
			const original = "a\nb\nc\nd\ne\nf\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["a", "b"],
					newLines: ["a", "B"],
					isEndOfFile: false,
				},
				{
					changeContext: null,
					oldLines: ["d", "e"],
					newLines: ["d", "E"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("a\nB\nc\nd\nE\nf\n")
		})

		it("should preserve trailing newline in result", () => {
			const original = "foo\nbar"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["bar"],
					newLines: ["baz"],
					isEndOfFile: false,
				},
			]
			const result = applyChunksToContent(original, "test.txt", chunks)
			// Should add trailing newline
			expect(result).toBe("foo\nbaz\n")
		})

		it("should handle trailing empty line in pattern", () => {
			const original = "foo\nbar\n"
			const chunks: UpdateFileChunk[] = [
				{
					changeContext: null,
					oldLines: ["foo", "bar", ""],
					newLines: ["foo", "baz", ""],
					isEndOfFile: false,
				},
			]
			// Should still work by stripping trailing empty
			const result = applyChunksToContent(original, "test.txt", chunks)
			expect(result).toBe("foo\nbaz\n")
		})
	})
})
