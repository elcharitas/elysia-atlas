import { route } from "./_atlas";

export default route((app) => app.get("", ({ service, user, query }) => ({
	service,
	user,
	token: query.token,
})));
