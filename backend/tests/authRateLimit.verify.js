// Pins the rate-limit wiring, which was silently inert.
//
// WHY THIS FILE EXISTS: the credential limiters were once mounted in server.js as
//
//     app.use("/api/auth", authRoutes);
//     app.use("/api/auth/register", authLimiter);
//
// Express dispatches in registration order, so the router answered POST /register
// and finished the response before the limiter was reached. Both credential routes
// were unlimited in production while the comment above the mount asserted they were
// limited. A grep for the limiter name finds it, a unit test of the limiter function
// passes, and nothing notices -- the bug is in the ORDERING, which only an actual
// HTTP request through the assembled router can observe.
//
// The limiters now live on the routes themselves (registerLimiter 50/15min,
// passwordLimiter 20/15min, separate per-IP buckets) and this test asserts both
// the ordering and the separation.
//
// Run: node tests/authRateLimit.verify.js   (or: npm run verify -w backend)

let failures = 0;

// src/config/firebase.js calls process.exit(1) at REQUIRE time when credentials are
// absent, and this test reaches it transitively (routes/auth -> transactionController
// -> config/firebase) for the profile-URL invalidator.
//
// Placeholder ENV VARS ARE NOT ENOUGH: admin.credential.cert() actually parses the
// private key as PEM and throws "Invalid PEM formatted message". The module is stubbed
// out instead, which is the pattern tests/authMiddleware.verify.js already uses.
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://placeholder.supabase.co";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "placeholder-key";

const firebaseConfigPath = require.resolve("../src/config/firebase");
require.cache[firebaseConfigPath] = {
  id: firebaseConfigPath,
  filename: firebaseConfigPath,
  loaded: true,
  exports: {
    admin: { firestore: () => ({ FieldPath: { documentId: () => "__name__" } }) },
    db: {},
    auth: {},
    FieldPath: { documentId: () => "__name__" },
  },
};

