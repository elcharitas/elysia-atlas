import { describe, expect, it } from "bun:test";
import { treaty } from "@elysiajs/eden";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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


it("fails the check command on invalid inherited fields at original locations", () => {
	const folder = mkdtempSync(resolve("test/.automatic-"));
	mkdirSync(resolve(folder, "routes"));
	const text = 'export default app => app.get("", ({ service }) => service.missing);';
	writeFileSync(resolve(folder, "routes/index.ts"), text);
	writeFileSync(resolve(folder, "index.ts"), `import { Elysia } from "elysia";
import { autoload } from "../../src/index";
export const app = new Elysia().decorate("service", "atlas").use(await autoload());`);
	writeFileSync(resolve(folder, "tsconfig.json"), JSON.stringify({
		extends: "../../tsconfig.json",
		compilerOptions: { plugins: [{ name: "elysia-atlas/typescript", dir: "./routes", entry: "./index.ts" }] },
		include: ["./**/*.ts"],
	}));
	const result = Bun.spawnSync([process.execPath, "src/cli.ts", "--check", "--project", resolve(folder, "tsconfig.json")]);
	const diagnostics = result.stderr.toString();
	expect(result.exitCode).toBe(1);
	expect(diagnostics).toContain("Property 'missing' does not exist on type 'string'");
	expect(diagnostics).not.toContain("implicitly has an 'any' type");
	expect(diagnostics).not.toContain("__AtlasApp");
	expect(readFileSync(resolve(folder, "routes/index.ts"), "utf8")).toBe(text);
	rmSync(folder, { recursive: true, force: true });
});
