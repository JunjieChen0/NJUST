import { describe, it, expect } from "vitest"

import { containsDangerousSubstitution, getCommandDecision } from "../commands.js"

describe("containsDangerousSubstitution", () => {
	describe("zsh array assignments (should NOT be flagged)", () => {
		it("should return false for files=(a b c)", () => {
			expect(containsDangerousSubstitution("files=(a b c)")).toBe(false)
		})

		it("should return false for var=(item1 item2)", () => {
			expect(containsDangerousSubstitution("var=(item1 item2)")).toBe(false)
		})

		it("should return false for x=(hello)", () => {
			expect(containsDangerousSubstitution("x=(hello)")).toBe(false)
		})
	})

	describe("zsh process substitution (should be flagged)", () => {
		it("should return true for standalone =(whoami)", () => {
			expect(containsDangerousSubstitution("=(whoami)")).toBe(true)
		})

		it("should return true for =(ls) with leading space", () => {
			expect(containsDangerousSubstitution(" =(ls)")).toBe(true)
		})

		it("should return true for echo =(cat /etc/passwd)", () => {
			expect(containsDangerousSubstitution("echo =(cat /etc/passwd)")).toBe(true)
		})
	})
})

describe("getCommandDecision", () => {
	it("should auto_approve array assignment command with wildcard allowlist", () => {
		const command = 'files=(a.ts b.ts); for f in "${files[@]}"; do echo "$f"; done'
		const result = getCommandDecision(command, ["*"])
		expect(result).toBe("auto_approve")
	})
})

describe("getCommandDecision — allowlisted commands that write files", () => {
	const allowed = ["git log", "git diff", "git show"]

	it.each([
		"git log > .git/hooks/pre-commit",
		"git log --output=package.json",
		'git log "--output=x"',
		"git diff --ext-diff",
		"git diff && git log > x",
	])("asks before %s", (command) => {
		expect(getCommandDecision(command, allowed)).toBe("ask_user")
	})

	it.each(["git log --oneline", "git log 2>&1", "git diff > /dev/null"])("still approves %s", (command) => {
		expect(getCommandDecision(command, allowed)).toBe("auto_approve")
	})

	it("keeps the denylist ahead of the write check", () => {
		expect(getCommandDecision("git push > out.txt", allowed, ["git push"])).toBe("auto_deny")
	})

	it("leaves wildcard users unaffected", () => {
		expect(getCommandDecision("npm test > out.txt", ["*"])).toBe("auto_approve")
	})
})

describe("containsDangerousSubstitution — node -e one-liner false positive regression", () => {
	const nodeOneLiner = `node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('prd.json','utf8'));const allowed=new Set(['pending','in-progress','complete','blocked']);const bad=(p.items||[]).filter(i=>!allowed.has(i.status));console.log('meta.status',p.meta?.status);console.log('workstreams', (p.workstreams||[]).length);console.log('items', (p.items||[]).length);console.log('statusCounts', (p.items||[]).reduce((a,i)=>(a[i.status]=(a[i.status]||0)+1,a),{}));console.log('invalidStatuses', bad.length);if(bad.length){console.log(bad.map(i=>i.id+':'+i.status).join('\\\\n'));process.exit(2);} "`

	it("should NOT flag the complex node -e one-liner as dangerous substitution", () => {
		expect(containsDangerousSubstitution(nodeOneLiner)).toBe(false)
	})
})

describe("containsDangerousSubstitution — arrow function patterns (should NOT be flagged)", () => {
	it("should return false for node -e with simple arrow function", () => {
		expect(containsDangerousSubstitution(`node -e "const a=(b)=>b"`)).toBe(false)
	})

	it("should return false for node -e with spaced arrow function", () => {
		expect(containsDangerousSubstitution(`node -e "const fn = (x) => x * 2"`)).toBe(false)
	})

	it("should return false for node -e with arrow function in method chain", () => {
		expect(containsDangerousSubstitution(`node -e "arr.filter(i=>!set.has(i))"`)).toBe(false)
	})
})

describe("containsDangerousSubstitution — true positives still caught", () => {
	it("should flag dangerous parameter expansion ${var@P}", () => {
		expect(containsDangerousSubstitution('echo "${var@P}"')).toBe(true)
	})

	it("should flag here-string with command substitution <<<$(…)", () => {
		expect(containsDangerousSubstitution("cat <<<$(whoami)")).toBe(true)
	})

	it("should flag indirect variable reference ${!var}", () => {
		expect(containsDangerousSubstitution("echo ${!prefix}")).toBe(true)
	})

	it("should flag zsh process substitution =(…) at start of token", () => {
		expect(containsDangerousSubstitution("echo =(cat /etc/passwd)")).toBe(true)
	})

	it("should flag zsh glob qualifier with code execution", () => {
		expect(containsDangerousSubstitution("ls *(e:whoami:)")).toBe(true)
	})
})

describe("getCommandDecision — integration with dangerous substitution checks", () => {
	const allowedCommands = ["node", "echo"]

	it("should auto-approve the complex node -e one-liner when node is allowed", () => {
		const nodeOneLiner = `node -e "const fs=require('fs');const p=JSON.parse(fs.readFileSync('prd.json','utf8'));const allowed=new Set(['pending','in-progress','complete','blocked']);const bad=(p.items||[]).filter(i=>!allowed.has(i.status));console.log('meta.status',p.meta?.status);console.log('workstreams', (p.workstreams||[]).length);console.log('items', (p.items||[]).length);console.log('statusCounts', (p.items||[]).reduce((a,i)=>(a[i.status]=(a[i.status]||0)+1,a),{}));console.log('invalidStatuses', bad.length);if(bad.length){console.log(bad.map(i=>i.id+':'+i.status).join('\\\\n'));process.exit(2);} "`

		expect(getCommandDecision(nodeOneLiner, allowedCommands)).toBe("auto_approve")
	})

	it("should ask user for echo $(whoami) because subshell whoami is not in the allowlist", () => {
		expect(getCommandDecision("echo $(whoami)", allowedCommands)).toBe("ask_user")
	})

	it("should ask user for dangerous parameter expansion even when command is allowed", () => {
		expect(getCommandDecision('echo "${var@P}"', allowedCommands)).toBe("ask_user")
	})
})

describe("long or nested commands", () => {
	it.each([
		["unclosed expansions with an operator", "${="],
		["unclosed expansions with a transformation", "${@P"],
		["unclosed arithmetic", "$(("],
		["unclosed zsh substitutions", "(=("],
		["digits", "1"],
	])("checks 60 KB of %s without freezing", (_name, part) => {
		const command = `echo ${part.repeat(60_000 / part.length)}`
		const start = performance.now()

		getCommandDecision(command, ["echo"])

		expect(performance.now() - start).toBeLessThan(2_000)
	})

	it.each(["1>&2>&3", "12>&34>&5", ">&2", "2>&1"])("keeps treating %s as a redirection", (redirection) => {
		expect(getCommandDecision(`git status ${redirection}`, ["*"], ["rm"])).toBe("auto_approve")
	})

	it("ignores spaces around list entries", () => {
		expect(getCommandDecision("rm -rf build", ["*"], ["rm "])).toBe("auto_deny")
		expect(getCommandDecision("git status", [" git "], [])).toBe("auto_approve")
	})

	it.each(["echo $((1)); rm x; echo $((2))", "echo $((1)) && rm x && echo $((2))", "echo $(( (1+2)*3 )); rm x"])(
		"finds a denied command next to arithmetic in %s",
		(command) => {
			expect(getCommandDecision(command, ["*"], ["rm"])).toBe("auto_deny")
		},
	)
})
