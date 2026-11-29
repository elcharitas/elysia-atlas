import { expect, it } from "bun:test";
import { Elysia } from "elysia";
import { autoload } from "../src/index";
import type { AutoloadedRoutes } from "../example/inherited-routes";

it("mounts inherited routes with the installed Elysia version", async () => {
	const app = new Elysia().use(await autoload<AutoloadedRoutes>({
		dir: "./example/inherited-routes",
	}));
	type Route = typeof app["~Routes"]["admin"]["deep"]["me"]["get"];
	const input: Route["query"] = { token: "compat" };
	// @ts-expect-error The mounted route still requires its inherited input.
	const missing: Route["query"] = {};
	void missing;
	const response = await app.handle(new Request(`http://localhost/admin/deep/me?token=${input.token}`));
	const invalid = await app.handle(new Request("http://localhost/admin/deep/me"));
	expect(invalid.status).toBe(422);
	const publicResponse = await app.handle(new Request("http://localhost/public"));
	expect(publicResponse.status).toBe(200);
	expect(await publicResponse.json()).toEqual({ service: "atlas" });
	expect(response.status).toBe(200);
	expect(await response.json()).toEqual({ service: "atlas", user: "atlas:compat", token: "compat" });
});
