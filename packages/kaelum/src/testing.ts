// Entry point for `kaelum/testing`
import {
  createServer,
  request as httpRequest,
  type IncomingHttpHeaders,
  type RequestListener,
  type Server,
} from "node:http";
import type { AddressInfo } from "node:net";
import { testingState } from "./testing-state.js";

/** Options of a test request. */
export interface TestRequestOptions {
  /** Request headers. A `cookie` header here replaces the client's stored cookies for this request. */
  headers?: Record<string, string>;
  /** Appended to the path as a query string. */
  query?: Record<string, string | number | boolean>;
  /** A string is sent as is; anything else is sent as JSON. */
  body?: unknown;
}

/** A response, read in full. */
export interface TestResponse {
  /** HTTP status. */
  status: number;
  /** Response headers: `res.headers.get("x-request-id")`, `res.headers.getSetCookie()`. */
  headers: Headers;
  /** The parsed JSON for a JSON response, the text otherwise, `undefined` when empty. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- tests assert on it freely
  body: any;
  /** The raw response body. */
  text: string;
}

type BodylessCall = (path: string, options?: Omit<TestRequestOptions, "body">) => Promise<TestResponse>;
type BodyCall = (path: string, body?: unknown, options?: Omit<TestRequestOptions, "body">) => Promise<TestResponse>;

/** Sends requests to the app under test. Made by `testApp()`. */
export interface TestClient {
  /** A request with any method. */
  request(method: string, path: string, options?: TestRequestOptions): Promise<TestResponse>;
  /** `GET path`. Example: `await client.get("/users", { query: { page: 2 } })`. */
  get: BodylessCall;
  /** `HEAD path`. */
  head: BodylessCall;
  /** `DELETE path`. */
  delete: BodylessCall;
  /** `POST path` with a JSON (or string) body. Example: `await client.post("/users", { name: "Ada" })`. */
  post: BodyCall;
  /** `PUT path` with a body. */
  put: BodyCall;
  /** `PATCH path` with a body. */
  patch: BodyCall;
  /**
   * Cookies the app has set so far, by name. They are sent with every
   * following request, like a browser does, so a login carries over.
   */
  readonly cookies: Record<string, string>;
  /** Forget every stored cookie, e.g. to act as a logged-out visitor. */
  clearCookies(): void;
  /** Stop the test server. Call it when the tests are done. */
  close(): Promise<void>;
}

interface AppLike {
  handler: unknown;
}

const isApp = (value: unknown): value is AppLike =>
  typeof value === "object" && value !== null && "handler" in value;

/**
 * Make requests to an app in tests, over real HTTP on a random local port.
 * Redirects are not followed, so they can be asserted on.
 *
 * Pass the app file as an import: its `app.start()` does not listen while it
 * loads, so the app file needs no changes to be tested.
 *
 * @example
 * const client = await testApp(() => import("../src/app.ts"));
 * const res = await client.post("/users", { name: "Ada" });
 * expect(res.status).toBe(201);
 * await client.close();
 *
 * @example
 * // Or pass an app you created in the test.
 * const client = testApp(app);
 */
export function testApp(load: () => Promise<unknown>): Promise<TestClient>;
export function testApp(app: AppLike): TestClient;
export function testApp(appOrLoad: AppLike | (() => Promise<unknown>)): TestClient | Promise<TestClient> {
  if (isApp(appOrLoad)) return client(appOrLoad);
  return loadApp(appOrLoad).then(client);
}

/** Import the app file with `start()` turned into "hand the app over". */
async function loadApp(load: () => Promise<unknown>): Promise<AppLike> {
  const state = testingState();
  const before = state.started.length;

  let loaded: unknown;
  state.loading++;
  try {
    loaded = await load();
  } finally {
    state.loading--;
  }

  // An app started while loading; or, when the module was already loaded by
  // an earlier test, the app it started then; or the module's default export.
  const module = typeof loaded === "object" && loaded !== null ? loaded : undefined;
  const started = state.started.slice(before).at(-1);
  if (started && module) state.byModule.set(module, started);
  const exported = (module as { default?: unknown } | undefined)?.default;
  const app = started ?? (module && state.byModule.get(module)) ?? exported;

  if (!isApp(app)) {
    throw new Error("testApp: the module neither called app.start() nor exported a Kaelum app as default");
  }
  return app;
}

