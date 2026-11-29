#!/usr/bin/env bun
import { parseArgs } from "node:util";
import { join } from "node:path";
import { generateTypes } from "./typegen";

const { values } = parseArgs({
	args: process.argv.slice(2),
	options: {
		dir: { type: "string", default: "./routes" },
		output: { type: "string" },
		prefix: { type: "string" },
		contexts: { type: "boolean", default: false },
		help: { type: "boolean", default: false },
	},
});

if (values.help) {
	process.stdout.write("elysia-atlas [--dir ./routes] [--output ./routes.d.ts] [--prefix /api] [--contexts]\n");
} else {
	await generateTypes({
		dir: values.dir,
		output: values.output ?? join(values.dir, "../routes.d.ts"),
		prefix: values.prefix,
		contexts: values.contexts,
	});
}
