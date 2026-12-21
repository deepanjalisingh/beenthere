import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { PGlite } from "@electric-sql/pglite";
test("actual SQL trigger atomically persists profiles and prevents metadata privilege escalation", async () => {
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
 create schema auth; create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb);
 insert into auth.users values('00000000-0000-0000-0000-000000000001','existing@example.invalid','{"name":"Existing"}');`);
    await db.exec(
      fs.readFileSync(
        new URL(
          "../supabase/migrations/202612210001_shared_profiles.sql",
          import.meta.url,
        ),
        "utf8",
      ),
    );
    const insert = async (id, email, metadata) =>
      db.query("insert into auth.users values($1,$2,$3)", [
        id,
        email,
        JSON.stringify(metadata),
      ]);
    await insert(
      "00000000-0000-0000-0000-000000000002",
      "mentor@example.invalid",
      {
        beenthere_profile: {
          name: "Mentor",
          role: "mentor",
          topics: ["Math", {}, "Science"],
          approval_status: "APPROVED",
        },
      },
    );
    await insert(
      "00000000-0000-0000-0000-000000000003",
      "seeker@example.invalid",
      { beenthere_profile: { name: "Seeker", role: "admin" } },
    );
    const { rows } = await db.query(
      "select role,approval_status,profile from public.platform_profiles order by email",
    );
    assert.equal(rows.length, 3);
    assert.equal(rows[0].role, "seeker");
    assert.equal(rows[1].role, "mentor");
    assert.equal(rows[1].approval_status, "PENDING");
    assert.deepEqual(rows[1].profile.topics, ["Math", "Science"]);
    assert.equal(rows[2].role, "seeker");
    await db.exec("set role anon");
    await assert.rejects(db.query("select * from public.platform_profiles"));
    await db.exec("reset role");
    // Failure to persist a profile rolls back the Auth-user insert in the same statement.
    await db.exec(
      `alter table public.platform_profiles add constraint reject_failure_test check (email <> 'fail@example.invalid')`,
    );
    await assert.rejects(
      insert("00000000-0000-0000-0000-000000000004", "fail@example.invalid", {
        beenthere_profile: { role: "seeker" },
      }),
    );
    assert.equal(
      (
        await db.query(
          "select * from auth.users where email='fail@example.invalid'",
        )
      ).rows.length,
      0,
    );
  } finally {
    await db.close();
  }
});
