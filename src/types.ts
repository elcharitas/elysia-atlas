import type Elysia from "elysia";
import type { AnyElysia } from "elysia";
import type { CreateEden, RouteBase, RouteSchema } from "elysia/types";

type FlattenIndex<T extends RouteBase> =
	T extends Record<string, infer P>
		? P extends RouteSchema
			? T
			: T extends Record<"", infer Root>
				? Root extends RouteBase
					? FlattenIndex<Root>
					: never
				: T extends Record<string, infer P>
					? P extends RouteSchema
						? FlattenIndex<T>
						: T
					: never
		: never;

/**
 * Keep route metadata concrete across Elysia generic layouts.
 * Erase other public members while retaining the instance identity.
 */
export type WithBasePath<App, Prefix extends string> =
	App extends { "~Routes": infer Routes extends RouteBase }
		? Omit<AnyElysia, "~Routes"> & Elysia & {
			"~Routes": FlattenIndex<CreateEden<Prefix, Routes>>;
		}
		: never;
