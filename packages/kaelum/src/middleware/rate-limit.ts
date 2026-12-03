// In-memory, fixed-window rate limiter. No dependencies.

import type { NextFunction, Request, Response } from "express";
import { errorBody } from "../http-error.js";

/** Where hit counts are kept. Implement it to share limits across processes (Redis...). */
export interface RateLimitStore {
  /** Count one hit for `key`; return the hits in the current window and when it resets (ms timestamp). */
  increment(key: string): { totalHits: number; resetTime: number };
  /** Forget the hits of `key`. */
  resetKey(key: string): void;
  /** Release timers and connections. */
  shutdown(): void;
}

/** Options of `rateLimit()` and `security.rateLimit`. */
export interface RateLimitOptions {
  /** Window length in ms. Default 15 minutes. */
  windowMs?: number;
  /** Requests allowed per window and key. Default 100. */
  max?: number;
  /** Response when limited: a message for the standard error body, or a body of your own. */
  message?: string | object;
  /** Status when limited. Default 429. */
  statusCode?: number;
  /** What identifies a client. Default `req.ip`. */
  keyGenerator?: (req: Request) => string;
  /** Requests that are never counted. */
  skip?: (req: Request) => boolean;
  /** Send the `RateLimit-*` and `Retry-After` headers. Default true. */
  headers?: boolean;
  /** Default: in memory, per process. */
  store?: RateLimitStore;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace -- augmenting Express's global types requires it
  namespace Express {
    interface Request {
      /** Set by the rate limiter: the limit, requests left in the window, and when it resets (ms timestamp). */
      rateLimit?: { limit: number; remaining: number; resetTime: number };
    }
  }
}

/**
 * In-memory store for tracking request counts per key.
 * Automatically cleans up expired entries on an interval.
 */
class MemoryStore {
  windowMs: number;
  hits: Map<string, { hits: number; resetTime: number }>;
  _cleanupInterval: NodeJS.Timeout;

  /**
   * @param {number} windowMs - window duration in milliseconds
   */
  constructor(windowMs: number) {
    this.windowMs = windowMs;
    /** @type {Map<string, { hits: number, resetTime: number }>} */
    this.hits = new Map();
    // clean up expired entries every 60s (or every window if shorter)
    this._cleanupInterval = setInterval(
      () => this._cleanup(),
      Math.min(windowMs, 60000)
    );
    // don't block process exit
    if (this._cleanupInterval.unref) {
      this._cleanupInterval.unref();
    }
  }

  /**
   * Increment the hit counter for a key.
   * @param {string} key
   * @returns {{ totalHits: number, resetTime: number }}
   */
  increment(key: string) {
    const now = Date.now();
    const entry = this.hits.get(key);

    if (entry && now < entry.resetTime) {
      entry.hits += 1;
      return { totalHits: entry.hits, resetTime: entry.resetTime };
    }

    // new window
    const resetTime = now + this.windowMs;
    const record = { hits: 1, resetTime };
    this.hits.set(key, record);
    return { totalHits: 1, resetTime };
  }

  /**
   * Reset the counter for a specific key.
   * @param {string} key
   */
  resetKey(key: string) {
    this.hits.delete(key);
  }

  /**
   * Remove expired entries from the store.
   */
  _cleanup() {
    const now = Date.now();
    for (const [key, entry] of this.hits) {
      if (now >= entry.resetTime) {
        this.hits.delete(key);
      }
    }
  }

  /**
   * Shut down the store and clear the cleanup interval.
   */
  shutdown() {
    clearInterval(this._cleanupInterval);
    this.hits.clear();
  }
}

/**
 * Create a rate-limiting middleware function.
 *
 * @param {Object} [options]
 * @param {number}   [options.windowMs=900000]   - window duration in ms (default 15 min)
 * @param {number}   [options.max=100]           - max requests per window per key
 * @param {string|Object} [options.message]      - response body when limited
 * @param {number}   [options.statusCode=429]    - HTTP status when limited
 * @param {Function} [options.keyGenerator]      - (req: Request) => string  (default: req.ip)
 * @param {Function} [options.skip]              - (req: Request) => boolean (default: false)
 * @param {boolean}  [options.headers=true]      - send standard rate-limit headers
 * @param {Object}   [options.store]             - custom store (must implement increment/resetKey/shutdown)
 * @returns {Function} Express middleware
 */
function rateLimit(options: RateLimitOptions = {}) {
  const {
    windowMs = 15 * 60 * 1000,
    max = 100,
    message = errorBody(429, "Too many requests, please try again later."),
    statusCode = 429,
    keyGenerator = (req: Request) => req.ip ?? req.socket.remoteAddress ?? "unknown",
    skip = () => false,
    headers = true,
    store: customStore,
  } = options;

  const store = customStore || new MemoryStore(windowMs);

  /**
   * Express middleware function.
   */
  function rateLimitMiddleware(req: Request, res: Response, next: NextFunction) {
    // allow skipping for certain requests
    if (skip(req)) {
      return next();
    }

    const key = keyGenerator(req);
    const { totalHits, resetTime } = store.increment(key);
    const remaining = Math.max(0, max - totalHits);

    // attach rate-limit info to request for downstream use
    req.rateLimit = { limit: max, remaining, resetTime };

    // set standard headers
    if (headers) {
      res.setHeader("RateLimit-Limit", String(max));
      res.setHeader("RateLimit-Remaining", String(remaining));
      res.setHeader(
        "RateLimit-Reset",
        String(Math.ceil(resetTime / 1000))
      );
    }

    // exceeded limit
    if (totalHits > max) {
      if (headers) {
        const retryAfter = Math.ceil((resetTime - Date.now()) / 1000);
        res.setHeader("Retry-After", String(Math.max(retryAfter, 0)));
      }

      const body = typeof message === "string" ? errorBody(statusCode, message) : message;
      return res.status(statusCode).json(body);
    }

    next();
  }

  return rateLimitMiddleware;
}

export { rateLimit, MemoryStore };
