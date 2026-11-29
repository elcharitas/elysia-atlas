import { route } from "./_atlas";

export default route((app) => app.get("", ({ service }) => ({ service })));
