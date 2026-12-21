import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { createHandler } from "../api/account.js";
import { profileView, profilePatch } from "../lib/profiles.js";
const env = {
  SUPABASE_URL: "https://example.invalid",
  SUPABASE_KEY: "test-service",
  SUPABASE_ANON_KEY: "test-public",
};
const mentor = {
  user_id: "mentor-id",
  email: "mentor@example.invalid",
  role: "mentor",
  approval_status: "PENDING",
  profile: { name: "Mentor", topics: [] },
  created_at: "2026-12-21",
};
const admin = { ...mentor, user_id: "admin-id", role: "admin" };
function setup({
  role,
  dbFailure = false,
  authFailure = false,
  confirmed = true,
  refresh = false,
} = {}) {
  let writes = 0,
    signup;
  const rows = [
    mentor,
    admin,
    { ...mentor, user_id: "approved-id", approval_status: "APPROVED" },
  ];
  const db = {
    from() {
      let filters = [],
        patch;
      const query = {
        select() {
          return query;
        },
        eq(k, v) {
          filters.push([k, v]);
          return query;
        },
        update(value) {
          writes++;
          patch = value;
          return query;
        },
        order() {
          return query;
        },
        limit() {
          return query;
        },
        single() {
          return query.then((value) => ({
            ...value,
            data: value.data?.[0] ?? null,
          }));
        },
        then(resolve, reject) {
          const result = dbFailure
            ? { error: { message: "private SQL error" } }
            : {
                data: rows
                  .filter((r) => filters.every(([k, v]) => r[k] === v))
                  .map((r) => ({ ...r, ...patch })),
              };
          return Promise.resolve(result).then(resolve, reject);
        },
      };
      return query;
    },
    auth: { admin: { signOut: async () => ({ error: null }) } },
  };
  const session = {
    access_token: "test-access",
    refresh_token: "test-refresh",
  };
  const auth = {
    auth: {
      getUser: async () =>
        role && !refresh
          ? {
              data: {
                user: { id: role === "admin" ? "admin-id" : "mentor-id" },
              },
            }
          : { error: { status: 401 } },
      refreshSession: async () => ({
        data: { session, user: { id: "mentor-id" } },
      }),
      signUp: async (input) => {
        signup = input;
        return authFailure
          ? { error: { status: 400 } }
          : {
              data: {
                session: confirmed ? session : null,
                user: { id: "mentor-id", identities: [{}] },
              },
            };
      },
      signInWithPassword: async () =>
        authFailure ? { error: { status: 400 } } : { data: { session } },
    },
  };
  const handler = createHandler({
    env,
    makeClient: (_, key) => (key === env.SUPABASE_KEY ? db : auth),
  });
  async function request(action, method = "GET", body = {}, extra = {}) {
    let status, payload;
    const headers = {};
    const res = {
      setHeader(k, v) {
        headers[k] = v;
      },
      status(s) {
        status = s;
        return this;
      },
      json(v) {
        payload = v;
        return this;
      },
    };
    await handler(
      {
        method,
        body,
        query: { action },
        headers: {
          host: "app.example.invalid",
          origin: "https://app.example.invalid",
          "content-type": "application/json",
          ...(role || refresh
            ? { cookie: "bt_access=test-access; bt_refresh=test-refresh" }
            : {}),
          ...extra,
        },
      },
      res,
    );
    return { status, body: payload, headers };
  }
  return { request, writes: () => writes, signup: () => signup };
}
const signup = {
  name: "New User",
  email: "person@example.invalid",
  password: "only-a-test-password",
  role: "mentor",
  topics: ["Admissions"],
};
test("registration uses Auth and whitelisted profile metadata; tokens stay in HttpOnly cookies", async () => {
  const s = setup();
  const r = await s.request("signup", "POST", {
    ...signup,
    approval_status: "APPROVED",
  });
  assert.equal(r.status, 201);
  assert.equal(
    s.signup().options.data.beenthere_profile.approval_status,
    undefined,
  );
  assert.equal(s.signup().options.data.beenthere_profile.password, undefined);
  assert.ok(
    r.headers["Set-Cookie"].every((c) =>
      c.includes("HttpOnly; Secure; SameSite=Lax"),
    ),
  );
  assert.equal(JSON.stringify(r.body).includes("test-access"), false);
});
test("email confirmation does not manufacture an authenticated session", async () => {
  const s = setup({ confirmed: false });
  const r = await s.request("signup", "POST", signup);
  assert.equal(r.body.confirmationRequired, true);
  assert.equal(r.headers["Set-Cookie"], undefined);
});
test("failed signup is not success", async () =>
  assert.equal(
    (await setup({ authFailure: true }).request("signup", "POST", signup))
      .status,
    400,
  ));
