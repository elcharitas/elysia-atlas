export default (app) => app.get("", ({ service, user, query }) => ({
	service,
	user,
	token: query.token,
}));
