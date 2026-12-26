// Agent-facing prompt templates — Chinese strings are intentionally kept in Chinese
// to match Cangjie compiler error output and provide context to the LLM.
// Do NOT i18n these strings; they target the AI agent, not the VS Code UI.
/** Pre-baked one-line API hints for std roots — avoids extra corpus hits for common imports. */
export const STDLIB_API_SIGNATURE_HINTS: Record<string, string> = {
	"std.collection":
		"ArrayList<T>, HashMap<K,V>, HashSet<T>, TreeMap<K,V>; HashMap 常要求 K <: Hashable & Equatable<K>，TreeMap 常要求 K <: Comparable<K>",
	"std.io": "InputStream, OutputStream, 读写与缓冲",
	"std.fs": "路径与文件系统遍历",
	"std.net": "TCP/UDP/Unix Socket；HTTP 在 stdx.net.http",
	"std.sync": "Mutex, Condition, Atomic*, synchronized",
	"std.time": "日期时间与 Duration",
	"std.math": "常用数学函数与常量",
	"std.regex": "Regex 构造与匹配",
	"std.console": "Console.stdIn / Console.stdOut / Console.stdErr；println、readln 无需 import",
	"std.convert": "Parsable（parse / tryParse）与 Formattable（format）",
	"std.unittest": "@Test, @TestCase, @Assert",
	"std.objectpool": "对象池借还与复用策略",
	"std.unicode": "Unicode 字符分类、规范化与编码处理",
	"std.random": "随机数与采样",
	"std.process": "子进程与参数",
	"std.env": "环境变量、命令行参数、工作目录、标准流",
	"std.reflect": "反射与 Annotation",
	"std.sort": "排序算法",
	"std.binary": "字节与Endian",
	"std.ast": "宏与 AST 构造",
	"std.crypto": "摘要与对称算法入口",
	"std.database": "SQL 访问抽象",
	"std.core": "自动导入核心类型",
	"std.deriving": "派生宏（如 Equatable）",
	"std.overflow": "防溢出算术",
}

/**
 * Parameter-level API signatures for the top-20 highest-misuse stdlib APIs.
 * These are injected when the corresponding import is detected.
 * Modules covered here are also exempt from search gate warnings.
 */
