import { resolve } from "node:path";
import type ts from "typescript";
import type { InferenceOptions, InferredSource } from "./inference";

export function inferenceOptions(value: unknown, root: string): InferenceOptions {
	if (!value || typeof value !== "object" || !("dir" in value) || !("entry" in value)
		|| typeof value.dir !== "string" || typeof value.entry !== "string") {
		throw new Error("atlas: automatic inference requires string dir and entry options");
	}
	return { dir: resolve(root, value.dir), entry: resolve(root, value.entry) };
}

export function mapDiagnostic<T extends ts.Diagnostic>(
	typescript: typeof ts,
	diagnostic: T,
	transform: (file: string, text: string) => InferredSource,
): T {
	const file = diagnostic.file;
	if (!file || diagnostic.start === undefined) return diagnostic;
	const source = transform(file.fileName, file.text);
	const relatedInformation = diagnostic.relatedInformation?.map((value) => mapDiagnostic(typescript, value, transform));
	if (source.insertions.length === 0) return { ...diagnostic, relatedInformation };
	const start = source.toOriginal(diagnostic.start);
	return {
		...diagnostic,
		relatedInformation,
		start,
		length: source.toOriginal(diagnostic.start + (diagnostic.length ?? 0)) - start,
		file: typescript.createSourceFile(file.fileName, source.original, typescript.ScriptTarget.Latest, true),
	};
}