function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`);
}

/** Minimal express-rate-limit-compatible stub, so the test does not spend 15 minutes
 *  waiting for a real window to expire. */
function stubLimiter({ max, message }) {
  const hits = new Map();
  const fn = (req, res, next) => {
    const key = req.ip || "unknown";
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    if (n > max) {
      res.status(429).json({ error: message || "Too many authentication attempts, please try again later" });
      return;
    }
    next();
  };
  fn.hits = hits;
  fn.max = max;
  // Each credential route has its OWN per-IP bucket (register 50, password 20 in
  // production; both shrunk here so the test trips quickly). Tests reset between
  // phases so each route's enforcement can be judged on its own; the independence
  // of the two buckets is then asserted explicitly.
  fn.reset = () => hits.clear();
  return fn;
}

// ── Intercept the limiter module before requiring the router ──────────────────
const rateLimitsPath = require.resolve("../src/middleware/rateLimits");
const realRateLimits = require(rateLimitsPath);

const AUTH_LIMIT = 3; // small enough to trip in a test
const limiterCalls = [];

function instrument(stub) {
  return function observableLimiter(req, res, next) {
    limiterCalls.push(`${req.method} ${req.originalUrl}`);
    return stub(req, res, next);
  };
}

const stubbedRegisterLimiter = Object.assign(
  stubLimiter({ max: AUTH_LIMIT, message: "Too many registration attempts, please try again later" }),
  { __calls: limiterCalls },
);
const stubbedPasswordLimiter = Object.assign(
  stubLimiter({ max: AUTH_LIMIT }),
  { __calls: limiterCalls },
);

require.cache[rateLimitsPath].exports = {
  ...realRateLimits,
  registerLimiter: instrument(stubbedRegisterLimiter),
  passwordLimiter: instrument(stubbedPasswordLimiter),
  // Older name still exported by the real module; keep it pointing at the
  // password stub so any leftover import cannot silently unlimited itself.
  authLimiter: instrument(stubbedPasswordLimiter),
};

// A body that satisfies registerSchema, so the assertions below measure the rate
// limiter and not the validator. Sending {} returned 400 for every request, which
// made "first 3 succeed" indistinguishable from "limit not enforced".
const VALID_REGISTRATION = {
  role: "student",
  firstName: "Ana",
  lastName: "Reyes",
  email: "ana@example.co",
  password: "hunter2secret",
  schoolId: "23-000039",
  course: "BIT",
  year: "3",
  section: "A",
};

// The real router, with the real middleware chain around it.
//
// ORDER MATTERS: every stub must be installed BEFORE requiring the router, because
// require() resolves and caches its whole dependency graph on first load. Loading
// authRoutes first and stubbing afterwards would exercise the real controllers --
// which is what produced "FATAL: Missing Firebase credentials" on the first run of
// this file.
const express = require("express");

// Controllers are stubbed so the test measures ROUTING, not Firestore. The real
// controller would need Firebase credentials and would reject on its own terms.
const controllerPath = require.resolve("../src/controllers/authController");
require.cache[controllerPath] = {
  id: controllerPath,
  filename: controllerPath,
  loaded: true,
  exports: {
    register: (req, res) => res.status(201).json({ uid: "u1" }),
    getProfile: (req, res) => res.json({ uid: "u1", role: "student" }),
    updateProfile: (req, res) => res.json({ uid: "u1" }),
    changePassword: (req, res) => res.json({ ok: true }),
  },
};

// verifyToken would otherwise reject with 401 before the limiter is reached on
// /password, making the limiter untestable. Replaced with a pass-through.
const authMiddlewarePath = require.resolve("../src/middleware/auth");
require.cache[authMiddlewarePath] = {
  id: authMiddlewarePath,
  filename: authMiddlewarePath,
  loaded: true,
  exports: {
    verifyToken: (req, res, next) => next(),
    authorize: () => (req, res, next) => next(),
    attachRole: (req, res, next) => next(),
    ensureProfile: async () => {},
    errorHandler: (err, req, res, _next) => res.status(500).json({ error: err.message }),
  },
};

const authRoutes = require("../src/routes/auth");

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

/** Drives the app with node's http server, no supertest dependency. */
function makeServer() {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });
}

function request(server, method, path, body) {
  const { port } = server.address();
  const payload = body === undefined ? undefined : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = require("node:http").request(
      {
        host: "127.0.0.1",
        port,
        method,
        path,
        headers: {
          "Content-Type": "application/json",
          ...(payload ? { "Content-Length": Buffer.byteLength(payload) } : {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (c) => (raw += c));
        res.on("end", () => resolve({ status: res.statusCode, body: raw }));
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

(async () => {
  const server = await makeServer();
  const resetBuckets = () => {
    stubbedRegisterLimiter.reset();
    stubbedPasswordLimiter.reset();
  };

  // ── 1. POST /register is actually limited ───────────────────────────────────
  console.log("--- POST /api/auth/register is rate limited ---");
  resetBuckets();
  const statuses = [];
  for (let i = 0; i < AUTH_LIMIT + 2; i++) {
    statuses.push((await request(server, "POST", "/api/auth/register", VALID_REGISTRATION)).status);
  }
  check(
    `the first ${AUTH_LIMIT} valid registrations reach the controller (201)`,
    statuses.slice(0, AUTH_LIMIT).every((s) => s === 201),
    `got ${JSON.stringify(statuses)}`,
  );
  check(
    `requests past the limit get 429`,
    statuses.slice(AUTH_LIMIT).every((s) => s === 429),
    `got ${JSON.stringify(statuses)}`,
  );
  check(
    "the limiter middleware actually executed",
    limiterCalls.length >= AUTH_LIMIT + 2,
    `recorded ${limiterCalls.length} invocations`,
  );
  check(
    "  and it was invoked for the register route specifically",
    limiterCalls.some((c) => c.includes("/api/auth/register")),
    `recorded ${JSON.stringify(limiterCalls)}`,
  );

  // ── 2. PUT /password is actually limited ────────────────────────────────────
  console.log("--- PUT /api/auth/password is rate limited ---");
  resetBuckets();
  const pw = [];
  for (let i = 0; i < AUTH_LIMIT + 2; i++) {
    pw.push((await request(server, "PUT", "/api/auth/password", { newPassword: "another-secret" })).status);
  }
  check(
    "the first password changes reach the controller",
    pw[0] === 200,
    `got ${JSON.stringify(pw)}`,
  );
  check(
    "password changes past the limit get 429",
    pw.slice(AUTH_LIMIT).every((s) => s === 429),
    `got ${JSON.stringify(pw)}`,
  );
  check(
    "  and the limiter ran on the password route",
    limiterCalls.some((c) => c.includes("/api/auth/password")),
    `recorded ${JSON.stringify(limiterCalls)}`,
  );

  // ── 3. Register and password have SEPARATE per-IP budgets ──────────────────
  // The old design shared one 20/15min bucket across both routes: a lab burning
  // the register budget locked out password changes from the same IP (and a
  // password-reset storm could starve registration). Each route now has its own
  // bucket, so exhausting one must not throttle the other.
  console.log("--- register and password use separate per-IP budgets ---");
  resetBuckets();
  const separate = [];
  for (let i = 0; i < AUTH_LIMIT; i++) {
    separate.push((await request(server, "POST", "/api/auth/register", VALID_REGISTRATION)).status);
  }
  // Register budget now exhausted by register alone.
  separate.push((await request(server, "PUT", "/api/auth/password", { newPassword: "another-secret" })).status);
  check(
    "password still succeeds after register exhausted its own budget",
    separate[separate.length - 1] === 200,
    `got ${JSON.stringify(separate)}`,
  );
  check(
    "register and password track hits in different buckets",
    stubbedRegisterLimiter.hits.size >= 1 && stubbedPasswordLimiter.hits.size >= 1
      && stubbedRegisterLimiter !== stubbedPasswordLimiter,
    `register buckets: ${JSON.stringify([...stubbedRegisterLimiter.hits.entries()])}, `
      + `password buckets: ${JSON.stringify([...stubbedPasswordLimiter.hits.entries()])}`,
  );
  // And the reverse: password exhaustion must not block registration either.
  resetBuckets();
  const reverse = [];
  for (let i = 0; i < AUTH_LIMIT; i++) {
    reverse.push((await request(server, "PUT", "/api/auth/password", { newPassword: "another-secret" })).status);
  }
  reverse.push((await request(server, "POST", "/api/auth/register", VALID_REGISTRATION)).status);
  check(
    "register still succeeds after password exhausted its own budget",
    reverse[reverse.length - 1] === 201,
    `got ${JSON.stringify(reverse)}`,
  );

  // ── 4. GET /profile stays unlimited ─────────────────────────────────────────
  // The regression to avoid while fixing #1: putting a limiter on the whole
  // /api/auth mount would throttle profile reads, and on shared-NAT labs that
  // spends the entire login budget on one page load per user.
  console.log("--- GET /api/auth/profile is NOT rate limited ---");
  resetBuckets();
  const profileStatuses = [];
  for (let i = 0; i < AUTH_LIMIT + 5; i++) {
    profileStatuses.push((await request(server, "GET", "/api/auth/profile")).status);
  }
  check(
    "profile reads are never throttled",
    profileStatuses.every((s) => s === 200),
    `got ${JSON.stringify(profileStatuses)}`,
  );

  // ── 5. PUT /profile stays unlimited ─────────────────────────────────────────
  console.log("--- PUT /api/auth/profile is NOT rate limited ---");
  const upd = [];
  for (let i = 0; i < AUTH_LIMIT + 5; i++) {
    upd.push((await request(server, "PUT", "/api/auth/profile", { firstName: "Ana" })).status);
  }
  check(
    "profile updates are never throttled",
    upd.every((s) => s === 200),
    `got ${JSON.stringify(upd)}`,
  );

  server.close();

  // ── 6. Static assertion: no mount may appear after the auth router ──────────
  console.log("--- no limiter is mounted after the auth router in server.js ---");
  const fs = require("node:fs");
  const path = require("node:path");
  const serverSrc = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const routerIdx = serverSrc.indexOf('app.use("/api/auth", authRoutes)');
  const strayLimiter = /app\.use\(\s*"\/api\/auth[^"]*"\s*,\s*\w*[Ll]imiter\s*\)/.exec(serverSrc);
  check(
    "server.js mounts no limiter on an /api/auth path",
    strayLimiter === null,
    strayLimiter ? `found: ${strayLimiter[0]}` : "",
  );
  check(
    "the /api/auth router is still mounted",
    routerIdx !== -1,
    "",
  );
  const routesSrc = fs.readFileSync(path.join(__dirname, "..", "src", "routes", "auth.js"), "utf8");
  check(
    "registerLimiter is applied to POST /register",
    /router\.post\("\/register",\s*registerLimiter/.test(routesSrc),
    "",
  );
  check(
    "passwordLimiter is applied to PUT /password",
    /router\.put\("\/password",\s*passwordLimiter/.test(routesSrc),
    "",
  );
  check(
    "register and password no longer share the authLimiter import",
    !/\{[^}]*\bauthLimiter\b[^}]*\}\s*=\s*require\(["'].*rateLimits["']/.test(routesSrc)
      && !/router\.(post|put)\([^)]*\bauthLimiter\b/.test(routesSrc),
    "",
  );

  // ── 7. Production config values ─────────────────────────────────────────────
  console.log("--- production limiter config ---");
  const rateLimitsSrc = fs.readFileSync(path.join(__dirname, "..", "src", "middleware", "rateLimits.js"), "utf8");
  check(
    "registerLimiter max is 50 per 15 minutes",
    /registerLimiter\s*=\s*limiter\(\{[^}]*max:\s*50/m.test(rateLimitsSrc),
    "",
  );
  check(
    "passwordLimiter max is 20 per 15 minutes",
    /passwordLimiter\s*=\s*limiter\(\{[^}]*max:\s*20/m.test(rateLimitsSrc),
    "",
  );

  console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error("test harness error:", err);
  process.exit(1);
});