export const STDLIB_CRITICAL_SIGNATURES: Record<string, string> = {
	"std.collection": [
		"class ArrayList<T> { init(); init(capacity: Int64); func add(T): Unit; func add(T, at!: Int64): Unit; func get(Int64): ?T; operator [](Int64): T; operator [](Int64, value!: T): Unit; prop size: Int64; func remove(at!: Int64): T; func iterator(): Iterator<T> }",
		"For ArrayList mutation, use add(element) or add(element, at: index); do not borrow append/insert from another language.",
		"class HashMap<K, V> where K <: Hashable & Equatable<K> { init(); func add(K, V): Option<V>; func get(K): ?V; func contains(K): Bool; func remove(K): Option<V>; operator [](K): V; operator [](K, value!: V): Unit; prop size: Int64 }",
		"For HashMap count-update examples, prefer get(...) plus add(...) after reading add/get evidence; use map[key] = value only when operator [](K, value!: V) evidence is explicitly cited.",
		"For HashMap.get, missing-key defaults, ??, Some, None, or getOrDefault, cite std.core Option evidence together with std.collection evidence before reporting.",
		"HashMap.add evidence reports must not evaluate let/var mutability semantics from examples, reference-type text, or the absence/presence of a mut word. Say only: var follows the samples; no let/var semantic conclusion is made here.",
		"中文注意：HashMap 样例使用 var 或 HashMap 是引用类型，都不能推出任何 let/var 必然结论。不能推出 `可以断言 add 必须 var`、`HashMap 变量必须用 var`、`let 不能调用 add`、`let 可以调用 add`、`let 可调 add`、`let 就足够`、`let 也可行`、`let 更推荐`、`不需要 var` 或 `add 是 mut 方法`；只能说 var follows samples unless a compiler diagnostic or API signature proves more.",
		"class HashSet<T> where T <: Hashable & Equatable<T> { init(); func add(T): Bool; func contains(T): Bool; func remove(T): Bool; prop size: Int64 }",
		"class TreeMap<K, V> where K <: Comparable<K> { init(); func add(K, V): Option<V>; func get(K): ?V; prop size: Int64 }",
	].join("\n"),
	"std.io": [
		"interface InputStream { func read(buffer: Array<Byte>): Int64 }",
		"interface OutputStream { func write(buffer: Array<Byte>): Unit; func flush(): Unit }",
		"class ByteBuffer <: InputStream & OutputStream & Seekable { init() }",
		"class BufferedInputStream<T> { init(T) }; class BufferedOutputStream<T> { init(T) }",
		"class StringReader<T> where T <: InputStream { init(T); func readln(): ?String; func readToEnd(): String }",
		"class StringWriter<T> where T <: OutputStream { init(T); func write(String): Unit; func writeln(String): Unit; func flush(): Unit }",
		"func readToEnd<T>(T): Array<Byte>; func readString<T>(T): String",
	].join("\n"),
	"std.fs": [
		"class File { static func readFrom(path: String): Array<Byte>; static func readFrom(path: Path): Array<Byte>; static func writeTo(path: String, bytes: Array<Byte>): Unit; static func writeTo(path: Path, bytes: Array<Byte>): Unit; init(path: String, mode: OpenMode); init(path: Path, mode: OpenMode); func close(): Unit }",
		"class Path { init(String); func toString(): String }",
		"Text file pattern: let bytes = File.readFrom(path); let text = String.fromUtf8(bytes).",
	].join("\n"),
	"std.sync": [
		"class Mutex { init(); func lock(): Unit; func unlock(): Unit; func tryLock(): Bool; func condition(): Condition } // 不是泛型类，不包装数据",
		"class AtomicInt64 { init(Int64); func load(): Int64; func store(Int64): Unit; func fetchAdd(Int64): Int64; func compareAndSwap(Int64, Int64): Bool }",
		"class AtomicBool { init(Bool); func load(): Bool; func store(Bool): Unit }",
		"synchronized(mutex) { ... } // 语言关键字，退出代码块时自动解锁",
	].join("\n"),
	"std.regex": [
		"class Regex { init(pattern: String); init(pattern: String, flags: Array<RegexFlag>); func matches(input: String): Bool; func find(input: String, group!: Bool = false): Option<MatchData>; func findAll(input: String, group!: Bool = false): Array<MatchData>; func replaceAll(input: String, replacement: String): String; func split(input: String): Array<String> }",
		"struct MatchData { func matchString(): String; func matchPosition(): Position; func groupCount(): Int64 }",
		'Use raw string patterns like #"\\d+"# and match on Some(md)/None before calling md.matchString().',
		"Do not invent a default MatchData constructor for Regex.find defaults; return a default String or other domain value via match/?? instead.",
	].join("\n"),
	"std.console":
		"class Console { static prop stdIn: ConsoleReader; static prop stdOut: ConsoleWriter; static prop stdErr: ConsoleWriter }\nConsole.stdIn.readln(): ?String\n无需 import: println(T), print(T), eprintln(T), readln(): String",
	"std.convert": [
		"interface Parsable<T> { static func parse(String): T; static func tryParse(String): ?T } // Int64, Float64, Bool 等；parse 失败时抛异常",
		'interface Formattable { func format(fmt: String): String } // 3.14159.format(".2") == "3.14"',
		'字符串插值: "value = ${expr}" — expr 须实现 ToString',
	].join("\n"),
	"std.unittest": [
		"@Test — 标记测试类",
		"@TestCase — 标记测试方法",
		"@Assert(condition) — 断言宏",
		"@Expect(condition) — 非致命断言",
		"@Timeout[Duration.second * 3] — 超时限制",
	].join("\n"),
	"std.random": [
		"class Random { init(); init(seed: UInt64); func nextInt64(): Int64; func nextInt64(bound: Int64): Int64; func nextFloat64(): Float64; func nextBool(): Bool }",
	].join("\n"),
	"std.math": [
		"func abs(Int64): Int64; func abs(Float64): Float64",
		"func min<T>(T, T): T where T <: Comparable<T>; func max<T>(T, T): T where T <: Comparable<T>",
		"func sqrt(Float64): Float64; func pow(Float64, Float64): Float64",
		"Float64.getPI(): Float64; Float64.getE(): Float64",
	].join("\n"),
	"std.time": [
		"struct DateTime { static func now(timeZone!: TimeZone = TimeZone.Local): DateTime; static func nowUTC(): DateTime; static func parse(value: String): DateTime; static func parse(value: String, format: String): DateTime; func format(pattern: String): String; prop year: Int64; prop month: Month; prop monthValue: Int64; prop dayOfMonth: Int64; prop hour: Int64; prop minute: Int64; prop second: Int64; prop nanosecond: Int64 }",
		"class TimeZone { static func load(name: String): TimeZone }",
		"struct MonoTime { static func now(): MonoTime }",
		"Use DateTime.nowUTC() for UTC time and TimeZone.load(name) before DateTime.now(timeZone!: zone).",
	].join("\n"),
	"std.process": [
		"func execute(command: String, args: Array<String>): Int64",
		"func executeWithOutput(command: String, args: Array<String>): (Int64, Array<Byte>, Array<Byte>)",
		"func launch(command: String, args: Array<String>): SubProcess",
		"class SubProcess { func wait(timeout!: ?Duration = None): Int64; func waitOutput(): (Int64, Array<Byte>, Array<Byte>) }",
		"Stdout/stderr are bytes; convert with String.fromUtf8(bytes). Avoid POSIX-only sample commands such as sleep on Windows.",
	].join("\n"),
	"std.core": [
		"enum Option<T> { Some(T) | None }; ?T is equivalent to Option<T>.",
		"Option<T>.getOrDefault(other: () -> T): T",
		"Option<T>.getOrThrow(): T; throws NoneValueException when the value is None.",
		"Option<T>.getOrThrow(exception: () -> Exception): T",
		"Option<T>.isNone(): Bool; Option<T>.isSome(): Bool",
		"Prefer match (opt) { case Some(v) => ...; case None => ... } when absence is expected.",
	].join("\n"),
	"std.env": [
		"func getVariable(key: String): ?String",
		"func setVariable(key: String, value: String): Unit",
		"func getWorkingDirectory(): Path",
	].join("\n"),
}
