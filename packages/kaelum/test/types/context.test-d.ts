// Type-level tests for Context variables. Checked by `pnpm typecheck`, never run.
import { expectTypeOf } from "vitest";
import { kaelum, type Middleware } from "../../src/index.js";

interface User {
  id: number;
  name: string;
}

// Apps declare their variables once, the way the docs show.
declare module "../../src/index.js" {
  interface Variables {
    typedUser: User;
    typedStart: number;
  }
}

const app = kaelum();

// --- middleware: res.locals is typed by the same declaration ---------------------
export const loadUser: Middleware = (_req, res, next) => {
  res.locals.typedUser = { id: 1, name: "Ada" };
  expectTypeOf(res.locals.typedUser).toEqualTypeOf<User>();
  // @ts-expect-error -- wrong type for a declared variable
  res.locals.typedStart = "now";
  next();
};

app.get("/me", (c) => {
  // --- declared keys are typed ---------------------------------------------------
  expectTypeOf(c.get("typedUser")).toEqualTypeOf<User>();
  c.set("typedStart", Date.now());
  // @ts-expect-error -- wrong type for a declared variable
  c.set("typedUser", "ada");

  // --- undeclared keys still work, untyped -------------------------------------------
  c.set("anything", 42);
  expectTypeOf(c.get("anything")).toEqualTypeOf<unknown>();
  expectTypeOf(c.get<string>("other")).toEqualTypeOf<string | undefined>();

  // --- cookies and files ---------------------------------------------------------------
  expectTypeOf(c.cookies).toEqualTypeOf<Record<string, string>>();
  c.cookie("theme", "dark", { maxAge: 1000 }).clearCookie("old");
  return c.get("typedUser");
});

app.get("/file", (c) => c.file("a.pdf", { root: "storage" }));
app.get("/dl", (c) => c.download("a.pdf", "b.pdf"));
