import { t } from "elysia";

export default (app) => app
	.guard({ query: t.Object({ token: t.String() }) })
	.derive(({ service, query }) => ({ user: `${service}:${query.token}` }));
