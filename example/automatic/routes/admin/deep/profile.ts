export default (app) => app.get("", ({ service, user, section }) => ({
	service,
	user,
	section,
}));
