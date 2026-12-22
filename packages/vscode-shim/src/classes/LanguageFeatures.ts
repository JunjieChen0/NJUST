/**
 * Language feature classes for the VSCode API mock
 *
 * The CLI has no editor, so providers registered through the mock never run. These
 * classes exist because vscode-languageclient extends them, and the extension reads
 * the enums, while the bundle is being loaded and activated.
 */

import { NamedError } from "@njust-ai/types"

import type { IPosition, IRange, IUri } from "../types.js"
import type { Location } from "./Additional.js"

export enum SymbolKind {
	File = 0,
	Module = 1,
	Namespace = 2,
	Package = 3,
	Class = 4,
	Method = 5,
	Property = 6,
	Field = 7,
	Constructor = 8,
	Enum = 9,
	Interface = 10,
	Function = 11,
	Variable = 12,
	Constant = 13,
	String = 14,
	Number = 15,
	Boolean = 16,
	Array = 17,
	Object = 18,
	Key = 19,
	Null = 20,
	EnumMember = 21,
	Struct = 22,
	Event = 23,
	Operator = 24,
	TypeParameter = 25,
}

export class CompletionItem {
	constructor(
		public label: string,
		public kind?: number,
	) {}
}

export class DocumentLink {
	constructor(
		public range: IRange,
		public target?: IUri,
	) {}
}

export class CodeAction {
	constructor(
		public title: string,
		public kind?: unknown,
	) {}
}

export class CallHierarchyItem {
	constructor(
		public kind: SymbolKind,
		public name: string,
		public detail: string,
		public uri: IUri,
		public range: IRange,
		public selectionRange: IRange,
	) {}
}

export class TypeHierarchyItem extends CallHierarchyItem {}

export class SymbolInformation {
	constructor(
		public name: string,
		public kind: SymbolKind,
		public containerName: string,
		public location: Location,
	) {}
}

export class InlayHint {
	constructor(
		public position: IPosition,
		public label: string | unknown[],
		public kind?: number,
	) {}
}

export class SemanticTokensLegend {
	constructor(
		public tokenTypes: string[],
		public tokenModifiers: string[] = [],
	) {}
}

export class CancellationError extends NamedError {
	constructor() {
		super("Canceled")
	}
}

export class TaskGroup {
	static readonly Clean = new TaskGroup("clean", "Clean")
	static readonly Build = new TaskGroup("build", "Build")
	static readonly Rebuild = new TaskGroup("rebuild", "Rebuild")
	static readonly Test = new TaskGroup("test", "Test")

	constructor(
		public readonly id: string,
		public readonly label: string,
	) {}
}
