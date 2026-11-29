import { cpSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { globSync } from "glob";
import ts from "typescript";
import { createInference } from "../src/inference";

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: { incremental: { type: "boolean", default: false } },
});
const root = process.cwd();
const snapshot = mkdtempSync(resolve(".atlas-check-benchmark-"));
try {
	for (const folder of ["src", "test", "example"]) {
		cpSync(resolve(folder), resolve(snapshot, folder), { recursive: true });
	}
	for (const file of ["package.json", "tsconfig.json", "tsconfig.test.json", "tsconfig.compat.json"]) {
		cpSync(resolve(file), resolve(snapshot, file));
	}
	symlinkSync(resolve("node_modules"), resolve(snapshot, "node_modules"), "dir");
	const dir = resolve(snapshot, "example/automatic/routes");
	const entry = resolve(snapshot, "example/automatic/index.ts");
	const inputs = new Map([entry, ...globSync("**/*.ts", { cwd: dir, absolute: true })]
		.map((file) => [file, ts.sys.readFile(file)] as const));
	const inference = createInference(ts, { dir, entry }, (file) => inputs.get(resolve(file)) ?? ts.sys.readFile(file));
	for (const [file, text] of inputs) {
		if (text !== undefined) writeFileSync(file, inference.transform(file, text).text);
	}
	let atlasProject = resolve("tsconfig.test.json");
	const tscFlags: string[] = [];
	const bunFlags: string[] = [];
	if (values.incremental) {
		atlasProject = resolve(snapshot, "atlas-project.json");
		writeFileSync(atlasProject, JSON.stringify({
			extends: resolve("tsconfig.test.json"),
			compilerOptions: {
				incremental: true,
				tsBuildInfoFile: resolve(snapshot, "atlas.tsbuildinfo"),
				plugins: [{ name: "elysia-atlas/typescript", dir: resolve("example/automatic/routes"), entry: resolve("example/automatic/index.ts") }],
			},
		}));
		tscFlags.push("--incremental", "--tsBuildInfoFile", resolve(snapshot, "tsc.tsbuildinfo"));
		bunFlags.push("--incremental");
	}
	const commands = [
		{ name: "Atlas TypeScript", command: [process.execPath, resolve("src/cli.ts"), "--check", "--project", atlasProject] },
		{ name: "Atlas Bun", command: [process.execPath, resolve("src/cli.ts"), "--check", "--backend", "bun", "--project", atlasProject] },
		{ name: "tsc", command: ["node", resolve("node_modules/typescript/bin/tsc"), "--noEmit", "--project", resolve(snapshot, "tsconfig.test.json"), ...tscFlags] },
		{ name: "bun check", command: [process.execPath, "check", "--no-script", "--project", resolve(snapshot, "tsconfig.test.json"), ...bunFlags] },
	];
	const samples = commands.map(() => [] as number[]);
	for (let round = 0; round < 8; round += 1) {
		for (let offset = 0; offset < commands.length; offset += 1) {
			const index = (round + offset) % commands.length;
			const item = commands[index];
			if (!item) throw new Error("Missing benchmark command");
			const start = performance.now();
			const result = Bun.spawnSync(item.command, { cwd: root, env: { ...process.env, NO_COLOR: "1" } });
			const elapsed = performance.now() - start;
			if (result.exitCode !== 0) {
				throw new Error(`${item.name} failed: ${result.stdout.toString()}${result.stderr.toString()}`);
			}
			if (round) samples[index]?.push(elapsed);
		}
	}
	const config = ts.readConfigFile("tsconfig.test.json", ts.sys.readFile);
	const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, root);
	const results = commands.map((item, index) => {
		const values = samples[index]?.sort((a, b) => a - b) ?? [];
		return { name: item.name, medianMs: values[Math.floor(values.length / 2)], samplesMs: values };
	});
	process.stdout.write(JSON.stringify({
		typescript: ts.version, bun: Bun.version, bunTypescript: process.versions.typescript,
		platform: process.platform, architecture: process.arch,
		node: Bun.spawnSync(["node", "--version"]).stdout.toString().trim(),
		projectFiles: parsed.fileNames.length, runs: 7, incremental: values.incremental, results,
		workload: "Entire library, examples, and tests. Atlas includes inference; baselines receive identical pre-transformed route source. Fresh processes, warm filesystem cache, rotated sequential order. Incremental mode enables separate warm build-info caches for Atlas and tsc; Bun never writes build-info.",
	}, null, 2) + "\n");

} finally {
	rmSync(snapshot, { recursive: true, force: true });
}
