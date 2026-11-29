import { Elysia } from "elysia";
import { autoload } from "../../src/index";
import type { AutoloadedRoutes } from "./routes";

export const app = new Elysia()
	.decorate("service", "atlas" as const)
	.get("/health", () => "ok" as const)
	.use(await autoload<AutoloadedRoutes>({
		dir: "./example/automatic/routes",
		typegen: "./example/automatic/routes.d.ts",
	}));
