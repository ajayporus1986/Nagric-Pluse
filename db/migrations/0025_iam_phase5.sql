-- 0025 IAM and case engine, Phase 5:
--   F73  passkeys (WebAuthn) as the second factor, with clone detection
--   F35  delegation and acting charge: time-boxed, never above one's own roles, no loops, tagged "acting for"
--   F113 interim appointments: role grants with an end date (quorum-approved like any grant), expired automatically
--   F33  escalation ladder: which role (or post) each escalation level reaches, per area

-- ---- F73 -------------------------------------------------------------------
CREATE TABLE iam.passkeys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id         uuid NOT NULL REFERENCES iam.users(id),
  credential_id   text NOT NULL UNIQUE,              -- base64url
  public_key      bytea NOT NULL,                    -- COSE public key
  counter         bigint NOT NULL DEFAULT 0,
  transports      text[] NOT NULL DEFAULT '{}',
  name            text NOT NULL CHECK (length(name) BETWEEN 1 AND 60),
  created_at      timestamptz NOT NULL DEFAULT now(),
  last_used_at    timestamptz,
  revoked_at      timestamptz,
  revoke_reason   text CHECK (revoke_reason IS NULL OR revoke_reason IN ('user','clone_suspected','admin'))
);
CREATE INDEX passkeys_user ON iam.passkeys (user_id) WHERE revoked_at IS NULL;

CREATE TABLE iam.webauthn_challenges (
  user_id     uuid NOT NULL REFERENCES iam.users(id),
  purpose     text NOT NULL CHECK (purpose IN ('REGISTER','AUTHENTICATE')),
  challenge   text NOT NULL,
  expires_at  timestamptz NOT NULL,
  PRIMARY KEY (user_id, purpose)
);

-- ---- F35 -------------------------------------------------------------------
CREATE TABLE iam.delegations (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  from_user     uuid NOT NULL REFERENCES iam.users(id),
  to_user       uuid NOT NULL REFERENCES iam.users(id),
  role          text NOT NULL,
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  starts_at     timestamptz NOT NULL,
  ends_at       timestamptz NOT NULL,
  reason        text NOT NULL CHECK (length(reason) BETWEEN 5 AND 500),
  created_at    timestamptz NOT NULL DEFAULT now(),
  revoked_at    timestamptz,
  revoked_by    uuid,
  CHECK (from_user <> to_user),
  CHECK (ends_at > starts_at AND ends_at <= starts_at + interval '90 days')
);
CREATE INDEX delegations_to ON iam.delegations (to_user) WHERE revoked_at IS NULL;
CREATE INDEX delegations_from ON iam.delegations (from_user) WHERE revoked_at IS NULL;

-- ---- F113 -------------------------------------------------------------------
ALTER TABLE iam.role_assignments ADD COLUMN expires_at timestamptz;

-- ---- F33 --------------------------------------------------------------------
CREATE TABLE "case".escalation_ladder (
  node_id       text NOT NULL REFERENCES platform.scope_nodes(id),
  level         smallint NOT NULL CHECK (level BETWEEN 1 AND 4),
  role          text NOT NULL,                 -- the role that sees cases at this level (at this area or above)
  post_id       uuid REFERENCES registry.posts(id), -- optionally a specific post (its holder)
  source_rule   text NOT NULL CHECK (length(source_rule) BETWEEN 3 AND 300), -- state rule / G.O. the mapping comes from
  set_by        uuid NOT NULL,
  set_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (node_id, level)
);

GRANT SELECT, INSERT, UPDATE ON iam.passkeys, iam.webauthn_challenges, iam.delegations TO np_iam_rw;
GRANT DELETE ON iam.webauthn_challenges TO np_iam_rw;
GRANT UPDATE (revoked_at, revoked_by) ON iam.role_assignments TO np_iam_rw;
GRANT SELECT, INSERT, UPDATE, DELETE ON "case".escalation_ladder TO np_case_rw;
GRANT USAGE ON SCHEMA registry TO np_case_rw;
GRANT SELECT ON registry.posts, registry.post_holders TO np_case_rw;
GRANT USAGE ON SCHEMA iam TO np_case_rw;
GRANT SELECT (id, user_id, role, node_id, revoked_at, expires_at) ON iam.role_assignments TO np_case_rw;
