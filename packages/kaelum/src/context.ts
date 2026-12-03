import path from "node:path";
import type { CookieOptions, Request, Response } from "express";
import { errorBody } from "./http-error.js";
import { createLogger, defaultLogSink, type LogSink, type Logger } from "./logger.js";
import type { ParamsOf } from "./routing/types.js";
import type { ValidatedInput } from "./schema/validate.js";

/**
 * Values shared by middleware and handlers during a request. Declare the ones
 * your app uses, once, to type `c.get()`, `c.set()` and `res.locals`:
 *
 * @example
 * declare module "kaelum" {
 *   interface Variables {
 *     user: User;
 *   }
 * }
 *
 * // middleware: res.locals.user = await loadUser(req);
 * // handler:    c.get("user").name
 */
// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- filled in by apps through declaration merging
export interface Variables {}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- augmenting Express's global types requires it
  namespace Express {
    interface Request {
      /** The request ID, set when request IDs are enabled. Also `c.id`. */
      id?: string;
    }
    // `res.locals` gets the same types as `c.get()`.
    // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- only extends Variables
    interface Locals extends Variables {}
  }
}

/** Options for `c.file()` and `c.download()`. */
export interface FileOptions {
  /**
   * Folder the path is relative to; the path cannot leave it. Set it whenever
   * the path comes from the request. Default: the project root.
   */
  root?: string;
  /** Cache-Control max-age, in ms or as a string such as `"1d"`. Default 0. */
  maxAge?: number | string;
  /** Extra response headers. */
  headers?: Record<string, string>;
}

/** Defaults for `c.cookie()`: not readable by scripts, sent on same-site navigation, HTTPS-only in production. */
const COOKIE_DEFAULTS: CookieOptions = { httpOnly: true, sameSite: "lax", path: "/" };

declare const responded: unique symbol;

/**
 * What the `c.*` response helpers return. The response has already been
 * written; returning this from a handler tells Kaelum there is nothing left
 * to send.
 */
export interface Responded {
  readonly [responded]: true;
}

/** @internal */
export const RESPONDED = Object.freeze({}) as Responded;

/**
 * The single argument of every Kaelum handler.
 *
 * @typeParam P - the route path, used to type `c.params`
 * @typeParam Body - type of `c.body`; comes from the endpoint's `body` schema
 * @typeParam Query - type of `c.query`; comes from the endpoint's `query` schema
 * @typeParam Params - type of `c.params`; the path's params unless a `params` schema says otherwise
 */
export class Context<
  P extends string = string,
  Body = unknown,
  Query = Request["query"],
  Params = ParamsOf<P>,
