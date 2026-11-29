import { treaty } from "@elysiajs/eden";
import type { AutoloadedRoutes } from "../../example/inherited-routes";
import { route } from "../../example/inherited-routes/admin/deep/_atlas";
import { route as publicRoute } from "../../example/inherited-routes/public/_atlas";

route((app) => app.get("", ({ service, user, query }) => {
	const literal: "atlas" = service;
	const derived: string = user;
	const token: string = query.token;
	// @ts-expect-error Unknown fields must stay unavailable.
	query.missing;
	return { literal, derived, token };
}));

publicRoute((app) => app.get("", (context) => {
	// @ts-expect-error Siblings do not inherit admin context.
	context.user;
	return context.service;
}));

function checkClient(client: ReturnType<typeof treaty<AutoloadedRoutes>>) {
	// @ts-expect-error Inherited query schema requires a token.
	client.admin.deep.me.get();
	// @ts-expect-error Inherited query schema rejects the wrong type.
	client.admin.deep.me.get({ query: { token: 123 } });
}
void checkClient;