test("cannot register as admin", async () =>
  assert.equal(
    (await setup().request("signup", "POST", { ...signup, role: "admin" }))
      .status,
    400,
  ));
test("password is required and verified at login", async () => {
  assert.equal(
    (await setup().request("login", "POST", { email: signup.email })).status,
    400,
  );
  assert.equal(
    (await setup({ authFailure: true }).request("login", "POST", signup))
      .status,
    401,
  );
});
test("public directory excludes pending mentors and private email", async () => {
  const r = await setup().request("mentors");
  assert.equal(r.status, 200);
  assert.equal(r.body.length, 1);
  assert.equal(r.body[0].status, "APPROVED");
  assert.equal(r.body[0].email, undefined);
});
test("admin sees shared pending profiles including email", async () => {
  const r = await setup({ role: "admin" }).request("mentors");
  assert.equal(r.body.length, 2);
  assert.equal(r.body[0].email, mentor.email);
});
test("anonymous and ordinary users cannot enumerate seekers or approve mentors", async () => {
  for (const role of [undefined, "mentor"])
    for (const [action, method] of [
      ["seekers", "GET"],
      ["review", "PATCH"],
    ]) {
      const s = setup({ role });
      const r = await s.request(action, method, {
        id: mentor.user_id,
        status: "APPROVED",
      });
      assert.ok([401, 403].includes(r.status));
      assert.equal(s.writes(), 0);
    }
});
test("only server-verified admins can persist review", async () => {
  const s = setup({ role: "admin" });
  const r = await s.request("review", "PATCH", {
    id: mentor.user_id,
    status: "APPROVED",
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "APPROVED");
  assert.equal(s.writes(), 1);
});
test("database failure never reports a successful review or load", async () => {
  assert.equal(
    (await setup({ dbFailure: true }).request("mentors")).status,
    503,
  );
  assert.equal(
    (
      await setup({ role: "admin", dbFailure: true }).request(
        "review",
        "PATCH",
        { id: mentor.user_id, status: "APPROVED" },
      )
    ).status,
    503,
  );
});
test("profile edits are owner-only, reset approval, and do not accept role changes", async () => {
  const s = setup({ role: "mentor" });
  assert.equal(
    (
      await s.request("profile", "PATCH", {
        id: "other-id",
        profile: { bio: "Test" },
      })
    ).status,
    403,
  );
  const r = await s.request("profile", "PATCH", {
    id: mentor.user_id,
    profile: { bio: "Test", role: "admin", status: "APPROVED" },
  });
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "PENDING");
  assert.equal(r.body.role, "mentor");
});
test("invalid profile fields are rejected", () => {
  assert.throws(() => profilePatch({ topics: "bad" }));
  assert.throws(() => profilePatch({ availableSlots: [{ isBooked: "yes" }] }));
});
test("refresh re-verifies the session and restores the persisted mentor role", async () => {
  const r = await setup({ refresh: true }).request("session");
  assert.equal(r.status, 200);
  assert.equal(r.body.user.role, "mentor");
  assert.ok(r.headers["Set-Cookie"]);
});
test("cross-origin mutations and non-JSON requests are rejected", async () => {
  const s = setup();
  assert.equal(
    (
      await s.request("signup", "POST", signup, {
        origin: "https://attacker.invalid",
      })
    ).status,
    403,
  );
  assert.equal(
    (
      await s.request("signup", "POST", signup, {
        "content-type": "text/plain",
      })
    ).status,
    415,
  );
});
test("logout clears both cookies and session response is never cached", async () => {
  const s = setup({ role: "mentor" });
  const r = await s.request("logout", "POST");
  assert.ok(r.headers["Set-Cookie"].every((c) => c.includes("Max-Age=0")));
  assert.equal(
    (await s.request("session")).headers["Cache-Control"],
    "private, no-store",
  );
});
test("directory model has all collection fields required by the existing UI", () => {
  const v = profileView(mentor);
  for (const key of [
    "schools",
    "companies",
    "formats",
    "availableSlots",
    "topics",
    "languages",
    "reviews",
  ])
    assert.ok(Array.isArray(v[key]));
});
test("missing migration/storage prevents signup before Auth creates a user", async () => {
  const s = setup({ dbFailure: true });
  const r = await s.request("signup", "POST", signup);
  assert.equal(r.status, 503);
  assert.equal(s.signup(), undefined);
});
