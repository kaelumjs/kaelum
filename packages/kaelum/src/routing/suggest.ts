import type { RouteInfo } from "./types.js";

/** Edit distance between two strings (insertions, deletions, substitutions). */
function distance(a: string, b: string): number {
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      current[j] = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
    }
    previous = current;
  }
  return previous[b.length]!;
}

const segments = (path: string) => path.split("/").filter(Boolean);

/**
 * How far a request path is from a route path. Params match any segment, so
 * `/users/42` is 0 away from `/users/:id`.
 */
function score(requestPath: string, routePath: string): number {
  const asked = segments(requestPath.toLowerCase());
  const route = segments(routePath.toLowerCase());
  if (asked.length !== route.length) return distance(asked.join("/"), route.join("/"));

  let total = 0;
  route.forEach((segment, i) => {
    if (!segment.startsWith(":") && segment !== "*") total += distance(asked[i]!, segment);
  });
  return total;
}

/**
 * Registered routes close to a path that matched nothing, best first, as
 * "GET /users/:id". Used for the development 404.
 */
export function suggestRoutes(requestPath: string, routes: RouteInfo[], limit = 3): string[] {
  const threshold = Math.max(2, Math.floor(requestPath.length / 4));
  return routes
    .map((route) => ({ route, score: score(requestPath, route.path) }))
    .filter(({ score }) => score > 0 && score <= threshold)
    .sort((a, b) => a.score - b.score)
    .slice(0, limit)
    .map(({ route }) => `${route.method} ${route.path}`);
}
