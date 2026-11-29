import { describe, expect, it } from "bun:test";
import { treaty } from "@elysiajs/eden";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";
import { app } from "../example/automatic";
import { createInferenceService } from "../src/typescript";

const entry = resolve("example/automatic/index.ts");
const route = resolve("example/automatic/routes/admin/me.ts");
const publicRoute = resolve("example/automatic/routes/public/index.ts");

function editor() {
	const configPath = resolve("example/automatic/tsconfig.json");
	const config = ts.readConfigFile(configPath, ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, resolve("example/automatic"));
	const files = new Map<string, string>();
	let version = 0;
	const compilerHost = ts.createCompilerHost(parsed.options);
	const host: ts.LanguageServiceHost = {
		...compilerHost,
		writeFile: undefined,
		getCompilationSettings: () => parsed.options,
		getScriptFileNames: () => [entry],
		getScriptVersion: () => String(version),
		getProjectVersion: () => String(version),
		fileExists: (file) => files.has(resolve(file)) || ts.sys.fileExists(file),
		readFile: (file) => files.get(resolve(file)) ?? ts.sys.readFile(file),
		getScriptSnapshot(file) {
			const text = files.get(resolve(file)) ?? ts.sys.readFile(file);
			return text === undefined ? undefined : ts.ScriptSnapshot.fromString(text);
		},
	};
	const service = createInferenceService(ts, host, { entry, dir: resolve("example/automatic/routes") });
	return {
		service,
		set(file: string, text: string) {
			files.set(file, text);
			version += 1;
		},
	};
}

describe("Automatic inheritance", () => {
	it("uses the plain route syntax with parent setup and scoped guards", async () => {
		const client = treaty(app);
		const result = await client.admin.me.get({ query: { token: "automatic" } });
		expect(result.error).toBeNull();
		expect(result.data).toEqual({ service: "atlas", user: "atlas:automatic", token: "automatic" });
		const invalid = await app.handle(new Request("http://localhost/admin/me"));
		expect(invalid.status).toBe(422);
		const sibling = await client.public.get();
		expect(sibling.error).toBeNull();
		expect(sibling.data).toEqual({ service: "atlas" });
		expect((await client.health.get()).data).toBe("ok");
		const deep = await client.admin.deep.profile.get({ query: { token: "nested" } });
		expect(deep.error).toBeNull();
		expect(deep.data).toEqual({ service: "atlas", user: "atlas:nested", section: "deep" });
	});

	it("checks inherited inputs without adding parent endpoints to child routes", () => {
		function contract(client: ReturnType<typeof treaty<typeof app>>) {
			// @ts-expect-error The folder guard requires a token.
			client.admin.me.get();
			// @ts-expect-error Root routes do not become child endpoints.
			client.admin.me.health.get();
		}
		void contract;
	});

	it("shows inherited completions, hover types, and source diagnostics", () => {
		const { service, set } = editor();
		const original = readFileSync(route, "utf8");
		const text = 'export default (app) => app.get("", (context) => context.);';
		set(route, text);
		const offset = text.indexOf("context.") + "context.".length;
		const names = service.getCompletionsAtPosition(route, offset, {})?.entries.map((item) => item.name);
		expect(names).toContain("service");
		expect(names).toContain("user");
		expect(names).toContain("query");
		const invalid = 'export default (app) => app.get("", ({ user }) => user.missing);';
		set(route, invalid);
		const errors = service.getSemanticDiagnostics(route);
		expect(errors).toHaveLength(1);
		expect(errors[0]?.code).toBe(2339);
		expect(errors[0]?.start).toBe(invalid.indexOf("missing"));
		expect(errors[0]?.file?.text).toBe(invalid);
		const definitions = service.getDefinitionAtPosition(route, invalid.lastIndexOf("user."));
		expect(definitions?.some((item) => resolve(item.fileName) === route &&
			invalid.slice(item.textSpan.start, item.textSpan.start + item.textSpan.length) === "user")).toBe(true);
		const info = service.getQuickInfoAtPosition(route, invalid.indexOf("user })"));
		expect(ts.displayPartsToString(info?.displayParts)).toContain("string");
		expect(readFileSync(route, "utf8")).toBe(original);
		service.dispose();
	});

	it("keeps sibling completions scoped and updates after parent edits", () => {
		const { service, set } = editor();
		const text = 'export default app => app.get("", context => context.);';
		set(publicRoute, text);
		const offset = text.indexOf("context.") + "context.".length;
		const names = service.getCompletionsAtPosition(publicRoute, offset, {})?.entries.map((item) => item.name);
		expect(names).toContain("service");
		expect(names).not.toContain("user");
		const valid = 'export default app => app.get("", ({ service }) => service);';
		set(publicRoute, valid);
		set(entry, readFileSync(entry, "utf8").replace('"atlas" as const', "42"));
		const info = service.getQuickInfoAtPosition(publicRoute, valid.indexOf("service })"));
		expect(ts.displayPartsToString(info?.displayParts)).toContain("number");
		const span = info?.textSpan;
		expect(span && valid.slice(span.start, span.start + span.length)).toBe("service");
		service.dispose();
	});

	it("notices new ancestor intercepts in editor snapshots", () => {
		const { service, set } = editor();
		const text = 'export default (app) => app.get("", context => context.);';
		set(route, text);
		const offset = text.indexOf("context.") + "context.".length;
		expect(service.getCompletionsAtPosition(route, offset, {})?.entries.map((item) => item.name)).not.toContain("rootOnly");
		set(resolve("example/automatic/routes/intercept.ts"), 'export default (app) => app.decorate("rootOnly", true);');
		expect(service.getCompletionsAtPosition(route, offset, {})?.entries.map((item) => item.name)).toContain("rootOnly");
		service.dispose();
	});
});


