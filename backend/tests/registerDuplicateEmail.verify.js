// Pins the duplicate-email path on POST /api/auth/register.
//
// WHY THIS FILE EXISTS: the Admin SDK and the client SDK spell the same
// condition differently --
//
//   Admin SDK  createUser -> auth/email-already-exists
//   client SDK signIn     -> auth/email-already-in-use
//
// The controller only checked the client spelling, so a real duplicate email
// fell through to the outer catch and came back as HTTP 500 "Registration
// failed. Please try again." The frontend then showed "The server had a
// problem" instead of the "This email is already registered" banner with a
// "Sign in instead" action.
//
// This test drives the REAL register controller through the REAL router with
// auth.createUser stubbed to throw each code, and asserts 409 + the exact
// body the frontend matches on. No Firebase project, no network.
//
// Run: node tests/registerDuplicateEmail.verify.js   (or: npm run verify -w backend)

let failures = 0;

function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  if (!ok) failures++;
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${ok || !detail ? "" : `\n        ${detail}`}`);
}

// ── Stubs installed BEFORE any app require (require cache is sticky) ──────────
process.env.SUPABASE_URL = process.env.SUPABASE_URL || "https://placeholder.supabase.co";
process.env.SUPABASE_SERVICE_KEY = process.env.SUPABASE_SERVICE_KEY || "placeholder-key";

/** Which error code (or null for success) auth.createUser should throw. */
let createUserBehaviour = null;
const createUserCalls = [];

function makeAuthError(code) {
  // Mirrors firebase-admin's FirebaseAuthError: code is `auth/<code>`.
  const err = new Error(`Firebase: Error (${code}).`);
  err.code = code;
  return err;
}

const firebaseConfigPath = require.resolve("../src/config/firebase");
require.cache[firebaseConfigPath] = {
  id: firebaseConfigPath,
  filename: firebaseConfigPath,
  loaded: true,
  exports: {
    admin: { firestore: () => ({ FieldPath: { documentId: () => "__name__" } }) },
    db: {
      collection: () => ({ doc: () => ({ set: async () => {} }) }),
    },
    auth: {
      createUser: async (props) => {
        createUserCalls.push(props);
        if (createUserBehaviour) throw makeAuthError(createUserBehaviour);
        return { uid: "new-uid-123" };
      },
      setCustomUserClaims: async () => {},
    },
    FieldPath: { documentId: () => "__name__" },
  },
};

// Profile-URL invalidator pulls in transactionController -> Firebase; not on
// the register path, so stub the module the route imports.
const transactionControllerPath = require.resolve("../src/controllers/transactionController");
require.cache[transactionControllerPath] = {
  id: transactionControllerPath,
  filename: transactionControllerPath,
  loaded: true,
  exports: { invalidateProfileUrl: (req, res, next) => next() },
};

// verifyToken is not on POST /register; stub anyway so requiring the route
// never needs real credential verification for the other endpoints.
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

const express = require("express");
const authRoutes = require("../src/routes/auth");

const app = express();
app.use(express.json());
app.use("/api/auth", authRoutes);

const VALID_REGISTRATION = {
  role: "student",
  firstName: "Ana",
  lastName: "Reyes",
  email: "existing@example.com",
  password: "hunter2secret",
  schoolId: "23-000039",
  course: "BIT",
  year: "3rd Year",
  section: "A",
};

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
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(raw);
          } catch {
            parsed = raw;
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      },
    );
    req.on("error", reject);
    req.end(payload);
  });
}

(async () => {
  const server = await makeServer();

  // ── 1. Admin SDK spelling: auth/email-already-exists ────────────────────────
  console.log("--- duplicate email (Admin SDK: auth/email-already-exists) ---");
  createUserBehaviour = "auth/email-already-exists";
  createUserCalls.length = 0;
  const dupExists = await request(server, "POST", "/api/auth/register", VALID_REGISTRATION);
  check("returns HTTP 409", dupExists.status === 409, `got ${dupExists.status} ${JSON.stringify(dupExists.body)}`);
  check(
    "body message is exactly what the frontend matches",
    dupExists.body?.error === "This email is already registered",
    `got ${JSON.stringify(dupExists.body)}`,
  );
  check("createUser was actually called", createUserCalls.length === 1, `calls=${createUserCalls.length}`);
  check(
    "and the submitted email was the one sent to Firebase",
    createUserCalls[0]?.email === VALID_REGISTRATION.email,
    `got ${JSON.stringify(createUserCalls[0])}`,
  );

  // ── 2. Client SDK spelling still maps to 409 (defensive) ───────────────────
  console.log("--- duplicate email (client spelling: auth/email-already-in-use) ---");
  createUserBehaviour = "auth/email-already-in-use";
  createUserCalls.length = 0;
  const dupInUse = await request(server, "POST", "/api/auth/register", VALID_REGISTRATION);
  check("returns HTTP 409", dupInUse.status === 409, `got ${dupInUse.status} ${JSON.stringify(dupInUse.body)}`);
  check(
    "body message is the same",
    dupInUse.body?.error === "This email is already registered",
    `got ${JSON.stringify(dupInUse.body)}`,
  );

  // ── 3. A new (non-duplicate) registration still succeeds ───────────────────
  console.log("--- new email registration still works ---");
  createUserBehaviour = null;
  createUserCalls.length = 0;
  const fresh = await request(server, "POST", "/api/auth/register", {
    ...VALID_REGISTRATION,
    email: "brand-new@example.com",
  });
  check("returns HTTP 201", fresh.status === 201, `got ${fresh.status} ${JSON.stringify(fresh.body)}`);
  check(
    "response carries the new uid",
    fresh.body?.id === "new-uid-123",
    `got ${JSON.stringify(fresh.body)}`,
  );

  // ── 4. Frontend contract: 409 + this message trips the existing-account path
  // (Mirrors isAlreadyRegistered / registrationErrorMessage in SignUpForm.jsx.
  // Kept in sync by asserting the exact strings those branches match on.)
  console.log("--- frontend 409 contract (SignUpForm.jsx matchers) ---");
  {
    const err = new Error(dupExists.body.error);
    err.status = dupExists.status;
    const isAlreadyRegistered =
      err.status === 409
      || err.message.includes("already registered")
      || err.message.includes("email-already-in-use")
      || err.code === "auth/email-already-in-use";
    check("isAlreadyRegistered(err) is true", isAlreadyRegistered === true);
    check("it is NOT classified as a 500 server error", !(err.status >= 500));
    check(
      "message does not fall into the generic 'Registration failed' branch",
      !err.message.includes("Registration failed"),
    );
  }

  // ── 5. Static: both controllers accept the Admin SDK code ──────────────────
  console.log("--- controller source accepts auth/email-already-exists ---");
  const fs = require("node:fs");
  const path = require("node:path");
  const authSrc = fs.readFileSync(path.join(__dirname, "..", "src", "controllers", "authController.js"), "utf8");
  const adminSrc = fs.readFileSync(path.join(__dirname, "..", "src", "controllers", "adminController.js"), "utf8");
  check(
    "authController checks auth/email-already-exists",
    authSrc.includes('err.code === "auth/email-already-exists"'),
    "",
  );
  check(
    "authController still checks auth/email-already-in-use",
    authSrc.includes('err.code === "auth/email-already-in-use"'),
    "",
  );
  check(
    "adminController checks auth/email-already-exists",
    adminSrc.includes('err.code === "auth/email-already-exists"'),
    "",
  );
  check(
    "adminController still checks auth/email-already-in-use",
    adminSrc.includes('err.code === "auth/email-already-in-use"'),
    "",
  );

  server.close();
  console.log(failures === 0 ? "\nALL TESTS PASSED" : `\n${failures} FAILURE(S)`);
  process.exit(failures === 0 ? 0 : 1);
})().catch((err) => {
  console.error("test harness error:", err);
  process.exit(1);
});
