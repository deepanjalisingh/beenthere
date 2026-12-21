# Shared account/profile rollout (required before merging)

The previous frontend stored member accounts in localStorage and did not verify
passwords. This change uses Supabase Auth and a server-only `platform_profiles`
table. A database trigger creates the profile in the same transaction as the Auth
user, including when confirmation email is required. The browser receives only
HttpOnly, Secure, SameSite cookies, not database credentials or Auth tokens.

## Staging first

1. Use a **separate staging Supabase project** for the PR preview. Configure email
   and password sign-in, email confirmation, and the permitted confirmation
   redirect/site URL for that preview in Supabase Auth. Confirmed users return to
   the website and sign in with their password; the app does not consume URL tokens.
2. Run `supabase/migrations/202612210001_shared_profiles.sql` against that
   database. It enables RLS and revokes direct anonymous/authenticated access;
   the API verifies identity and reads roles from this table, not user metadata.
3. Configure these **server-side** environment variables for the preview:
   - `SUPABASE_URL`: staging project URL.
   - `SUPABASE_ANON_KEY`: staging project's publishable/anon key for Auth.
   - `SUPABASE_KEY`: staging project's **service-role** key, used only on the server.
     An anon key in this variable is insufficient. Never expose this key in HTML.
     Enter each value yourself at the CLI prompt, for example:
   ```sh
   vercel env add SUPABASE_ANON_KEY --project beenthere-aufx --scope deepanjali --environment preview
   ```
   Use the same command with `SUPABASE_URL` and `SUPABASE_KEY` as needed.
   Redeploy the preview after setting configuration. Do not copy production
   credentials into the preview or send credentials in chat.
4. Register and confirm a staging administrator's normal account. Promote that
   verified user's **Auth UUID**, from a trusted database session:
   ```sql
   update public.platform_profiles set role = 'admin'
   where user_id = '<verified-auth-user-uuid>'::uuid;
   ```
   There is no default admin password and registration cannot grant admin access.
5. In one browser, register a seeker and mentor, confirm their emails, and sign in.
   In another browser, sign in as admin and verify both records appear. Approve
   the mentor; verify it appears to a signed-out visitor. Verify rejection and
   profile edits persist across sign-out/reload, and a bad password is rejected.
   New/edited mentors remain private until approved. Test logout and session
   refresh. If profile storage fails, registration must fail without showing success.

## Production release

Back up the production Supabase database first. Repeat the migration and Auth/
environment setup for production, reconcile roles and real legacy records, then
merge/deploy only after staging acceptance. Use `--environment production` for
production variable commands. Existing `SUPABASE_URL` and `SUPABASE_KEY` can stay
only if they refer to the intended project and the latter is a service-role key.
Do not run the migration twice; use your migration runner to track application.

### Existing data and behavior changes

- Browser-only demo accounts are **not authenticated accounts**. They cannot be
  safely migrated with a password: no real password was stored. Ask those users
  to register/confirm again. Old local profile caches are discarded, not imported.
- Existing Supabase Auth users are conservatively backfilled as seekers; verify
  any real mentor/admin roles and reconcile them from a trusted database session.
- `mentor_profiles` and `bookings` are not dropped or rewritten. The profile
  directory now uses `platform_profiles`. Review/export real legacy mentors and
  map them to verified Auth UUIDs before switching production; never blindly
  trust emails or browser-supplied roles. The legacy schema is not in this repo,
  so automatic import would risk misassigning personal data.
- Signup confirmation email is sent by Supabase Auth. The legacy mentor receipt/
  admin notification and unauthenticated email-test hook are retired; saving does
  not depend on a Resend delivery. Restore notification automation separately if
  required, after the database transaction commits.
- This fixes accounts, profiles, and mentor review, not the other prototype
  features. Legacy booking/safety/review routes, demo booking data, payments,
  credential-upload verification, and their authorization need a separate review
  before treating the entire marketplace as production-ready.

## Repository checks

`npm ci && npm test` runs API failure/authorization tests, frontend state-flow
reproductions, and the actual SQL migration/trigger in isolated PostgreSQL
(PGlite). It never connects to production or sends emails. The repository contains
only bundled frontend code, not its original React source: the provider and auth
modal sections in `index.html` were expanded for a reviewable targeted edit. Do
not regenerate the HTML from the old unused asset bundle or it will undo the fix.
