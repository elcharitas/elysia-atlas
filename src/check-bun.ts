import { resolve } from "node:path";
import ts from "typescript";
import { InferredSource, type InferenceOptions } from "./inference";
import { mapDiagnostic } from "./inference-utils";

interface NativeMessage {
	message: string;
	level: string;
	position?: { file: string; offset: number; length: number } | null;
	notes?: NativeMessage[];
}

export async function checkWithBun(
	path: string,
	parsed: ts.ParsedCommandLine,
	inference: InferenceOptions | undefined,
	readFile: (file: string) => string | undefined,
	sources: Map<string, InferredSource>,
	formatHost: ts.FormatDiagnosticsHost,
): Promise<number> {
	if (Bun.semver.satisfies(Bun.version, ">=1.4.3") === false) {
		throw new Error("atlas: the Bun backend requires Bun 1.4.3 or newer");
	}
	if (parsed.errors.length) {
		process.stderr.write(ts.formatDiagnosticsWithColorAndContext(parsed.errors, formatHost));
		return 1;
	}
	const files: Record<string, string> = {};
	if (inference) {
		const candidates = new Set([
			inference.entry,
			...new Bun.Glob("**/*.ts").scanSync({ cwd: inference.dir, absolute: true, onlyFiles: true }),
		]);
		for (const file of candidates) {
			const text = readFile(file);
			if (text !== undefined && sources.has(resolve(file))) files[file] = text;
		}
	}
	if (parsed.fileNames.length === 0) return 0;
	const config: Bun.BuildConfig & { check: boolean } = {
		entrypoints: parsed.fileNames,
		tsconfig: path,
		target: "bun",
		packages: "external",
		files,
		check: true,
		throw: false,
		plugins: [{
			name: "atlas-check-only",
			setup(build) {
				build.onLoad({ filter: /\.[cm]?[jt]sx?$/ }, ({ path: file }) => {
					const text = readFile(file);
					if (text === undefined || (!text.includes("with") && !text.includes("assert"))) return;
					const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true);
					for (const statement of source.statements) {
						if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue;
						if (statement.attributes?.elements.some((attribute) => attribute.name.text === "type"
							&& ts.isStringLiteral(attribute.value) && attribute.value.text === "macro")) {
							throw new Error(`atlas: the Bun check backend does not execute macro imports (${file}); use --backend typescript`);
						}
					}
				});
			},
		}],
	};
	const result = await Bun.build(config);
	const diagnostic = (message: NativeMessage): ts.Diagnostic => {
		const position = message.position;
		const text = position ? readFile(position.file) : undefined;
		const match = /^TS(\d+):\s*/.exec(message.message);
		return {
			category: message.level === "error" ? ts.DiagnosticCategory.Error
				: message.level === "warning" ? ts.DiagnosticCategory.Warning : ts.DiagnosticCategory.Message,
			code: match ? Number(match[1]) : 0,
			messageText: match ? message.message.slice(match[0].length) : message.message,
			file: position && text !== undefined ? ts.createSourceFile(position.file, text, ts.ScriptTarget.Latest, true) : undefined,
			start: position?.offset,
			length: position?.length,
			relatedInformation: message.notes?.map(diagnostic),
		};
	};
	const diagnostics = result.logs.map((message) => mapDiagnostic(ts, diagnostic(message), (file, text) => {
		return sources.get(resolve(file)) ?? new InferredSource(text, []);
	}));
	if (diagnostics.length) process.stderr.write(ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost));
	return result.success ? 0 : 1;
}
