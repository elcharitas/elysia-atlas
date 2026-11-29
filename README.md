# elysia-atlas

Advanced file-system router for [ElysiaJS](https://elysiajs.com/) featuring **automatic type generation** and **strict type inference**.

<div align="center">

[![npm](https://img.shields.io/npm/v/elysia-atlas?logo=npm&style=flat&labelColor=000&color=3b82f6)](https://www.npmjs.org/package/elysia-atlas)
[![npm downloads](https://img.shields.io/npm/dw/elysia-atlas?logo=npm&style=flat&labelColor=000&color=3b82f6)](https://www.npmjs.org/package/elysia-atlas)
[![GitHub License](https://img.shields.io/github/license/elcharitas/elysia-atlas?logo=github&style=flat&labelColor=000&color=3b82f6)](https://github.com/elcharitas/elysia-atlas/blob/main/LICENSE)
[![GitHub stars](https://img.shields.io/github/stars/elcharitas/elysia-atlas?logo=github&style=flat&labelColor=000&color=3b82f6)](https://github.com/elcharitas/elysia-atlas/stargazers)
[![Bundlephobia](https://img.shields.io/bundlephobia/minzip/elysia-atlas?logo=npm&style=flat&labelColor=000&color=3b82f6)](https://bundlephobia.com/package/elysia-atlas)
[![Bun](https://img.shields.io/badge/Bun-%3E%3D1.3.0-black?logo=bun&style=flat&labelColor=000&color=3b82f6)](https://bun.sh)

</div>

## Installation

```bash
bun add elysia-atlas
```

## Quick Start

### 1. Register the plugin

```typescript
import { Elysia } from "elysia";
import { autoload } from "elysia-atlas";

const app = new Elysia()
    .use(await autoload())
    .listen(3000);

// Export type for Eden or strict type safety
export type App = typeof app;
```

> [!IMPORTANT]
> It's important to use `await` when registering the plugin.

### 2. Create routes

Create a `routes` directory and add your endpoints. Each file must export a default function that accepts an Elysia instance.

```typescript
// routes/index.ts
import { Elysia } from "elysia";

export default (app: Elysia) => app.get("/", () => "Hello World");
```

## Strict Type Generation

`elysia-atlas` can automatically generate a type definition file that aggregates all your route types. This ensures your main `App` type includes every route defined in your file system, enabling full type safety for [Eden](https://elysiajs.com/eden/overview.html) clients.

### Configuration

Enable `typegen` in the plugin options:

```typescript
const app = new Elysia()
    .use(await autoload({
        typegen: true // Generates routes.d.ts in the parent of the routes dir
    }))
```

### Usage

The generated `routes.d.ts` allows you to cast your app to include all autoloaded routes.

```typescript
import { Elysia } from "elysia";
import { autoload } from "elysia-atlas";
import type { AutoloadedRoutes } from "./routes"; // Generated file

const app = new Elysia()
    .use(await autoload<AutoloadedRoutes>({ typegen: true }));

export type App = typeof app;
```

Now `App` contains the type definitions for every route in your `routes` directory.

## Routing Patterns

Files are mapped to routes based on their path relative to the `dir` option.

| File Path | Route Path |
| --- | --- |
| `routes/index.ts` | `/` |
| `routes/users.ts` | `/users` |
| `routes/posts/index.ts` | `/posts` |
| `routes/settings/profile.ts` | `/settings/profile` |

## Intercepts

Define an `intercept.ts` file in any route directory to intercept all routes in that directory and its subdirectories. Intercept files export a default function that receives an Elysia instance, just like route files.

Intercepts are ideal for applying authentication checks, logging, or any logic that should run before handling requests for a group of routes.

### Basic Usage

```
routes/
├── intercept.ts        ← applies to ALL routes
├── index.ts
├── users.ts
└── admin/
    ├── intercept.ts    ← applies to /admin/* routes (stacks on root intercept)
    ├── settings.ts
    └── analytics/
        └── overview.ts
```

```typescript
// routes/intercept.ts — root-level intercept (logging, headers, etc.)
import type { Elysia } from "elysia";

export default <T extends Elysia>(app: T) =>
    app.onBeforeHandle(({ set }) => {
        set.headers["X-Request-Time"] = new Date().toISOString();
    });
```

```typescript
// routes/admin/intercept.ts — auth check for admin routes
import type { Elysia } from "elysia";

export default <T extends Elysia>(app: T) =>
    app.onBeforeHandle(({ headers, set }) => {
        if (!headers.authorization) {
            set.status = 401;
            return { error: "Unauthorized" };
        }
    });
```

### How It Works

- **Intercept files are not registered as routes** — `intercept.ts` is excluded from both route loading and type generation.
- **Intercepts stack from parent to child** — a route at `admin/settings.ts` receives the root `intercept.ts` first, then `admin/intercept.ts`.
- **Same export pattern as routes** — the default export receives an Elysia app instance and returns it with hooks applied.

## Options

| Key | Type | Default | Description |
| --- | --- | --- | --- |
| dir | string | "./routes" | Path to the directory containing your routes |
| prefix | string | "/" | Prefix to prepend to all autoloaded routes |
| typegen | boolean \| string | false | If true, generates `routes.d.ts`. If string, specifies the output path. |

## Inherited folder context

Enable `contexts` to generate an `_atlas.ts` helper in each route folder.
Children inherit the return type of the nearest `intercept.ts`. Nested
intercepts inherit their parent intercept's return type. This carries
Elysia decorators, state, derived values, models, macros, and guard schemas
through the folder tree without repeating app types or generics.

Generate helpers before starting the app, including the first run:

```bash
bunx elysia-atlas --dir ./src/routes --contexts --output ./src/routes.d.ts
```

The generator scans filenames without importing or running route modules.
Run it again after adding or moving files or intercepts. TypeScript picks
up changes to an existing intercept's return type without regeneration.

```typescript
// routes/intercept.ts
import { intercept } from "./_atlas";

export default intercept(app => app.decorate("service", "atlas" as const));
```

```typescript
// routes/admin/intercept.ts
import { t } from "elysia";
import { intercept } from "./_atlas";

export default intercept(app => app
    .guard({ query: t.Object({ token: t.String() }) })
    .derive(({ service, query }) => ({ user: `${service}:${query.token}` })));
```

```typescript
// routes/admin/me.ts
import { route } from "./_atlas";

export default route(app => app.get("", ({ service, user, query }) => ({
    service, // "atlas"
    user,    // string
    token: query.token, // string, required in Eden clients
})));
```

Register these routes with the existing generated route type:

```typescript
import { Elysia } from "elysia";
import { autoload } from "elysia-atlas";
import type { AutoloadedRoutes } from "./routes";

const app = new Elysia().use(await autoload<AutoloadedRoutes>({
    dir: "./routes",
    contexts: true,
    typegen: true,
}));
```

- The loader reserves `_atlas.ts` for generated helpers and skips it.
- Helpers have no middleware side effects. Intercepts still run through the loader.
- Siblings inherit only their shared ancestors. A child intercept must use its
  generated `intercept` helper to preserve the parent context.
- An ancestor's route handler or `index.ts` does not configure its children.
  Put shared setup in `intercept.ts`, including `.use()` for a shared app plugin.
- TypeScript needs the helper import to connect separate modules. Plain untyped
  default exports do not acquire context from their folder automatically.
- Folder helper context does not infer parameters from the route filename.
  Parameters declared in `.get()` paths retain normal path inference.
- Intercepts and route callbacks return app instances synchronously.
- `contexts: true` also generates the aggregate declarations when you omit `typegen`. Without this option, existing annotated route modules keep working.

The CLI accepts `--dir`, `--output`, `--prefix`, `--contexts`, and `--help`.
Both generation paths preserve unchanged files, and routes load in sorted order.
The full suite uses version 1.4.28. The compatibility check also passes with
version 2.0.0-rc.6, covering generated helper inference, mounted request types,
and an HTTP request. Run it with `bunx tsc -p tsconfig.compat.json` and
`bun test test/compat.test.ts` after installing the version to check. The existing
Eden dependency and legacy examples still target version 1; this check does not
establish full version 2 or Eden compatibility.