> {
  /** Request helpers, plus the Express request as `c.req.raw`. */
  readonly req: ContextRequest;
  /** Response helpers, plus the Express response as `c.res.raw`. */
  readonly res: ContextResponse;

  #validated: ValidatedInput;
  #cookies: Record<string, string> | undefined;
  #sink: LogSink;
  #log: Logger | undefined;

  /**
   * @param validated - output of the endpoint's schemas; a source listed here
   *   replaces the raw value from the request
   * @param sink - where `c.log` writes
   */
  constructor(req: Request, res: Response, validated: ValidatedInput = {}, sink: LogSink = defaultLogSink()) {
    this.req = new ContextRequest(req);
    this.res = new ContextResponse(res);
    this.#validated = validated;
    this.#sink = sink;
  }

  /**
   * A logger for this request. Every record carries the request ID, so the
   * lines of one request can be found together.
   *
   * @example
   * c.log.info("order created", { orderId: order.id });
   */
  get log(): Logger {
    return (this.#log ??= createLogger(this.#sink, this.id));
  }

  /**
   * Path params, typed from the route path, or from the `params` schema when there is one.
   *
   * @example
   * app.get("/users/:id", (c) => findUser(c.params.id)); // c.params: { id: string }
   */
  get params(): Params {
    return ("params" in this.#validated ? this.#validated.params : this.req.raw.params) as Params;
  }

  /**
   * Query string: the `query` schema's output when there is one, the parsed query otherwise.
   *
   * @example
   * app.get("/search", { query: k.object({ q: k.string() }), handler: (c) => search(c.query.q) });
   */
  get query(): Query {
    return ("query" in this.#validated ? this.#validated.query : this.req.raw.query) as Query;
  }

  /**
   * Request body: the `body` schema's output when there is one. Without a
   * schema it is whatever the body parser produced, typed `unknown`.
   */
  get body(): Body {
    return ("body" in this.#validated ? this.#validated.body : this.req.raw.body) as Body;
  }

  /** The request ID, when request IDs are enabled (they are by default). */
  get id(): string | undefined {
    return this.req.raw.id;
  }

  /** Request headers, with lower-case names. */
  get headers(): Request["headers"] {
    return this.req.raw.headers;
  }

  /**
   * Store a value for the rest of the request. It lives on `res.locals`, so
   * views and later middleware see it too. Keys declared in `Variables` are typed.
   */
  set<K extends keyof Variables>(key: K, value: Variables[K]): this;
  set<K extends string>(key: K extends keyof Variables ? never : K, value: unknown): this;
  set(key: string, value: unknown): this {
    (this.res.raw.locals as Record<string, unknown>)[key] = value;
    return this;
  }

  /**
   * Read a value set by middleware (`res.locals.user = ...`) or by `c.set()`.
   * Keys declared in `Variables` are typed.
   *
   * @example
   * app.get("/me", { use: [requireUser], handler: (c) => c.get("user") });
   */
  get<K extends keyof Variables>(key: K): Variables[K];
  get<T = unknown>(key: string): T | undefined;
  get(key: string): unknown {
    return (this.res.raw.locals as Record<string, unknown>)[key];
  }

  /** Request cookies by name. Uses `req.cookies` when cookie-parser already parsed them. */
  get cookies(): Record<string, string> {
    return (this.#cookies ??= parseCookies(this.req.raw));
  }

  /**
   * Set a cookie. Defaults: `httpOnly`, `sameSite: "lax"`, `path: "/"`, and
   * `secure` when `NODE_ENV` is `production`. Options override them.
   *
   * @example
   * c.cookie("session", token, { maxAge: 7 * 24 * 60 * 60 * 1000 });
   */
  cookie(name: string, value: string, options: CookieOptions = {}): this {
    const secure = process.env.NODE_ENV === "production";
    this.res.raw.cookie(name, value, { ...COOKIE_DEFAULTS, secure, ...options });
    return this;
  }

  /** Remove a cookie. Pass the same `path` and `domain` it was set with, if any. */
  clearCookie(name: string, options: CookieOptions = {}): this {
    this.res.raw.clearCookie(name, { path: "/", ...options });
    return this;
  }

  // --- responses ----------------------------------------------------------

  /**
   * Send JSON. Without a status, keeps the current one: 200 in a handler,
   * 404 in `notFound`, the error status in `onError`.
   *
   * @example
   * return c.json({ queued: true }, 202);
   */
  json(data: unknown, status?: number): Responded {
    this.res.raw.status(status ?? this.res.raw.statusCode).json(data);
    return RESPONDED;
  }

  /** Send plain text. Without a status, keeps the current one (200 in a handler). */
  text(text: string, status?: number): Responded {
    this.res.raw.status(status ?? this.res.raw.statusCode).type("text/plain").send(text);
    return RESPONDED;
  }

  /** Send HTML. Without a status, keeps the current one (200 in a handler). */
  html(html: string, status?: number): Responded {
    this.res.raw.status(status ?? this.res.raw.statusCode).type("text/html").send(html);
    return RESPONDED;
  }

  /**
   * Render a view and send it as HTML. Needs `views` in the options.
   * `res.locals` (set by middleware) is available to the view too.
   *
   * @param view - template name, relative to the views folder, without extension
   * @param data - values for the template
   * @param status - default: the current status (200 in a handler)
   *
   * @example
   * app.get("/", (c) => c.render("home", { user: c.res.raw.locals.user }));
   */
  render(view: string, data: Record<string, unknown> = {}, status?: number): Promise<Responded> {
    const res = this.res.raw;
    if (!res.app.get("view engine")) {
      return Promise.reject(new Error("c.render needs views: kaelum({ views: true })"));
    }
    return new Promise((resolve, reject) => {
      res.render(view, data, (err: Error | null, html: string) =>
        err ? reject(err) : resolve(this.html(html, status))
      );
    });
  }

  /**
   * Redirect to another URL. Default status 302.
   *
   * @example
   * return c.redirect("/login");
   * return c.redirect("/new-home", 301);
   */
  redirect(url: string, status = 302): Responded {
    this.res.raw.redirect(status, url);
    return RESPONDED;
  }

  /** 200 with a JSON body. Same as returning the value, but explicit. */
  ok(data?: unknown): Responded {
    return data === undefined ? this.#empty(200) : this.json(data, 200);
  }

  /**
   * 201 with a JSON body, for something just created.
   *
   * @example
   * return c.created(await db.users.create(c.body));
   */
  created(data?: unknown): Responded {
    return data === undefined ? this.#empty(201) : this.json(data, 201);
  }

  /**
   * 204 with no body.
   *
   * @example
   * await db.users.delete(c.params.id);
   * return c.noContent();
   */
  noContent(): Responded {
    return this.#empty(204);
  }

  /** 400 with the standard error body. */
  badRequest(message?: string, details?: unknown): Responded {
    return this.error(400, message, details);
  }

  /** 401 with the standard error body. */
  unauthorized(message?: string, details?: unknown): Responded {
    return this.error(401, message, details);
  }

  /** 403 with the standard error body. */
  forbidden(message?: string, details?: unknown): Responded {
    return this.error(403, message, details);
  }

  /** 404 with the standard error body. */
  notFound(message?: string, details?: unknown): Responded {
    return this.error(404, message, details);
  }

  /** 409 with the standard error body. */
  conflict(message?: string, details?: unknown): Responded {
    return this.error(409, message, details);
  }

  /** Any status with the standard error body: `{ error: { code, message, details? } }`. */
  error(status: number, message?: string, details?: unknown): Responded {
    return this.json(errorBody(status, message, undefined, details), status);
  }

  /**
   * Send a file. Its content type comes from the extension. A missing file
   * is a 404. Relative paths start at the project root.
   *
   * @example
   * app.get("/terms", (c) => c.file("legal/terms.pdf"));
   * app.get("/avatars/:name", (c) => c.file(c.params.name, { root: "uploads/avatars" }));
   */
  file(filePath: string, options: FileOptions = {}): Promise<Responded> {
    return this.#send((res, done) => res.sendFile(...sendArgs(filePath, options), done));
  }

  /**
   * Send a file as a download (`Content-Disposition: attachment`).
   *
   * @param filename - name the browser saves it as. Default: the file's own name
   *
   * @example
   * app.get("/reports/:id", (c) => c.download(`reports/${c.params.id}.csv`, "report.csv", { root: "storage" }));
   */
  download(filePath: string, filename?: string, options: FileOptions = {}): Promise<Responded> {
    const [target, sendOptions] = sendArgs(filePath, options);
    const name = filename ?? path.basename(filePath);
    return this.#send((res, done) => res.download(target, name, sendOptions, done));
  }

  #send(start: (res: Response, done: (err?: Error) => void) => void): Promise<Responded> {
    return new Promise((resolve, reject) => {
      start(this.res.raw, (err) => (err ? reject(err) : resolve(RESPONDED)));
    });
  }

  #empty(status: number): Responded {
    this.res.raw.status(status).end();
    return RESPONDED;
  }
}

/** Read-only view of the request. */
export class ContextRequest {
  constructor(
    /** The Express request. */
    readonly raw: Request
  ) {}

  /** HTTP method, upper case: `GET`, `POST`, ... */
  get method(): string {
    return this.raw.method;
  }

  /** Path without the query string. */
  get path(): string {
    return this.raw.path;
  }

  /** Full URL as received, including the query string. */
  get url(): string {
    return this.raw.originalUrl;
  }

  /** A request header, case-insensitive. */
  header(name: string): string | undefined {
    return this.raw.get(name);
  }
}

/** Helpers to shape the response before it is sent. */
export class ContextResponse {
  constructor(
    /** The Express response. */
    readonly raw: Response
  ) {}

  /** Set a response header. */
  header(name: string, value: string | number | readonly string[]): this {
    this.raw.setHeader(name, value);
    return this;
  }

  /** True once the response has started. */
  get sent(): boolean {
    return this.raw.headersSent;
  }
}

/** Parse the Cookie header, or reuse what cookie-parser already parsed. */
function parseCookies(req: Request): Record<string, string> {
  if (req.cookies && typeof req.cookies === "object") return req.cookies as Record<string, string>;

  const cookies: Record<string, string> = {};
  for (const pair of (req.headers.cookie ?? "").split(";")) {
    const index = pair.indexOf("=");
    if (index === -1) continue;
    const name = pair.slice(0, index).trim();
    if (!name) continue;
    let value = pair.slice(index + 1).trim();
    if (value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    try {
      value = decodeURIComponent(value);
    } catch {
      // Keep the raw value when it is not valid percent-encoding.
    }
    if (!(name in cookies)) cookies[name] = value;
  }
  return cookies;
}

/** Arguments for Express's sendFile/download: with a root, the path stays relative to it. */
function sendArgs(filePath: string, { root, maxAge, headers }: FileOptions): [string, { root?: string; maxAge?: number | string; headers?: Record<string, string> }] {
  const options = { maxAge, headers };
  if (root) return [filePath, { ...options, root: path.resolve(process.cwd(), root) }];
  return [path.resolve(process.cwd(), filePath), options];
}
