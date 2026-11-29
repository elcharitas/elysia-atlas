import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve, sep } from "node:path";
import type ts from "typescript";

type TypeScript = typeof ts;
export interface InferenceOptions {
	dir: string;
	entry: string;
}
interface Insertion {
	position: number;
	text: string;
}

export class InferredSource {
	readonly text: string;
	constructor(readonly original: string, readonly insertions: Insertion[]) {
		this.text = original;
		for (const insertion of [...insertions].reverse()) {
			this.text = this.text.slice(0, insertion.position) + insertion.text + this.text.slice(insertion.position);
		}
	}
	toVirtual(position: number) {
		return this.insertions.reduce((value, edit) =>
			edit.position <= position ? value + edit.text.length : value, position);
	}
	toOriginal(position: number) {
		let length = 0;
		for (const edit of this.insertions) {
			if (position < edit.position + length) break;
			if (position <= edit.position + length + edit.text.length) return edit.position;
			length += edit.text.length;
		}
		return position - length;
	}
	span(span: ts.TextSpan): ts.TextSpan {
		const start = this.toOriginal(span.start);
		return { start, length: this.toOriginal(span.start + span.length) - start };
	}
}

function uniqueName(name: string, text: string): string {
	let candidate = name;
	while (new RegExp(`\\b${candidate}\\b`).test(text)) candidate += "_";
	return candidate;
}

const specifier = (from: string, target: string) => {
	const path = relative(dirname(from), target).split(sep).join("/").replace(/\.ts$/, "");
	return JSON.stringify(path.startsWith(".") ? path : `./${path}`);
};

export function createInference(
	typescript: TypeScript,
	options: InferenceOptions,
	readFile: (file: string) => string | undefined,
) {
	const dir = resolve(options.dir);
	const entry = resolve(options.entry);
	const require = createRequire(entry);
	const packagePath = require.resolve("elysia/package.json");
	const metadata: unknown = JSON.parse(readFile(packagePath) ?? "{}");
	if (!metadata || typeof metadata !== "object" || !("version" in metadata) || typeof metadata.version !== "string") {
		throw new Error("atlas: cannot determine the installed Elysia version");
	}
	const major = Number(metadata.version.split(".")[0]);
	if (major !== 1 && major !== 2) throw new Error("atlas: automatic inference supports Elysia 1 and 2");
	const cache = new Map<string, { text: string; context: string; source: InferredSource }>();

	function parentType(file: string) {
		let folder = dirname(file);
		while (true) {
			const intercept = resolve(folder, "intercept.ts");
			if (intercept !== file && readFile(intercept) !== undefined) {
				return `ReturnType<typeof import(${specifier(file, intercept)}).default>`;
			}
			if (folder === dir) break;
			folder = dirname(folder);
		}
		return `import(${specifier(file, entry)}).${uniqueName("__AtlasParent", readFile(entry) ?? "")}`;
	}

	function applies(fileName: string) {
		const file = resolve(fileName);
		const path = relative(dir, file);
		return file === entry || (!path.startsWith(`..${sep}`) && path !== ".." && !isAbsolute(path)
			&& file.endsWith(".ts") && !file.endsWith(".d.ts") && !file.endsWith(`${sep}_atlas.ts`));
	}

	function transform(fileName: string, text: string): InferredSource {
		const file = resolve(fileName);
		if (!applies(file)) return new InferredSource(text, []);
		const context = file === entry ? "" : parentType(file);
		const previous = cache.get(file);
		if (previous?.text === text && previous.context === context) return previous.source;
		const source = typescript.createSourceFile(file, text, typescript.ScriptTarget.Latest, true);
		const insertions: Insertion[] = [];
		const appName = uniqueName("__AtlasApp", text);
		const contextName = uniqueName("__AtlasContext", text);
		if (file === entry) {
			const names = new Set<string>();
			for (const statement of source.statements) {
				if (!typescript.isImportDeclaration(statement)) continue;
				const bindings = statement.importClause?.namedBindings;
				if (!bindings || !typescript.isNamedImports(bindings)) continue;
				for (const element of bindings.elements) {
					if ((element.propertyName ?? element.name).text === "autoload") names.add(element.name.text);
				}
			}
			const parents: ts.Expression[] = [];
			let unsupportedScope = false;
			function visit(node: ts.Node) {
				if (typescript.isCallExpression(node) && typescript.isPropertyAccessExpression(node.expression)
					&& node.expression.name.text === "use") {
					const argument = node.arguments[0];
					const call = argument && typescript.isAwaitExpression(argument) ? argument.expression : argument;
					if (call && typescript.isCallExpression(call) && typescript.isIdentifier(call.expression)
						&& names.has(call.expression.text)) {
						parents.push(node.expression.expression);
						let ancestor: ts.Node | undefined = node.parent;
						while (ancestor && !typescript.isSourceFile(ancestor)) {
							if (typescript.isFunctionLike(ancestor) || typescript.isBlock(ancestor) || typescript.isClassLike(ancestor)) {
								unsupportedScope = true;
							}
							ancestor = ancestor.parent;
						}
					}
				}
				typescript.forEachChild(node, visit);
			}
			visit(source);
			const parent = parents[0];
			if (unsupportedScope) throw new Error("atlas: automatic inference currently requires a module-level autoload mount");
			if (!parent || parents.length !== 1) {
				throw new Error(`atlas: ${entry} must contain exactly one .use(await autoload(...)) mount for automatic inference`);
			}
			const valueName = uniqueName("__atlasParent", text);
			const typeName = uniqueName("__AtlasParent", text);
			insertions.push({
				position: text.length,
				text: `\nconst ${valueName} = ${parent.getText(source)};\nexport type ${typeName} = typeof ${valueName};\n`,
			});
		} else {
			for (const statement of source.statements) {
				const candidate = typescript.isExportAssignment(statement) && !statement.isExportEquals
					? statement.expression
					: typescript.isFunctionDeclaration(statement) && statement.modifiers?.some((modifier) => modifier.kind === typescript.SyntaxKind.DefaultKeyword)
						? statement : undefined;
				if (!candidate || !(typescript.isArrowFunction(candidate) || typescript.isFunctionExpression(candidate)
					|| typescript.isFunctionDeclaration(candidate))) continue;
				const parameter = candidate.parameters[0];
				if (!parameter || parameter.type || !typescript.isIdentifier(parameter.name)) continue;
				const parenthesized = !typescript.isArrowFunction(candidate)
					|| text.slice(candidate.getStart(source), parameter.getStart(source)).trimEnd().endsWith("(");
				if (!parenthesized) insertions.push({ position: parameter.getStart(source), text: "(" });
				insertions.push({ position: parameter.name.end, text: `: ${appName}${parenthesized ? "" : ")"}` });
			}
			if (insertions.length) {
				const fields = ["~Singleton", "~Definitions", "~Metadata"];
				const arguments_ = ['""', ...(major === 2 ? ['"local"'] : []),
					...fields.map((field) => `${contextName}[${JSON.stringify(field)}]`), "{}",
					`${contextName}["~Ephemeral"]`, `${contextName}["~Volatile"]`];
				insertions.push({
					position: text.length,
					text: `\ntype ${contextName} = ${context};\ntype ${appName} = import("elysia").Elysia<${arguments_.join(", ")}>;\n`,
				});
			}
		}
		const result = new InferredSource(text, insertions);
		cache.set(file, { text, context, source: result });
		return result;
	}
	return { applies, transform };
}