it.each(["typescript", "bun"])("checks inherited and ordinary errors with %s at original locations", (backend) => {
	const folder = mkdtempSync(resolve("test/.automatic-"));
	mkdirSync(resolve(folder, "routes"));
	const text = 'export default app => app.get("", ({ service }) => service.missing);';
	writeFileSync(resolve(folder, "routes/index.ts"), text);
	writeFileSync(resolve(folder, "utility.ts"), 'export const value: number = "invalid";');
	writeFileSync(resolve(folder, "excluded.ts"), 'export const ignored: boolean = 123;');
	writeFileSync(resolve(folder, "index.ts"), `import { Elysia } from "elysia";
import { autoload } from "../../src/index";
export const app = new Elysia().decorate("service", "atlas").use(await autoload());`);
	writeFileSync(resolve(folder, "tsconfig.json"), JSON.stringify({
		extends: "../../tsconfig.json",
		compilerOptions: { incremental: true, tsBuildInfoFile: resolve(folder, "check.tsbuildinfo"), plugins: [{ name: "elysia-atlas/typescript", dir: "./routes", entry: "./index.ts" }] },
		include: ["./**/*.ts"],
		exclude: ["./excluded.ts"],
	}));
	const command = [process.execPath, "src/cli.ts", "--check", "--backend", backend, "--project", resolve(folder, "tsconfig.json")];
	const result = Bun.spawnSync(command);
	const diagnostics = result.stderr.toString();
	expect(result.exitCode).toBe(1);
	expect(diagnostics).toContain("Property 'missing' does not exist on type 'string'");
	expect(diagnostics).toContain("Type 'string' is not assignable to type 'number'");
	expect(diagnostics).toContain("utility.ts");
	expect(diagnostics).not.toContain("excluded.ts");
	expect(diagnostics).not.toContain("implicitly has an 'any' type");
	expect(diagnostics).not.toContain("__AtlasApp");
	expect(diagnostics).toContain(text);
	expect(readFileSync(resolve(folder, "routes/index.ts"), "utf8")).toBe(text);
	writeFileSync(resolve(folder, "utility.ts"), "export const value: number = 1;");
	writeFileSync(resolve(folder, "routes/index.ts"), 'export default app => app.get("", ({ service }) => service);');
	const valid = Bun.spawnSync(command);
	expect(valid.exitCode).toBe(0);
	writeFileSync(resolve(folder, "index.ts"), `import { Elysia } from "elysia";
import { autoload } from "../../src/index";
export const app = new Elysia().decorate("different", "atlas").use(await autoload());`);
	const changed = Bun.spawnSync(command);
	expect(changed.exitCode).toBe(1);
	expect(changed.stderr.toString()).toContain("Property 'service' does not exist");
	writeFileSync(resolve(folder, "index.ts"), `import { Elysia } from "elysia";
import { autoload } from "../../src/index";
import route from "./routes/index";
export const app = new Elysia().decorate("service", "atlas").use(await autoload());
void route;`);
	writeFileSync(resolve(folder, "tsconfig.json"), JSON.stringify({
		extends: "../../tsconfig.json",
		compilerOptions: { plugins: [{ name: "elysia-atlas/typescript", dir: "./routes", entry: "./index.ts" }] },
		files: ["./index.ts"],
		include: [],
	}));
	const importedValid = Bun.spawnSync(command);
	expect(importedValid.stderr.toString()).toBe("");
	expect(importedValid.exitCode).toBe(0);
	writeFileSync(resolve(folder, "routes/index.ts"), text);
	const imported = Bun.spawnSync(command);
	expect(imported.exitCode).toBe(1);
	expect(imported.stderr.toString()).toContain(text);
	expect(imported.stderr.toString()).not.toContain("utility.ts");
	if (backend === "bun") {
		const marker = resolve(folder, "executed");
		writeFileSync(resolve(folder, "routes/macro.ts"), `export function value() { Bun.write(${JSON.stringify(marker)}, "macro"); return 1; }`);
		writeFileSync(resolve(folder, "routes/index.ts"), `import { value } from "./macro" with { type: "macro" };
export default app => app.get("", () => value());`);
		const macro = Bun.spawnSync(command);
		expect(macro.exitCode).toBe(1);
		expect(macro.stderr.toString()).toContain("does not execute macro imports");
		expect(existsSync(marker)).toBe(false);
	}
	rmSync(folder, { recursive: true, force: true });
});


