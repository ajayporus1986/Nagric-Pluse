-- 0021 Statutory appeals, penalty and compensation register (Phase 5, spec F11).
--
-- Turns the right to appeal under a state's public services guarantee Act
-- (UP: Janhit Guarantee Adhiniyam, 2011) into a few taps, and records any
-- penalty or compensation the appellate authority orders.
--   * windows and deadlines come ONLY from appeal.service_rules, loaded per
--     notified service from the Act and its rules; with no rule loaded, no
--     appeal can be filed (NP-APPEAL-0009) rather than guessing a window
--   * level 1 goes to the service's first appeal officer post; level 2 to the
--     second appellate authority (at the service's area)
--   * orders and register entries are append-only; amounts are entered exactly
--     as ordered; the platform never computes a payable amount or deducts pay

CREATE SCHEMA appeal;
REVOKE ALL ON SCHEMA appeal FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_appeal_rw') THEN CREATE ROLE np_appeal_rw NOLOGIN; END IF;
END $$;

-- Current rule per service; every load is also kept in rules_history.
CREATE TABLE appeal.service_rules (
  service_id                   uuid PRIMARY KEY REFERENCES registry.services(id),
  first_appeal_window_days     integer NOT NULL CHECK (first_appeal_window_days BETWEEN 1 AND 365),
  first_appeal_decision_days   integer NOT NULL CHECK (first_appeal_decision_days BETWEEN 1 AND 365),
  second_appeal_window_days    integer NOT NULL CHECK (second_appeal_window_days BETWEEN 1 AND 365),
  second_appeal_decision_days  integer NOT NULL CHECK (second_appeal_decision_days BETWEEN 1 AND 365),
  source_reference             text NOT NULL CHECK (length(source_reference) BETWEEN 3 AND 300), -- section / rule / notification number
  loaded_by                    uuid NOT NULL,
  loaded_at                    timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE appeal.rules_history (
  id          bigserial PRIMARY KEY,
  service_id  uuid NOT NULL REFERENCES registry.services(id),
  rule        jsonb NOT NULL,
  loaded_by   uuid NOT NULL,
  loaded_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE appeal.appeals (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  grievance_id      uuid NOT NULL REFERENCES intake.grievances(id),
  level             smallint NOT NULL CHECK (level IN (1, 2)),
  citizen_id        uuid NOT NULL REFERENCES citizen.citizens(id),
  service_id        uuid NOT NULL REFERENCES registry.services(id),
  grounds           text NOT NULL CHECK (length(grounds) BETWEEN 10 AND 4000),
  status            text NOT NULL DEFAULT 'FILED' CHECK (status IN ('FILED','HEARING','DECIDED')),
  routed_post_id    uuid REFERENCES registry.posts(id),     -- first appeal officer post (level 1)
  routed_user_id    uuid,                                    -- holder of that post when filed; NULL if vacant
  routed_node_id    text NOT NULL REFERENCES platform.scope_nodes(id),
  post_vacant       boolean NOT NULL DEFAULT false,          -- sent to the district for assignment
  decision_due_at   timestamptz NOT NULL,
  created_at        timestamptz NOT NULL DEFAULT now(),
  decided_at        timestamptz,
  UNIQUE (grievance_id, level)
);
CREATE INDEX appeals_queue ON appeal.appeals (routed_node_id, status);
CREATE INDEX appeals_citizen ON appeal.appeals (citizen_id);

CREATE TABLE appeal.hearings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id     uuid NOT NULL REFERENCES appeal.appeals(id),
  scheduled_at  timestamptz NOT NULL,
  mode          text NOT NULL CHECK (mode IN ('IN_PERSON','PHONE','VIDEO')),
  place_or_note text CHECK (place_or_note IS NULL OR length(place_or_note) <= 500),
  created_by    uuid NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE appeal.orders (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  appeal_id       uuid NOT NULL UNIQUE REFERENCES appeal.appeals(id),
  decision        text NOT NULL CHECK (decision IN ('ALLOWED','PARTLY_ALLOWED','DISMISSED','REMANDED')),
  text_en         text NOT NULL CHECK (length(text_en) BETWEEN 10 AND 8000),
  text_hi         text NOT NULL CHECK (length(text_hi) BETWEEN 10 AND 8000),
  order_reference text NOT NULL CHECK (length(order_reference) BETWEEN 1 AND 200),
  ordered_on      date NOT NULL,
  recorded_by     uuid NOT NULL,
  recorded_at     timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE appeal.penalty_register (
  id               bigserial PRIMARY KEY,
  order_id         uuid NOT NULL REFERENCES appeal.orders(id),
  kind             text NOT NULL CHECK (kind IN ('PENALTY','COMPENSATION')),
  amount_paise     bigint NOT NULL CHECK (amount_paise > 0),       -- exactly as ordered
  officer_post_id  uuid REFERENCES registry.posts(id),             -- whom a penalty is imposed on (post, as ordered)
  order_reference  text NOT NULL CHECK (length(order_reference) BETWEEN 1 AND 200),
  entered_by       uuid NOT NULL,
  entered_at       timestamptz NOT NULL DEFAULT now(),
  CHECK (kind <> 'PENALTY' OR officer_post_id IS NOT NULL)
);

CREATE TABLE appeal.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL, hits integer NOT NULL);

SELECT audit.create_outbox('appeal');

GRANT USAGE ON SCHEMA appeal TO np_appeal_rw;
GRANT SELECT, INSERT, UPDATE ON appeal.service_rules TO np_appeal_rw;
GRANT SELECT, INSERT ON appeal.rules_history, appeal.hearings, appeal.orders, appeal.penalty_register TO np_appeal_rw;
GRANT SELECT, INSERT ON appeal.appeals TO np_appeal_rw;
GRANT UPDATE (status, decided_at) ON appeal.appeals TO np_appeal_rw;
GRANT USAGE ON SEQUENCE appeal.rules_history_id_seq, appeal.penalty_register_id_seq TO np_appeal_rw;
GRANT SELECT, INSERT, UPDATE ON appeal.rate_limits TO np_appeal_rw;
GRANT INSERT ON appeal.audit_outbox TO np_appeal_rw;
GRANT USAGE ON SEQUENCE appeal.audit_outbox_id_seq TO np_appeal_rw;

GRANT USAGE ON SCHEMA intake TO np_appeal_rw;
GRANT SELECT (id, reference_code, citizen_id, service_id, node_id, status, sla_due_at, created_at, subject) ON intake.grievances TO np_appeal_rw;
GRANT SELECT ON intake.grievance_events TO np_appeal_rw;
GRANT USAGE ON SCHEMA registry TO np_appeal_rw;
GRANT SELECT ON registry.services, registry.posts, registry.post_holders, registry.offices TO np_appeal_rw;

-- Notification of an appeal decision reads the appeal and its grievance.
GRANT USAGE ON SCHEMA appeal TO np_notify_rw;
GRANT SELECT (id, grievance_id, citizen_id, status, decided_at) ON appeal.appeals TO np_notify_rw;
-- The citizen's own complaint view lists its appeals.
GRANT USAGE ON SCHEMA appeal TO np_intake_rw;
GRANT SELECT (id, grievance_id, level, status, decision_due_at, created_at, decided_at, post_vacant) ON appeal.appeals TO np_intake_rw;
GRANT SELECT (appeal_id, decision, text_en, text_hi, order_reference, ordered_on) ON appeal.orders TO np_intake_rw;
-- Access export (data rights) includes appeals.
GRANT USAGE ON SCHEMA appeal TO np_consent_rw;
GRANT SELECT (id, grievance_id, level, status, grounds, created_at, decided_at, citizen_id) ON appeal.appeals TO np_consent_rw;

GRANT USAGE ON SCHEMA appeal TO np_audit_relay;
GRANT SELECT, DELETE ON appeal.audit_outbox TO np_audit_relay;
