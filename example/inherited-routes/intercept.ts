import { intercept } from "./_atlas";

export default intercept((app) => app.decorate("service", "atlas" as const));