function client(app: AppLike): TestClient {
  let server: Server | undefined;
  let origin: Promise<string> | undefined;

  const listen = (): Promise<string> =>
    (origin ??= new Promise((resolve, reject) => {
      server = createServer(app.handler as RequestListener);
      server.once("error", reject);
      server.listen(0, "127.0.0.1", () => {
        resolve(`http://127.0.0.1:${(server?.address() as AddressInfo).port}`);
      });
    }));

  const jar = new Map<string, string>();

  const request: TestClient["request"] = async (method, path, options = {}) => {
    const url = new URL(path, await listen());
    for (const [key, value] of Object.entries(options.query ?? {})) url.searchParams.set(key, String(value));

    const headers: Record<string, string> = {};
    for (const [key, value] of Object.entries(options.headers ?? {})) headers[key.toLowerCase()] = value;
    if (!("cookie" in headers) && jar.size > 0) {
      headers.cookie = [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
    }

    let body: string | undefined;
    if (typeof options.body === "string") {
      body = options.body;
    } else if (options.body !== undefined) {
      body = JSON.stringify(options.body);
      headers["content-type"] ??= "application/json";
    }
    if (body !== undefined) headers["content-length"] = String(Buffer.byteLength(body));

    // node:http rather than fetch: fetch adds headers of its own (cache-control
    // on conditional requests, for one), and tests must see the app's real answer.
    const res = await send(method.toUpperCase(), url, headers, body);
    storeCookies(jar, res.headers["set-cookie"]);

    const isJson = /\bjson\b/i.test(String(res.headers["content-type"] ?? ""));
    return {
      status: res.status,
      headers: toHeaders(res.headers),
      body: res.text === "" ? undefined : isJson ? JSON.parse(res.text) : res.text,
      text: res.text,
    };
  };

  const bodyless =
    (method: string): BodylessCall =>
    (path, options) =>
      request(method, path, options);
  const withBody =
    (method: string): BodyCall =>
    (path, body, options) =>
      request(method, path, { ...options, body });

  return {
    request,
    get: bodyless("GET"),
    head: bodyless("HEAD"),
    delete: bodyless("DELETE"),
    post: withBody("POST"),
    put: withBody("PUT"),
    patch: withBody("PATCH"),
    get cookies() {
      return Object.fromEntries(jar);
    },
    clearCookies() {
      jar.clear();
    },
    close() {
      const current = server;
      server = undefined;
      origin = undefined;
      if (!current) return Promise.resolve();

      return new Promise((resolve) => {
        current.close(() => resolve());
        // Requests use no keep-alive agent, but a test may still hold a connection open.
        current.closeAllConnections();
      });
    },
  };
}

interface RawResponse {
  status: number;
  headers: IncomingHttpHeaders;
  text: string;
}

function send(method: string, url: URL, headers: Record<string, string>, body?: string): Promise<RawResponse> {
  return new Promise((resolve, reject) => {
    const req = httpRequest(url, { method, headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () =>
        resolve({ status: res.statusCode ?? 0, headers: res.headers, text: Buffer.concat(chunks).toString("utf8") })
      );
      res.on("error", reject);
    });
    req.on("error", reject);
    req.end(body);
  });
}

function toHeaders(raw: IncomingHttpHeaders): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(raw)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value]) headers.append(name, item);
  }
  return headers;
}

/** Keep the name and value of each Set-Cookie; drop cookies the app expired. */
function storeCookies(jar: Map<string, string>, setCookie: string[] | undefined): void {
  for (const line of setCookie ?? []) {
    const [pair = "", ...attributes] = line.split(";");
    const index = pair.indexOf("=");
    if (index < 1) continue;
    const name = pair.slice(0, index).trim();
    const value = pair.slice(index + 1).trim();

    const expired = attributes.some((attribute) => {
      const [key = "", raw = ""] = attribute.split("=").map((part) => part.trim());
      if (key.toLowerCase() === "max-age") return Number(raw) <= 0;
      if (key.toLowerCase() === "expires") return Date.parse(raw) <= Date.now();
      return false;
    });

    if (expired) jar.delete(name);
    else jar.set(name, value);
  }
}
