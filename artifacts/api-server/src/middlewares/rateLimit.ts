import rateLimit, { type Options } from "express-rate-limit";

const ONE_MINUTE_MS = 60_000;

// Clients are keyed by IP. app.ts sets `trust proxy` to the single hop in
// front of the server, so req.ip is the caller rather than the proxy.
function createRateLimit(limit: number, overrides: Partial<Options> = {}) {
  return rateLimit({
    windowMs: ONE_MINUTE_MS,
    limit,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler(_req, res, _next, options) {
      res.status(options.statusCode).json({
        error: "Too many requests. Please try again shortly.",
      });
    },
    ...overrides,
  });
}

// Authenticated REST routes: rooms, profile, moderation and admin.
export const apiRateLimit = createRateLimit(300);

// Each request starts a paid model call, so this limit is much tighter.
export const aiRateLimit = createRateLimit(20);

// Clerk delivers from a small pool of addresses and retries failures, so this
// limit only stops floods of unsigned requests.
export const webhookRateLimit = createRateLimit(600);
