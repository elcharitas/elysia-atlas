import { dirname, resolve } from "node:path";
import ts from "typescript";
import { createInference, type InferredSource } from "./inference";
import { inferenceOptions, mapDiagnostic } from "./inference-utils";

export async function checkProject(project: string): Promise<number> {
	const path = resolve(project);
	const config = ts.readConfigFile(path, ts.sys.readFile);
	if (config.error) {
		process.stderr.write(ts.flattenDiagnosticMessageText(config.error.messageText, "\n") + "\n");
		return 1;
	}
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, dirname(path));
	const plugins = Array.isArray(parsed.options.plugins) ? parsed.options.plugins.filter(
		(plugin: unknown) => typeof plugin === "object" && plugin !== null && "name" in plugin && plugin.name === "elysia-atlas/typescript",
	) : [];
	if (plugins.length !== 1) throw new Error("atlas: configure one elysia-atlas/typescript plugin in the project");
	const options = inferenceOptions(plugins[0], dirname(path));
	const inference = createInference(ts, options, ts.sys.readFile);
	const sources = new Map<string, InferredSource>();
	const compilerOptions = { ...parsed.options, noEmit: true, incremental: false, composite: false };
	const host = ts.createCompilerHost(compilerOptions);
	const originalRead = host.readFile.bind(host);
	host.readFile = (file) => {
		const text = originalRead(file);
		if (text === undefined) return undefined;
		const source = inference.transform(file, text);
		sources.set(resolve(file), source);
		return source.text;
	};
	const program = ts.createProgram({ rootNames: parsed.fileNames, options: compilerOptions, host });
	const diagnostics = [...parsed.errors, ...ts.getPreEmitDiagnostics(program)].map((diagnostic) =>
		mapDiagnostic(ts, diagnostic, (file, text) => sources.get(resolve(file)) ?? inference.transform(file, text)),
	);
	if (diagnostics.length) process.stderr.write(ts.formatDiagnosticsWithColorAndContext(diagnostics, {
		getCanonicalFileName: (file) => file,
		getCurrentDirectory: ts.sys.getCurrentDirectory,
		getNewLine: () => ts.sys.newLine,
	}));
	return diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ? 1 : 0;
}
