import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import request from "supertest";
import { kaelum, type Middleware } from "../src/index.js";
import { suggestRoutes } from "../src/routing/suggest.js";

const make = () => kaelum({ health: false, shutdown: false });

/** Run `fn` with NODE_ENV set to `env`, restoring it afterwards. */
async function withEnv<T>(env: string, fn: () => Promise<T> | T): Promise<T> {
  const saved = process.env.NODE_ENV;
  process.env.NODE_ENV = env;
  try {
    return await fn();
  } finally {
    process.env.NODE_ENV = saved;
  }
}

describe("c.set / c.get", () => {
  test("read what middleware put on res.locals, and write to it", async () => {
    const loadUser: Middleware = (_req, res, next) => {
      res.locals.account = { name: "Ada" };
      next();
    };
    const app = make();
    app.get("/me", {
      use: [loadUser],
      handler: (c) => {
        c.set("seen", true);
        return { account: c.get("account"), seen: c.res.raw.locals.seen, missing: c.get("nope") ?? null };
      },
    });

    expect((await request(app.express).get("/me")).body).toEqual({
      account: { name: "Ada" },
      seen: true,
      missing: null,
    });
  });
});

describe("cookies", () => {
  test("c.cookies parses the Cookie header", async () => {
    const app = make();
    app.get("/", (c) => c.cookies);

    const res = await request(app.express)
      .get("/")
      .set("Cookie", 'theme=dark; name=Ada%20L; quoted="x y"; bad=%E0%A4%A; theme=ignored; =nameless');
    expect(res.body).toEqual({ theme: "dark", name: "Ada L", quoted: "x y", bad: "%E0%A4%A" });
  });

  test("no Cookie header gives an empty object", async () => {
    const app = make();
    app.get("/", (c) => c.cookies);
    expect((await request(app.express).get("/")).body).toEqual({});
  });

  test("c.cookie sets safe defaults, and options override them", async () => {
    const app = make();
    app.get("/", (c) => {
      c.cookie("session", "abc").cookie("theme", "dark", { httpOnly: false, sameSite: "strict", maxAge: 60_000 });
      return "ok";
    });

    const [session, theme] = (await request(app.express).get("/")).headers["set-cookie"] as unknown as string[];
    expect(session).toBe("session=abc; Path=/; HttpOnly; SameSite=Lax");
    expect(theme).toMatch(/^theme=dark; Max-Age=60; Path=\/; Expires=.+; SameSite=Strict$/);
  });

  test("cookies are Secure in production", async () => {
    const app = make();
    app.get("/", (c) => c.cookie("session", "abc").text("ok"));

    const header = await withEnv("production", async () => (await request(app.express).get("/")).headers["set-cookie"]);
    expect(String(header)).toContain("; Secure");
  });

  test("c.clearCookie expires a cookie", async () => {
    const app = make();
    app.get("/logout", (c) => c.clearCookie("session").noContent());

    const header = String((await request(app.express).get("/logout")).headers["set-cookie"]);
    expect(header).toMatch(/^session=; Path=\/; Expires=Thu, 01 Jan 1970/);
  });
});

describe("c.file / c.download", () => {
  let root: string;

  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "kaelum-files-"));
    fs.mkdirSync(path.join(root, "public"));
    fs.writeFileSync(path.join(root, "public", "report.csv"), "a,b\n1,2\n");
    fs.writeFileSync(path.join(root, "secret.txt"), "do not serve");
  });

  afterAll(() => fs.rmSync(root, { recursive: true, force: true }));

  test("sends a file with its content type", async () => {
    const app = make();
    app.get("/report", (c) => c.file(path.join(root, "public", "report.csv")));

    const res = await request(app.express).get("/report");
    expect(res.status).toBe(200);
    expect(res.headers["content-type"]).toMatch(/text\/csv/);
    expect(res.text).toBe("a,b\n1,2\n");
  });

  test("relative paths start at the project root", async () => {
    const cwd = process.cwd();
    process.chdir(root);
    try {
      const app = make();
      app.get("/report", (c) => c.file("public/report.csv"));
      expect((await request(app.express).get("/report")).text).toBe("a,b\n1,2\n");
    } finally {
      process.chdir(cwd);
    }
  });

  test("with a root, request paths cannot leave it", async () => {
    const app = make();
    app.get("/files/:name", (c) => c.file(c.params.name, { root: path.join(root, "public") }));

    expect((await request(app.express).get("/files/report.csv")).status).toBe(200);
    const escape = await request(app.express).get("/files/..%2Fsecret.txt");
    expect(escape.status).toBe(403);
    expect(escape.text).not.toContain("do not serve");
  });

  test("a missing file is a 404 with the standard body", async () => {
    const app = make();
    app.get("/nope", (c) => c.file("nope.pdf", { root }));

    const res = await request(app.express).get("/nope");
    expect(res.status).toBe(404);
    expect(res.body.error.code).toBe("NOT_FOUND");
  });

  test("c.download sends an attachment with the given name", async () => {
    const app = make();
    app.get("/export", (c) => c.download("report.csv", "export-2026.csv", { root: path.join(root, "public") }));

    const res = await request(app.express).get("/export");
    expect(res.headers["content-disposition"]).toBe("attachment; filename=export-2026.csv");
    expect(res.text).toBe("a,b\n1,2\n");
  });
});

describe("404 suggestions", () => {
  const routes = [
    { method: "GET", path: "/users" },
    { method: "GET", path: "/users/:id" },
    { method: "POST", path: "/users" },
    { method: "GET", path: "/products/:id/reviews" },
  ] as const;

  test("suggestRoutes finds typos and treats params as wildcards", () => {
    expect(suggestRoutes("/usres", [...routes])).toEqual(["GET /users", "POST /users"]);
    expect(suggestRoutes("/products/9/reveiws", [...routes])).toEqual(["GET /products/:id/reviews"]);
    expect(suggestRoutes("/orders", [...routes])).toEqual([]);
    expect(suggestRoutes("/users/42", [...routes])).toEqual([]);
  });

  test("in development the 404 lists close routes", async () => {
    const app = make();
    app.get("/users/:id", () => "x");

    const res = await withEnv("development", () => request(app.express).get("/user/7"));
    expect(res.status).toBe(404);
    expect(res.body.error.details).toEqual({ didYouMean: ["GET /users/:id"] });
  });

  test("in production and tests the 404 stays bare", async () => {
    const app = make();
    app.get("/users/:id", () => "x");

    for (const env of ["production", "test"]) {
      const res = await withEnv(env, () => request(app.express).get("/user/7"));
      expect(res.body).toEqual({ error: { code: "NOT_FOUND", message: "Not Found" } });
    }
  });
});
