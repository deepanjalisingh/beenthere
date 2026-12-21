import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { profileView } from "../lib/profiles.js";
const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
const provider = html
  .slice(
    html.indexOf("Hj = ({ children: e }) => {") + 5,
    html.indexOf("ot=()=>{", html.indexOf("Hj = ({ children: e }) => {")),
  )
  .trim()
  .replace(/,$/, "");
function browser(server, { user = null, fail = false } = {}) {
  let state = [],
    cursor = 0,
    effects = [],
    seen = [],
    session = user;
  const requests = [],
    storage = new Map([
      ["beenthere_user", JSON.stringify({ role: "admin", id: "forged-admin" })],
    ]);
  const context = {
    gp: [],
    bp: [],
    xp: [],
    vp: [],
    eb: { Provider: "Provider" },
    s: { jsx: (_, p) => p.value },
    b: {
      useState(initial) {
        const i = cursor++;
        if (!(i in state))
          state[i] = typeof initial === "function" ? initial() : initial;
        return [
          state[i],
          (value) =>
            (state[i] = typeof value === "function" ? value(state[i]) : value),
        ];
      },
      useCallback: (fn) => fn,
      useMemo: (fn) => fn(),
      useEffect(fn, deps) {
        const i = cursor++;
        if (!seen[i] || deps.some((v, k) => v !== seen[i][k])) {
          effects.push(fn);
          seen[i] = deps;
        }
      },
    },
    localStorage: {
      getItem: (k) => storage.get(k) ?? null,
      setItem: (k, v) => storage.set(k, v),
      removeItem: (k) => storage.delete(k),
    },
    accountRequest: async (action, { body } = {}) => {
      requests.push(action);
      if (fail && action === "signup") throw new Error("Database unavailable");
      if (action === "session") return { user: session };
      if (action === "signup") {
        const row = {
          user_id: `user-${server.length}`,
          role: body.role,
          email: body.email,
          profile: body,
          approval_status: "PENDING",
        };
        server.push(row);
        session = profileView(row, { privateFields: true });
        return { confirmationRequired: false };
      }
      if (action === "logout") {
        session = null;
        return { ok: true };
      }
      if (action === "mentors")
        return server
          .filter(
            (p) =>
              p.role === "mentor" &&
              (session?.role === "admin" || p.approval_status === "APPROVED"),
          )
          .map((p) =>
            profileView(p, { privateFields: session?.role === "admin" }),
          );
      if (action === "seekers") {
        assert.equal(session.role, "admin");
        return server
          .filter((p) => p.role === "seeker")
          .map((p) => profileView(p, { privateFields: true }));
      }
      throw new Error("Unexpected action " + action);
    },
    setTimeout: () => 0,
    window: { scrollTo() {} },
    console,
  };
  vm.createContext(context);
  const component = vm.runInContext("(" + provider + ")", context);
  const render = () => {
    cursor = 0;
    effects = [];
    const app = component({ children: null });
    effects.forEach((fn) => fn());
    return app;
  };
  const settle = async () => {
    let app;
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
      app = render();
    }
    return app;
  };
  return { render, settle, requests, storage };
}
test("browser cannot restore a forged local admin account", async () => {
  const b = browser([]);
  b.render();
  const app = await b.settle();
  assert.equal(app.currentUser, null);
  assert.equal(app.activeRole, "visitor");
  assert.equal(b.storage.get("beenthere_user"), undefined);
});
test("actual frontend registrations are shared with a separate admin browser", async () => {
  const db = [];
  const member = browser(db);
  member.render();
  let app = await member.settle();
  await app.registerSeeker({
    name: "Seeker",
    email: "seeker@example.invalid",
    password: "test-password",
    stageOrInterest: "Admissions",
  });
  app = await member.settle();
  assert.equal(app.currentUser.role, "seeker");
  assert.ok(member.requests.includes("signup"));
  const admin = browser(db, { user: { id: "admin", role: "admin" } });
  admin.render();
  let adminApp = await admin.settle();
  assert.equal(adminApp.registeredSeekers.length, 1);
  assert.equal(adminApp.registeredSeekers[0].name, "Seeker");
  await app.logout();
  app = await member.settle();
  await app.registerMentor({
    name: "Mentor",
    email: "mentor@example.invalid",
    password: "test-password",
    topics: [],
  });
  app = await member.settle();
  assert.equal(app.currentUser.role, "mentor");
  assert.equal(app.mentors[0].email, "mentor@example.invalid");
  assert.equal(app.mentors[0].status, "PENDING");
  // A newly opened independent admin session reads persisted pending applications.
  const admin2 = browser(db, { user: { id: "admin", role: "admin" } });
  admin2.render();
  adminApp = await admin2.settle();
  assert.equal(adminApp.pendingMentors.length, 1);
  const visitor = browser(db);
  visitor.render();
  assert.equal((await visitor.settle()).mentors.length, 0);
});
test("failed registration does not manufacture a local account or success navigation", async () => {
  const b = browser([], { fail: true });
  b.render();
  let app = await b.settle();
  await assert.rejects(
    app.registerSeeker({ name: "Test" }),
    /Database unavailable/,
  );
  app = await b.settle();
  assert.equal(app.currentUser, null);
  assert.equal(app.activeView, "home");
  assert.equal(app.registeredSeekers.length, 0);
});
test("mentor session restores its persisted role after opening a fresh browser", async () => {
  const user = profileView(
    {
      user_id: "id",
      role: "mentor",
      email: "m@example.invalid",
      profile: { name: "Mentor" },
      approval_status: "PENDING",
    },
    { privateFields: true },
  );
  const b = browser([], { user });
  b.render();
  const app = await b.settle();
  assert.equal(app.activeRole, "mentor");
  assert.equal(app.mentors[0].id, "id");
});
