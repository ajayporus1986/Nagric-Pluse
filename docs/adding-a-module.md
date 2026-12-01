# Adding a module or feature

Nagrik Pulse is built from Lego modules. Each module owns one Postgres schema and
one least-privilege database role, registers its features in the manifest, writes
its audit events to its own outbox, and is switched on, off or killed per area by
policy. Follow this list exactly; CI and the tests check most of it.

## New module `foo`

1. **Migration** `db/migrations/00NN_foo.sql`:
   - `CREATE SCHEMA foo; REVOKE ALL ON SCHEMA foo FROM PUBLIC;`
   - role `np_foo_rw` (NOLOGIN, `IF NOT EXISTS`), grants on its own tables only;
     `GRANT USAGE ON SCHEMA public TO np_foo_rw` if it uses ltree operators (`<@`, `nlevel`);
   - `SELECT audit.create_outbox('foo');` plus `GRANT INSERT` and sequence `USAGE` on
     `foo.audit_outbox` to `np_foo_rw`, and `SELECT, DELETE` to `np_audit_relay`;
   - new change-request kinds: `INSERT INTO platform.change_request_kinds (kind, module, added_in) VALUES (...)`.
     Never rewrite a shared CHECK constraint.
   - reading another module's data: grant column-level `SELECT` on exactly the columns needed.
     Never write into another module's schema.
2. **Wiring** (one line each):
   - `apps/api/src/core/config.ts`: `DATABASE_URL_FOO`, the production check, `db.foo`, the redacted host;
   - `apps/api/src/db/pools.ts`: the pool and `closePools`;
   - `apps/api/src/audit/outbox.ts`: the schema name and outbox table;
   - `apps/api/src/db/module-rate-limit.ts`, if it rate-limits;
   - `apps/api/src/scripts/db-roles.ts`: login `np_foo`, group, `NP_DB_PASSWORD_FOO`;
   - `apps/api/src/worker/jobs.ts`: the relay outbox list;
   - `docker/compose.yaml` and `docker/.env.example`;
   - `docs/operations.md`: the roles table;
   - tests: `apps/api/src/api.integration.test.ts` role list and env, and `apps/web/e2e/global-setup.ts`.
3. **Manifest** `apps/api/src/modules/manifests.ts`: module id, realm, `requires`, and
   features with actions, `auditedActions` and `defaultGrants` by role.
4. **Routes** `apps/api/src/foo/routes.ts`, registered in `apps/api/src/routes.ts`. Every
   route declares `config.access` (`public`, `session`, or `{ kind: 'feature', feature, action, node }`)
   and zod schemas for params, query and body. The OpenAPI document picks them up automatically.
5. **Errors**: codes in `packages/shared/src/errors.ts` (`NP-FOO-0001`…), in English and Hindi,
   then `node scripts/gen-error-docs.mjs` (CI fails if `docs/error-codes.md` is stale).
6. **Change requests** that change policy-like settings go in `apps/api/src/platform/changes.ts`:
   a zod payload in `PAYLOADS`, a `validateChange` case (where it may be raised, what it targets)
   and an apply case.
7. **Console screen** `apps/web/src/pages/FooPage.tsx`, a tab in `apps/web/src/App.tsx`
   (`needs: ['foo.feature', 'view']`), labels in `apps/web/src/i18n.ts` (en and hi).
   Citizen screens go in `apps/web/src/citizen/`.
8. **Tests**: API integration tests (an `it(...)` block in `api.integration.test.ts`) and,
   for any new screen, a Playwright test in `apps/web/e2e/`.
9. `pnpm -r build && pnpm lint && pnpm typecheck && pnpm test` and the e2e tests must pass.

## Outside data

Connectors live in `apps/api/src/integ/connectors/` and implement `Connector`
(`apps/api/src/integ/connector.ts`). They only fetch, through `ctx.fetch` (allow-listed
https hosts), and return records; the runner stores them in `integ.raw_records`. The
owning domain module maps raw records into its own tables, in a worker job or an
import script. List each source in `integ.sources` (a migration `INSERT`) with honest
`access` and `status`. Never bypass a CAPTCHA, a login or rate limits, and never
scrape a site whose terms forbid it: use `LINK_ONLY` instead.
