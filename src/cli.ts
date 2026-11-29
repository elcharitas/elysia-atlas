#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { join } from "node:path";

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		dir: { type: "string", default: "./routes" },
		output: { type: "string" },
		prefix: { type: "string" },
		contexts: { type: "boolean", default: false },
		help: { type: "boolean", default: false },
		check: { type: "boolean", default: false },
		project: { type: "string", default: "./tsconfig.json" },
		backend: { type: "string", default: "typescript" },
	},
});

if (values.help) {
	process.stdout.write("elysia-atlas [--dir ./routes] [--output ./routes.d.ts] [--prefix /api] [--contexts] [--check --project ./tsconfig.json --backend typescript|bun]\n");
} else if (values.check) {
	if (values.backend !== "typescript" && values.backend !== "bun") {
		throw new Error("atlas: --backend must be typescript or bun");
	}
	const { checkProject } = await import("./typecheck");
	process.exitCode = await checkProject(values.project, values.backend);
} else {
	const { generateTypes } = await import("./typegen");
	await generateTypes({
		dir: values.dir,
		output: values.output ?? join(values.dir, "../routes.d.ts"),
		prefix: values.prefix,
		contexts: values.contexts,
	});
}
