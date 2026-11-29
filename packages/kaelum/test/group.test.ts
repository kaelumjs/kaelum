import request from "supertest";
import { kaelum, k, RouteGroup, type Middleware } from "../src/index.js";

const make = () => kaelum({ health: false, shutdown: false });

/** Middleware that records its name, to check what ran and in which order. */
function tracker() {
  const seen: string[] = [];
  const mark =
    (name: string): Middleware =>
    (_req, _res, next) => {
      seen.push(name);
      next();
    };
  return { seen, mark };
}

describe("app.group", () => {
  test("prefixes every route and runs its middleware first", async () => {
    const { seen, mark } = tracker();
    const app = make();
    const api = app.group("/api/orgs/:orgId", mark("group"));

    api.route("/projects", {
      use: [mark("tree")],
      get: (c) => ({ org: c.params.orgId }),
      "/:id": { get: (c) => ({ org: c.params.orgId, id: c.params.id }) },
    });

    expect((await request(app.express).get("/api/orgs/acme/projects")).body).toEqual({ org: "acme" });
    expect((await request(app.express).get("/api/orgs/acme/projects/7")).body).toEqual({ org: "acme", id: "7" });
    expect(seen).toEqual(["group", "tree", "group", "tree"]);
    expect(app.routes()).toEqual([
      { method: "GET", path: "/api/orgs/:orgId/projects" },
      { method: "GET", path: "/api/orgs/:orgId/projects/:id" },
    ]);
  });

  test("its middleware runs only for its own routes", async () => {
    const { seen, mark } = tracker();
    const app = make();
    app.group("/api", mark("group")).get("/inside", () => "in");
    app.get("/api/outside", () => "out");

    await request(app.express).get("/api/inside");
    await request(app.express).get("/api/outside");
    expect(seen).toEqual(["group"]);
  });

  test("a middleware that answers stops the group's routes", async () => {
    const deny: Middleware = (_req, res) => void res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No" } });
    const app = make();
    app.group("/admin", deny).get("/stats", () => "secret");

    expect((await request(app.express).get("/admin/stats")).status).toBe(401);
  });

  test("shortcuts, resource and validation work inside a group", async () => {
    const app = make();
    const api = app.group("/api");

    api.post("/echo", { body: k.object({ n: k.number() }), handler: (c) => c.created(c.body) });
    api.resource("/posts", { list: () => [], get: (c) => ({ id: c.params.id }), remove: (c) => c.noContent() });

    expect((await request(app.express).post("/api/echo").send({ n: 1 })).status).toBe(201);
    expect((await request(app.express).post("/api/echo").send({ n: "x" })).status).toBe(400);
    expect((await request(app.express).get("/api/posts/3")).body).toEqual({ id: "3" });
    expect((await request(app.express).delete("/api/posts/3")).status).toBe(204);
    expect((await request(app.express).put("/api/posts/3")).status).toBe(405);
  });

  test("nested groups join prefixes and run outer middleware first", async () => {
    const { seen, mark } = tracker();
    const app = make();
    const api = app.group("/api", mark("api"));
    const admin = api.group("/admin", mark("admin"));
    admin.get("/audit", () => "ok");

    expect(admin).toBeInstanceOf(RouteGroup);
    expect(admin.prefix).toBe("/api/admin");
    expect((await request(app.express).get("/api/admin/audit")).text).toBe("ok");
    expect(seen).toEqual(["api", "admin"]);
  });

  test('"/" and paths without a leading slash register the expected paths', () => {
    const app = make();
    const api = app.group("/api");
    api.get("/", () => "root");
    api.get("health", () => "ok");
    app.group("v2").get("/x", () => "x");

    expect(app.routes().map((r) => r.path)).toEqual(["/api", "/api/health", "/v2/x"]);
  });

  test("routes in a separate module receive the group", async () => {
    const projects = (group: RouteGroup<"/orgs/:orgId">) =>
      group.route("/projects", { get: (c) => ({ org: c.params.orgId }) });

    const app = make();
    projects(app.group("/orgs/:orgId"));
    expect((await request(app.express).get("/orgs/a/projects")).body).toEqual({ org: "a" });
  });

  test("duplicates and invalid trees throw, registering nothing", () => {
    const app = make();
    const api = app.group("/api");
    api.get("/x", () => "x");

    expect(() => app.get("/api/x", () => "again")).toThrow(/GET \/api\/x is already registered/);
    expect(() => api.route("/bad", { gett: () => 1 } as never)).toThrow(/unknown key "gett"/);
    expect(() => api.resource("/r", { index: () => [] } as never)).toThrow(/unknown key "index"/);
    expect(app.routes()).toEqual([{ method: "GET", path: "/api/x" }]);
  });
});