it.each(["typescript", "bun"])("checks ordinary projects, settings, and missing references with %s", (backend) => {
	const folder = mkdtempSync(resolve("test/.project-check-"));
	const configPath = resolve(folder, "tsconfig.json");
	const config = {
		compilerOptions: {
			strict: true,
			skipLibCheck: true,
			types: [],
			target: "ESNext",
			module: "ESNext",
			moduleResolution: "bundler",
			composite: true,
			incremental: true,
		},
		include: ["./*.ts"],
		exclude: ["./excluded.ts"],
	};
	writeFileSync(configPath, JSON.stringify(config));
	writeFileSync(resolve(folder, "index.ts"), "export const value: number = 1;");
	writeFileSync(resolve(folder, "utility.ts"), 'export const invalid: number = "wrong";');
	writeFileSync(resolve(folder, "excluded.ts"), 'export const ignored: boolean = 1;');
	const command = [process.execPath, "src/cli.ts", "--check", "--backend", backend, "--project", folder];
	const invalid = Bun.spawnSync(command);
	expect(invalid.exitCode).toBe(1);
	expect(invalid.stderr.toString()).toContain("utility.ts");
	expect(invalid.stderr.toString()).not.toContain("excluded.ts");
	writeFileSync(resolve(folder, "utility.ts"), "export const valid: number = 2;");
	const valid = Bun.spawnSync(command);
	expect(valid.stderr.toString()).toBe("");
	expect(valid.exitCode).toBe(0);
	expect(existsSync(resolve(folder, "tsconfig.tsbuildinfo"))).toBe(false);
	expect(existsSync(resolve(folder, "tsconfig.atlas.tsbuildinfo"))).toBe(backend === "typescript");
	expect(existsSync(resolve(folder, "index.js"))).toBe(false);
	writeFileSync(resolve(folder, "utility.ts"), 'export const changed: number = "invalid again";');
	const changed = Bun.spawnSync(command);
	expect(changed.exitCode).toBe(1);
	expect(changed.stderr.toString()).toContain("utility.ts");
	writeFileSync(resolve(folder, "utility.ts"), "export const fixed: number = 3;");
	expect(Bun.spawnSync(command).exitCode).toBe(0);
	writeFileSync(configPath, JSON.stringify({ ...config, references: [{ path: "./missing-project" }] }));
	const missing = Bun.spawnSync(command);
	expect(missing.exitCode).toBe(1);
	expect(missing.stderr.toString()).toContain("missing-project");
	writeFileSync(configPath, '{ "compilerOptions": { "target": "not-a-target" } }');
	expect(Bun.spawnSync(command).exitCode).toBe(1);
	rmSync(folder, { recursive: true, force: true });
});

it("keeps Bun check artifacts in memory and rejects macro execution", () => {
	const folder = mkdtempSync(resolve("test/.bun-check-"));
	const marker = resolve(folder, "executed");
	writeFileSync(resolve(folder, "macro.ts"), `export function value() { Bun.write(${JSON.stringify(marker)}, "macro"); return 1; }`);
	writeFileSync(resolve(folder, "index.ts"), `import { value } from "./macro" with { type: "macro" };
import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "runtime");
export const result: number = value();`);
	writeFileSync(resolve(folder, "tsconfig.json"), JSON.stringify({
		extends: "../../tsconfig.json", include: ["./*.ts"],
		compilerOptions: { outDir: "./emitted" },
	}));
	const result = Bun.spawnSync([process.execPath, "src/cli.ts", "--check", "--backend", "bun", "--project", folder]);
	expect(result.stderr.toString()).toContain("does not execute macro imports");
	expect(result.exitCode).toBe(1);
	expect(existsSync(marker)).toBe(false);
	expect(existsSync(resolve(folder, "emitted"))).toBe(false);
	writeFileSync(resolve(folder, "index.ts"), `import { writeFileSync } from "node:fs";
writeFileSync(${JSON.stringify(marker)}, "runtime");
export const result: number = 1;`);
	const valid = Bun.spawnSync([process.execPath, "src/cli.ts", "--check", "--backend", "bun", "--project", folder]);
	expect(valid.stderr.toString()).toBe("");
	expect(valid.exitCode).toBe(0);
	expect(existsSync(marker)).toBe(false);
	expect(existsSync(resolve(folder, "emitted"))).toBe(false);
	rmSync(folder, { recursive: true, force: true });
});
