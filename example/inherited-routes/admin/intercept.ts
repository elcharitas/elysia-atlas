import { t } from "elysia";
import { intercept } from "./_atlas";

export default intercept((app) => app
	.guard({ query: t.Object({ token: t.String() }) })
	.derive(({ service, query }) => ({ user: `${service}:${query.token}` })));
