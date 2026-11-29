import type { Method, Middleware, ResourceActions, RouteTree, SingleEndpoint } from "./types.js";

/** Registers a tree under a full path; the app's own route table. */
export type Registrar = (path: string, tree: Record<string, unknown>) => void;

const RESOURCE_KEYS: ReadonlySet<string> = new Set(["use", "list", "create", "get", "update", "replace", "remove"]);

/** A copy of `object` without its `undefined` values. */
function defined(object: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(object).filter(([, value]) => value !== undefined));
}

/** Turn the actions of `resource()` into a route tree, checking the keys. */
export function resourceTree(path: string, actions: unknown): Record<string, unknown> {
  if (typeof actions !== "object" || actions === null || Array.isArray(actions)) {
    throw new TypeError(`resource ${path}: expected an object of actions`);
  }

  const given = actions as Record<string, unknown>;
  const unknown = Object.keys(given).find((key) => !RESOURCE_KEYS.has(key));
  if (unknown !== undefined) {
    throw new TypeError(`resource ${path}: unknown key "${unknown}". Expected ${[...RESOURCE_KEYS].join(", ")}`);
  }

  const item = defined({ get: given.get, patch: given.update, put: given.replace, delete: given.remove });
  return defined({
    use: given.use,
    get: given.list,
    post: given.create,
    "/:id": Object.keys(item).length > 0 ? item : undefined,
  });
}

const asSubPath = (path: string) => (path.startsWith("/") ? path : `/${path}`);

/**
 * Routes registered under a shared path prefix and middleware, made with
 * `app.group()`. Paths are relative to the prefix, and `c.params` includes
 * the params of the prefix.
 *
 * @typeParam P - the full prefix, used to type `c.params`
 */
export class RouteGroup<P extends string = string> {
  readonly #prefix: string;
  readonly #middleware: Middleware[];
  readonly #register: Registrar;

  /** @internal Use `app.group()`. */
  constructor(prefix: string, middleware: Middleware[], register: Registrar) {
    this.#prefix = prefix;
    this.#middleware = middleware;
    this.#register = register;
  }

  /** The group's full path prefix. */
  get prefix(): P {
    return this.#prefix as P;
  }

  /**
   * Register a tree of routes under the group's prefix.
   *
   * @example
   * const api = app.group("/api", requireUser);
   * api.route("/projects", { get: () => listProjects() }); // GET /api/projects
   */
  route<const Q extends string, T>(path: Q, tree: RouteTree<T, `${P}${Q}`>): this {
    return this.#add(path, tree as Record<string, unknown>);
  }

  /** CRUD routes by convention under the group's prefix. See `app.resource()`. */
  resource<const Q extends string, T>(path: Q, actions: ResourceActions<T, `${P}${Q}`>): this {
    return this.#add(path, resourceTree(`${this.#prefix}${path}`, actions));
  }

  /** Register a single `GET` endpoint under the group's prefix. */
  get<const Q extends string, T extends [unknown]>(path: Q, ...endpoint: SingleEndpoint<T, `${P}${Q}`>): this {
    return this.#single("get", path, endpoint[0]);
  }

  /** Register a single `POST` endpoint under the group's prefix. */
  post<const Q extends string, T extends [unknown]>(path: Q, ...endpoint: SingleEndpoint<T, `${P}${Q}`>): this {
    return this.#single("post", path, endpoint[0]);
  }

  /** Register a single `PUT` endpoint under the group's prefix. */
  put<const Q extends string, T extends [unknown]>(path: Q, ...endpoint: SingleEndpoint<T, `${P}${Q}`>): this {
    return this.#single("put", path, endpoint[0]);
  }

  /** Register a single `PATCH` endpoint under the group's prefix. */
  patch<const Q extends string, T extends [unknown]>(path: Q, ...endpoint: SingleEndpoint<T, `${P}${Q}`>): this {
    return this.#single("patch", path, endpoint[0]);
  }

  /** Register a single `DELETE` endpoint under the group's prefix. */
  delete<const Q extends string, T extends [unknown]>(path: Q, ...endpoint: SingleEndpoint<T, `${P}${Q}`>): this {
    return this.#single("delete", path, endpoint[0]);
  }

  /**
   * A nested group: its prefix is appended to this one, and its middleware
   * runs after this group's.
   *
   * @example
   * const admin = api.group("/admin", requireAdmin); // /api/admin, user then admin checks
   */
  group<const Q extends string>(prefix: Q, ...middleware: Middleware[]): RouteGroup<`${P}${Q}`> {
    return new RouteGroup(`${this.#prefix}${asSubPath(prefix)}`, [...this.#middleware, ...middleware], this.#register);
  }

  #single(method: Method, path: string, endpoint: unknown): this {
    return this.#add(path, { [method]: endpoint });
  }

  // The group is a tree level: its middleware is that level's `use`, so it runs
  // before the tree's own `use`, and a mistake anywhere registers nothing.
  #add(path: string, tree: Record<string, unknown>): this {
    const level: Record<string, unknown> = { [asSubPath(path)]: tree };
    if (this.#middleware.length > 0) level.use = this.#middleware;
    this.#register(this.#prefix, level);
    return this;
  }
}
