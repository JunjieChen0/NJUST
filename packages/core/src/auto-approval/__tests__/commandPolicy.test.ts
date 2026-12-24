import { describe, expect, it } from "vitest"

import { isIrreversibleCommand, mayWriteFiles, needsConfirmationInBypass } from "../commandPolicy.js"

describe("isIrreversibleCommand", () => {
	it.each([
		"rm -rf src",
		"rm src -rf",
		'rm "-rf" src',
		"sudo rm -rf src",
		"npm test && rm -r build",
		"rm *",
		"Remove-Item -Recurse -Force src",
		"Remove-Item src -Recurse",
		"ri -r src",
		"rmdir /s /q src",
		"rd/s/q src",
		"cmd /c rd /s src",
		"del /s /q src",
		"del *.ts",
		"git reset --hard HEAD~1",
		"git -C . reset --hard",
		'git -C "my repo" reset --hard',
		"git -c a=b --no-pager reset --hard",
		"git clean -fdx",
		"git push -f",
		"git push origin main --force",
		"git push origin +main",
		"git push origin --delete release",
		"git checkout -- .",
		"git checkout .",
		"git restore src/a.ts",
		"git branch -D main",
		"git stash clear",
		"find . -name x -delete",
		"truncate -s 0 a.txt",
		"Format-Volume -DriveLetter D",
		"format D:",
		"powershell -enc AAAA",
		"chmod -R 777 .",
		'psql -c "DROP TABLE users"',
		":(){ :|:& };:",
		"/bin/rm -rf build",
		"/usr/bin/git reset --hard",
		"sudo /usr/bin/find . -delete",
		"./bin/rm *",
		"\\rm -rf build",
		"'/bin/rm' -rf build",
		"C:\\tools\\git.exe push --force",
		'"C:\\Program Files\\Git\\cmd\\git.exe" reset --hard',
		'"/usr/bin/find" . -delete',
		'& "C:\\Windows\\System32\\format.com" D:',
		"[High risk] Confirm before running this command:\ngit reset --hard\n\nReasons: x",
	])("requires confirmation for %s", (command) => {
		expect(isIrreversibleCommand(command)).toBe(true)
	})

	it.each([
		"rm a.txt",
		"rm foo-r.txt",
		"rm /s/foo",
		"del a.txt",
		'del"C:\\a b"',
		"Remove-Item a.txt",
		"Remove-Item a.txt -Confirm:$false",
		'echo "rm important.txt"',
		"git commit -am x",
		"git commit -m 'fix: rm unused'",
		"docker run --rm image",
		"npm run format",
		"npm run rm-cache",
		"git push origin main",
		"git push --force-with-lease origin x",
		"git push --force-if-includes",
		"git push --follow-tags",
		"git checkout -b feat/x",
		"git restore --staged a.ts",
		"git branch -d merged",
		"git clean -n",
		"git reset --soft HEAD~1",
		"truncate -s 100 a",
		"powershell -ExecutionPolicy Bypass -File x.ps1",
		"git show HEAD:src/rm.ts",
		"/bin/rm a.txt",
		"cat docs/git/reset.md",
		"ls /usr/lib/git-core",
		"node scripts/format.js d:",
	])("does not interrupt %s", (command) => {
		expect(isIrreversibleCommand(command)).toBe(false)
	})

	it("stays fast on repetitive input up to the segment limit", () => {
		const startedAt = performance.now()
		for (const token of ["rm ", "rm -a ", "git ", "git -c ", "git push x ", "find x "]) {
			expect(isIrreversibleCommand(token.repeat(Math.floor(8_000 / token.length)))).toBe(false)
		}
		expect(performance.now() - startedAt).toBeLessThan(2_000)
	})

	it("asks about a segment too long to check, but not about long multi-line scripts", () => {
		expect(isIrreversibleCommand(`echo ${"x".repeat(10_000)}`)).toBe(true)
		expect(isIrreversibleCommand("echo hello\n".repeat(5_000))).toBe(false)
	})
})

describe("needsConfirmationInBypass", () => {
	it.each([
		"rm a.txt",
		"/bin/rm a.txt",
		"del a.txt",
		'del"C:\\a b"',
		"rmdir empty",
		"Remove-Item a.txt",
		"npm test && rm a.txt",
		'bash -c "rm a.txt"',
		"git rm a.txt",
		"git commit -am x",
		"git -C repo commit",
		'"C:\\Program Files\\Git\\cmd\\git.exe" commit -m x',
		"git add . && git commit -m x",
		"git reset --hard",
	])("asks before %s", (command) => {
		expect(needsConfirmationInBypass(command)).toBe(true)
	})

	it.each([
		"git status",
		"git log --grep commit",
		"git commit-graph verify",
		"git push origin main",
		"docker run --rm image",
		"npm run rm-cache",
		"npm run format",
		"cat src/rm.ts",
		"echo hello",
	])("does not interrupt %s", (command) => {
		expect(needsConfirmationInBypass(command)).toBe(false)
	})
})

describe("mayWriteFiles", () => {
	it.each([
		"git log > .git/hooks/pre-commit",
		"git log >> a",
		"git log 2> a",
		"git log &> a",
		"git log 2>&1 > a",
		"git log > nul.txt",
		"git log > /dev/null.txt",
		"git log --grep='> a'",
		'git log "a\\" > x "',
		'git log ^" > a ^"',
		"git log --output=a",
		"git log --output a",
		'git log --out"put"=a',
		"git log --out^put=a",
		"git format-patch --output-directory=a",
		"git diff --ext-diff",
	])("flags %s", (command) => {
		expect(mayWriteFiles(command)).toBe(true)
	})

	it.each([
		"git log 2>&1 | head",
		"git log > /dev/null 2>&1",
		"git log 2>/dev/null",
		"git log > NUL",
		"git log > $null",
		'git log --format="%an > %s"',
		"git log --output-indicator-new=x",
		"git log < in.txt",
		"dotnet build --output dist",
	])("accepts %s", (command) => {
		expect(mayWriteFiles(command)).toBe(false)
	})
})
