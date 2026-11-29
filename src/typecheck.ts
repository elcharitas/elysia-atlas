import { dirname, join, resolve } from "node:path";
import ts from "typescript";
import { createInference, InferredSource } from "./inference";
import { inferenceOptions, mapDiagnostic } from "./inference-utils";

export async function checkProject(project: string, backend: "typescript" | "bun" = "typescript"): Promise<number> {
	const target = resolve(project);
	const path = ts.sys.directoryExists(target) ? join(target, "tsconfig.json") : target;
	const configErrors: ts.Diagnostic[] = [];
	const parsed = ts.getParsedCommandLineOfConfigFile(path, { noEmit: true }, {
		...ts.sys,
		onUnRecoverableConfigFileDiagnostic: (diagnostic) => configErrors.push(diagnostic),
	});
	const formatHost: ts.FormatDiagnosticsHost = {
		getCanonicalFileName: (file) => file,
		getCurrentDirectory: ts.sys.getCurrentDirectory,
		getNewLine: () => ts.sys.newLine,
	};
	if (!parsed) {
		process.stderr.write(ts.formatDiagnosticsWithColorAndContext(configErrors, formatHost));
		return 1;
	}
	const plugins = Array.isArray(parsed.options.plugins) ? parsed.options.plugins.filter(
		(plugin: unknown) => typeof plugin === "object" && plugin !== null && "name" in plugin
			&& plugin.name === "elysia-atlas/typescript",
	) : [];
	if (plugins.length > 1) throw new Error("atlas: configure at most one elysia-atlas/typescript plugin in the project");
	const compilerOptions = { ...parsed.options };
	const incremental = compilerOptions.incremental === true || compilerOptions.composite === true;
	if (incremental) {
		const base = ts.getTsBuildInfoEmitOutputFilePath(compilerOptions) ?? `${path}.tsbuildinfo`;
		compilerOptions.tsBuildInfoFile = base.endsWith(".tsbuildinfo")
			? `${base.slice(0, -".tsbuildinfo".length)}.atlas.tsbuildinfo`
			: `${base}.atlas.tsbuildinfo`;
	}
	const host = incremental
		? ts.createIncrementalCompilerHost(compilerOptions)
		: ts.createCompilerHost(compilerOptions);
	const originalRead = host.readFile.bind(host);
	const contents = new Map<string, string | undefined>();
	const readFile = (file: string) => {
		const name = resolve(file);
		if (contents.has(name)) return contents.get(name);
		const text = originalRead(file);
		contents.set(name, text);
		return text;
	};
	const inference = plugins.length
		? createInference(ts, inferenceOptions(plugins[0], dirname(path)), readFile)
		: undefined;
	const sources = new Map<string, InferredSource>();
	host.readFile = (file) => {
		const text = readFile(file);
		if (text === undefined || !inference?.applies(file)) return text;
		const source = inference.transform(file, text);
		if (source.insertions.length) sources.set(resolve(file), source);
		return source.text;
	};
	if (backend === "bun") {
		const { checkWithBun } = await import("./check-bun");
		const options = plugins.length ? inferenceOptions(plugins[0], dirname(path)) : undefined;
		return checkWithBun(path, parsed, options, host.readFile, sources, formatHost);
	}
	const programOptions = {
		rootNames: parsed.fileNames,
		options: compilerOptions,
		projectReferences: parsed.projectReferences,
		configFileParsingDiagnostics: parsed.errors,
		host,
	};
	const builder = incremental ? ts.createIncrementalProgram(programOptions) : undefined;
	const program = builder ?? ts.createProgram(programOptions);
	const checked = [
		...program.getConfigFileParsingDiagnostics(),
		...program.getOptionsDiagnostics(),
		...program.getSyntacticDiagnostics(),
		...program.getGlobalDiagnostics(),
		...program.getSemanticDiagnostics(),
		...(compilerOptions.declaration || compilerOptions.composite ? program.getDeclarationDiagnostics() : []),
	];
	if (builder) checked.push(...builder.emit().diagnostics);
	const diagnostics = ts.sortAndDeduplicateDiagnostics(checked).map((diagnostic) => mapDiagnostic(
		ts, diagnostic, (file, text) => sources.get(resolve(file)) ?? new InferredSource(text, []),
	));
	if (diagnostics.length) {
		process.stderr.write(ts.formatDiagnosticsWithColorAndContext(diagnostics, formatHost));
	}
	return diagnostics.some((diagnostic) => diagnostic.category === ts.DiagnosticCategory.Error) ? 1 : 0;
}
