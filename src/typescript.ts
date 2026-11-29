import { resolve } from "node:path";
import type ts from "typescript";
import { createInference, type InferenceOptions } from "./inference";
import { inferenceOptions, mapDiagnostic } from "./inference-utils";

export function createInferenceService(
	typescript: typeof ts,
	host: ts.LanguageServiceHost,
	options: InferenceOptions,
	original = typescript.createLanguageService(host),
): ts.LanguageService {
	const read = (file: string) => {
		const snapshot = host.getScriptSnapshot(file);
		return snapshot?.getText(0, snapshot.getLength()) ?? host.readFile?.(file);
	};
	const inference = createInference(typescript, options, read);
	const source = (file: string) => inference.transform(file, read(file) ?? "");
	const virtualHost: ts.LanguageServiceHost = {
		getCompilationSettings: () => host.getCompilationSettings(),
		getScriptFileNames: () => host.getScriptFileNames(),
		getScriptVersion: (file) => inference.applies(file)
			? `${host.getScriptVersion(file)}:${source(file).insertions.map((edit) => edit.text).join("")}`
			: host.getScriptVersion(file),
		getScriptSnapshot(file) {
			const text = read(file);
			return text === undefined ? undefined : typescript.ScriptSnapshot.fromString(inference.transform(file, text).text);
		},
		getCurrentDirectory: () => host.getCurrentDirectory(),
		getDefaultLibFileName: (settings) => host.getDefaultLibFileName(settings),
		fileExists: (file) => host.fileExists(file),
		readFile: read,
		directoryExists: host.directoryExists?.bind(host),
		getDirectories: host.getDirectories?.bind(host),
		realpath: host.realpath?.bind(host),
		useCaseSensitiveFileNames: host.useCaseSensitiveFileNames?.bind(host),
		getNewLine: host.getNewLine?.bind(host),
		getProjectVersion: host.getProjectVersion?.bind(host),
		getTypeRootsVersion: host.getTypeRootsVersion?.bind(host),
		getCancellationToken: host.getCancellationToken?.bind(host),
	};
	const service = typescript.createLanguageService(virtualHost);
	const position = (file: string, value: number) => source(file).toVirtual(value);
	const definition = <T extends ts.DefinitionInfo>(value: T): T => ({
		...value, textSpan: source(value.fileName).span(value.textSpan),
		contextSpan: value.contextSpan && source(value.fileName).span(value.contextSpan),
	});
	const diagnostics = <T extends ts.Diagnostic>(values: readonly T[]) => values.map((value) => mapDiagnostic(
		typescript, value, (file) => source(file),
	));
	const overrides: Partial<ts.LanguageService> = {
		getSemanticDiagnostics: (file) => diagnostics(service.getSemanticDiagnostics(file)),
		getSyntacticDiagnostics: (file) => diagnostics(service.getSyntacticDiagnostics(file)),
		getSuggestionDiagnostics: (file) => diagnostics(service.getSuggestionDiagnostics(file)),
		getQuickInfoAtPosition(file, offset) {
			const value = service.getQuickInfoAtPosition(file, position(file, offset));
			return value && { ...value, textSpan: source(file).span(value.textSpan) };
		},
		getCompletionsAtPosition(file, offset, preferences, formatting) {
			const value = service.getCompletionsAtPosition(file, position(file, offset), preferences, formatting);
			return value && { ...value,
				optionalReplacementSpan: value.optionalReplacementSpan && source(file).span(value.optionalReplacementSpan),
				entries: value.entries.map((entry) => ({ ...entry,
					replacementSpan: entry.replacementSpan && source(file).span(entry.replacementSpan),
				})),
			};
		},
		getCompletionEntryDetails(file, offset, ...args) {
			const value = service.getCompletionEntryDetails(file, position(file, offset), ...args);
			return value && { ...value, codeActions: undefined };
		},
		getSignatureHelpItems(file, offset, preferences) {
			const value = service.getSignatureHelpItems(file, position(file, offset), preferences);
			return value && { ...value, applicableSpan: source(file).span(value.applicableSpan) };
		},
		getDefinitionAtPosition: (file, offset) =>
			service.getDefinitionAtPosition(file, position(file, offset))?.map(definition),
		getTypeDefinitionAtPosition: (file, offset) =>
			service.getTypeDefinitionAtPosition(file, position(file, offset))?.map(definition),
		getDefinitionAndBoundSpan(file, offset) {
			const value = service.getDefinitionAndBoundSpan(file, position(file, offset));
			return value && { ...value, textSpan: source(file).span(value.textSpan), definitions: value.definitions?.map(definition) };
		},
		dispose() {
			service.dispose();
			original.dispose();
		},
	};
	return new Proxy(original, {
		get(target, key) {
			const value = Reflect.get(overrides, key) ?? Reflect.get(target, key);
			return typeof value === "function" ? value.bind(target) : value;
		},
	});
}

export default function init(modules: { typescript: typeof ts }): ts.server.PluginModule {
	return {
		create(info) {
			const configFile = info.project.getCompilerOptions().configFilePath;
			const root = typeof configFile === "string" ? resolve(configFile, "..") : info.project.getCurrentDirectory();
			const options = inferenceOptions(info.config, root);
			return createInferenceService(modules.typescript, info.languageServiceHost, options, info.languageService);
		},
	};
}
