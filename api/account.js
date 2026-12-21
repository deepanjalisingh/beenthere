import { createClient } from "@supabase/supabase-js";
import { profileView, signupProfile, profilePatch } from "../lib/profiles.js";

const TABLE = "platform_profiles";
const clientOptions = {
  auth: {
    persistSession: false,
    autoRefreshToken: false,
    detectSessionInUrl: false,
  },
};
const fail = (status, message) => Object.assign(new Error(message), { status });

function cookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "").split(";").map((part) => {
      const i = part.indexOf("=");
      return i < 0
        ? ["", ""]
        : [part.slice(0, i).trim(), part.slice(i + 1).trim()];
    }),
  );
}
function setSession(res, session) {
  const options = "; Path=/; HttpOnly; Secure; SameSite=Lax";
  res.setHeader("Set-Cookie", [
    `bt_access=${session?.access_token || ""}; Max-Age=${session ? 604800 : 0}${options}`,
    `bt_refresh=${session?.refresh_token || ""}; Max-Age=${session ? 604800 : 0}${options}`,
  ]);
}

export function createHandler({
  makeClient = createClient,
  env = process.env,
} = {}) {
  return async function handler(req, res) {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("Vary", "Cookie");
    try {
      if (!["GET", "POST", "PATCH"].includes(req.method))
        throw fail(405, "Method not allowed.");
      if (req.method !== "GET") {
        let origin;
        try {
          origin = new URL(req.headers.origin);
        } catch {
          throw fail(403, "Same-origin request required.");
        }
        if (origin.protocol !== "https:" || origin.host !== req.headers.host)
          throw fail(403, "Same-origin request required.");
        if (!req.headers["content-type"]?.startsWith("application/json"))
          throw fail(415, "JSON required.");
      }
      if (!env.SUPABASE_URL || !env.SUPABASE_ANON_KEY || !env.SUPABASE_KEY) {
        throw fail(
          503,
          "Account service is not configured. Contact the administrator.",
        );
      }
      // The service-role client is server-only; every privileged operation checks the verified user below.
      const db = makeClient(env.SUPABASE_URL, env.SUPABASE_KEY, clientOptions);
      const auth = makeClient(
        env.SUPABASE_URL,
        env.SUPABASE_ANON_KEY,
        clientOptions,
      );
      const action = req.query.action || "session";
      const body = req.body || {};
      const saved = cookies(req);
      async function identity(required = true) {
        if (!saved.bt_access && !saved.bt_refresh) {
          if (required) throw fail(401, "Please sign in.");
          return null;
        }
        let verified = saved.bt_access
          ? await auth.auth.getUser(saved.bt_access)
          : { error: true };
        // Do not turn transient Auth outages into logout or refresh storms.
        if (
          (verified.error &&
            [400, 401, 403].includes(verified.error.status) &&
            saved.bt_refresh) ||
          (!saved.bt_access && saved.bt_refresh)
        ) {
          const refresh = await auth.auth.refreshSession({
            refresh_token: saved.bt_refresh,
          });
          if (!refresh.error && refresh.data.session) {
            setSession(res, refresh.data.session);
            verified = { data: { user: refresh.data.user } };
          } else if (refresh.error && refresh.error.status >= 500) {
            throw fail(
              503,
              "Sign-in service temporarily unavailable. Try again.",
            );
          }
        }
        if (verified.error || !verified.data?.user) {
          if (
            verified.error &&
            ![400, 401, 403].includes(verified.error.status)
          )
            throw fail(
              503,
              "Sign-in service temporarily unavailable. Try again.",
            );
          setSession(res, null);
          if (required)
            throw fail(401, "Your session expired. Please sign in again.");
          return null;
        }
        const { data, error } = await db
          .from(TABLE)
          .select("*")
          .eq("user_id", verified.data.user.id)
          .single();
        if (error || !data)
          throw fail(
            503,
            "Your profile could not be loaded. Contact the administrator.",
          );
        return data;
      }
      async function list(role, admin) {
        let query = db.from(TABLE).select("*").eq("role", role);
        if (!admin && role === "mentor")
          query = query.eq("approval_status", "APPROVED");
        const { data, error } = await query.order("created_at", {
          ascending: false,
        });
        if (error)
          throw fail(503, "Profiles could not be loaded. Please try again.");
        return data.map((row) => profileView(row, { privateFields: admin }));
      }
      if (action === "signup" && req.method === "POST") {
        const profile = signupProfile(body);
        const storage = await db.from(TABLE).select("user_id").limit(1);
        if (storage.error)
          throw fail(
            503,
            "Registration storage is not ready. Contact the administrator.",
          );
        const { data, error } = await auth.auth.signUp({
          email: profile.email,
          password: body.password,
          options: { data: { beenthere_profile: profile } },
        });
        if (error) {
          if (error.status === 429)
            throw fail(429, "Too many attempts. Please try again later.");
          throw fail(
            400,
            "Registration failed. Check your details, or sign in if already registered.",
          );
        }
        // Supabase may intentionally obfuscate an existing confirmed account.
        if (!data.session && data.user?.identities?.length === 0) {
          return res.status(201).json({ confirmationRequired: true });
        }
        if (!data.user?.id)
          throw fail(
            503,
            "Registration could not be verified. Please try signing in.",
          );
        const stored = await db
          .from(TABLE)
          .select("user_id")
          .eq("user_id", data.user.id)
          .single();
        if (stored.error || !stored.data)
          throw fail(
            503,
            "Your profile was not saved. Contact the administrator before trying again.",
          );
        if (data.session) setSession(res, data.session);
        // The database trigger creates the profile atomically with the Auth user, including when email confirmation is required.
        return res.status(201).json({ confirmationRequired: !data.session });
      }
      if (action === "login" && req.method === "POST") {
        if (typeof body.email !== "string" || typeof body.password !== "string")
          throw fail(400, "Email and password required.");
        const { data, error } = await auth.auth.signInWithPassword({
          email: body.email.trim(),
          password: body.password,
        });
        if (error || !data.session)
          throw fail(
            error?.status === 429 ? 429 : 401,
            "Sign-in failed. Check your email, password, and email confirmation.",
          );
        setSession(res, data.session);
        return res.status(200).json({ ok: true });
      }
      if (action === "logout" && req.method === "POST") {
        if (saved.bt_access) {
          const { error } = await db.auth.admin.signOut(
            saved.bt_access,
            "local",
          );
          if (error && ![401, 403, 404].includes(error.status))
            throw fail(503, "Could not sign out. Please try again.");
        }
        setSession(res, null);
        return res.status(200).json({ ok: true });
      }
      if (action === "session" && req.method === "GET") {
        const user = await identity(false);
        return res
          .status(200)
          .json({
            user: user ? profileView(user, { privateFields: true }) : null,
          });
      }
      if (action === "mentors" && req.method === "GET") {
        const user = await identity(false);
        return res
          .status(200)
          .json(await list("mentor", user?.role === "admin"));
      }
      if (action === "seekers" && req.method === "GET") {
        const user = await identity();
        if (user.role !== "admin")
          throw fail(403, "Administrator access required.");
        return res.status(200).json(await list("seeker", true));
      }
      if (action === "review" && req.method === "PATCH") {
        const user = await identity();
        if (user.role !== "admin")
          throw fail(403, "Administrator access required.");
        if (
          !["APPROVED", "REJECTED"].includes(body.status) ||
          typeof body.id !== "string"
        )
          throw fail(400, "Invalid review.");
        const { data, error } = await db
          .from(TABLE)
          .update({
            approval_status: body.status,
            review_note:
              typeof body.note === "string" ? body.note.slice(0, 2000) : "",
          })
          .eq("user_id", body.id)
          .eq("role", "mentor")
          .select("*")
          .single();
        if (error || !data)
          throw fail(503, "Review was not saved. Please try again.");
        return res.status(200).json(profileView(data, { privateFields: true }));
      }
      if (action === "profile" && req.method === "PATCH") {
        const user = await identity();
        if (user.role !== "mentor" || body.id !== user.user_id)
          throw fail(403, "You can only edit your own mentor profile.");
        // Credentials, role, email, and approval can never be supplied by the browser.
        const patch = profilePatch(body.profile);
        const { data, error } = await db
          .from(TABLE)
          .update({
            profile: { ...user.profile, ...patch },
            approval_status: "PENDING",
          })
          .eq("user_id", user.user_id)
          .select("*")
          .single();
        if (error || !data)
          throw fail(503, "Profile was not saved. Please try again.");
        return res.status(200).json(profileView(data, { privateFields: true }));
      }
      throw fail(404, "Account action not found.");
    } catch (error) {
      return res
        .status(error.status || 503)
        .json({
          error: error.status
            ? error.message
            : "Account service unavailable. Please try again.",
        });
    }
  };
}
export default createHandler();
