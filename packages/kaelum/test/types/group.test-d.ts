// Type-level tests for app.group. Checked by `pnpm typecheck`, never run.
import { expectTypeOf } from "vitest";
import { kaelum, k, type Middleware, type RouteGroup } from "../../src/index.js";

const app = kaelum();
declare const auth: Middleware;

const org = app.group("/orgs/:orgId", auth);
expectTypeOf(org).toEqualTypeOf<RouteGroup<"/orgs/:orgId">>();

// --- the prefix's params are typed in every route of the group ---------------
org.route("/projects", {
  get: (c) => {
    expectTypeOf(c.params).toEqualTypeOf<{ orgId: string }>();
  },
  post: {
    body: k.object({ name: k.string() }),
    handler: (c) => {
      expectTypeOf(c.body).toEqualTypeOf<{ name: string }>();
      expectTypeOf(c.params).toEqualTypeOf<{ orgId: string }>();
    },
  },
  "/:projectId": {
    get: (c) => {
      expectTypeOf(c.params).toEqualTypeOf<{ orgId: string; projectId: string }>();
    },
  },
});

org.get("/members/:memberId", (c) => {
  expectTypeOf(c.params).toEqualTypeOf<{ orgId: string; memberId: string }>();
});

org.resource("/invites", {
  list: (c) => {
    expectTypeOf(c.params).toEqualTypeOf<{ orgId: string }>();
    return [];
  },
  get: (c) => {
    expectTypeOf(c.params).toEqualTypeOf<{ orgId: string; id: string }>();
    return null;
  },
});

// --- nested groups carry every prefix ------------------------------------------
const team = org.group("/teams/:teamId");
expectTypeOf(team).toEqualTypeOf<RouteGroup<"/orgs/:orgId/teams/:teamId">>();
team.get("/", (c) => {
  expectTypeOf(c.params).toEqualTypeOf<{ orgId: string; teamId: string }>();
});

// --- mistakes ------------------------------------------------------------------
// @ts-expect-error -- "userId" is not in the prefix or the path
org.get("/x", (c) => c.params.userId);

org.route("/y", {
  // @ts-expect-error -- unknown key (typo in the method)
  gett: () => 1,
});
