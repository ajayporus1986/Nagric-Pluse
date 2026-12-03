-- 0019 Notifications (Phase 5, spec F09).
--
-- Citizens are told when their complaint moves, without chasing offices.
-- Rules from the spec, enforced in worker/notify.ts:
--   * template-only messages, bilingual, approved (no free text reaches a phone)
--   * quiet hours: no SMS between 21:00 and 08:00 India time except emergencies
--   * at most one SMS per complaint per day unless the citizen asked for more
--   * anonymous filers get nothing pushed (there is no one to push to)
--   * delivery outcome stored; failures retried with backoff, then shown to operators
-- Events are read from intake.grievance_events (append-only) over a lookback
-- window; outbox.dedupe_key (the event id) makes that idempotent, and no
-- module has to know that notifications exist.

CREATE SCHEMA notify;
REVOKE ALL ON SCHEMA notify FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_notify_rw') THEN CREATE ROLE np_notify_rw NOLOGIN; END IF;
END $$;

CREATE TABLE notify.templates (
  code             text NOT NULL CHECK (code ~ '^[A-Z][A-Z0-9_]{2,60}$'),
  locale           text NOT NULL CHECK (locale IN ('hi','en')),
  channel          text NOT NULL DEFAULT 'SMS' CHECK (channel IN ('SMS')),
  body             text NOT NULL CHECK (length(body) BETWEEN 1 AND 480),
  dlt_template_id  text,                    -- TRAI DLT registration id, set by the operator before go-live
  approved         boolean NOT NULL DEFAULT true,
  PRIMARY KEY (code, locale, channel)
);

-- Placeholders: {ref} reference number, {date} a date. Nothing else is ever substituted.
INSERT INTO notify.templates (code, locale, body) VALUES
  ('GRIEVANCE_FILED', 'hi', 'नागरिक पल्स: आपकी शिकायत {ref} दर्ज हो गई है। स्थिति देखने के लिए यही संख्या रखें।'),
  ('GRIEVANCE_FILED', 'en', 'Nagrik Pulse: your complaint {ref} is registered. Keep this number to track it.'),
  ('STATUS_ACKNOWLEDGED', 'hi', 'नागरिक पल्स: शिकायत {ref} कार्यालय ने स्वीकार कर ली है।'),
  ('STATUS_ACKNOWLEDGED', 'en', 'Nagrik Pulse: complaint {ref} has been accepted by the office.'),
  ('STATUS_IN_PROGRESS', 'hi', 'नागरिक पल्स: शिकायत {ref} पर काम चल रहा है।'),
  ('STATUS_IN_PROGRESS', 'en', 'Nagrik Pulse: work has started on complaint {ref}.'),
  ('STATUS_RESOLVED', 'hi', 'नागरिक पल्स: कार्यालय के अनुसार शिकायत {ref} हल हो गई है। क्या सच में ठीक हुआ? {date} तक ऐप में पुष्टि करें।'),
  ('STATUS_RESOLVED', 'en', 'Nagrik Pulse: the office says complaint {ref} is resolved. Is it really fixed? Confirm in the app by {date}.'),
  ('STATUS_REJECTED', 'hi', 'नागरिक पल्स: शिकायत {ref} कार्यालय ने अस्वीकार की है। आप ऐप में कारण देख सकते हैं और अपील कर सकते हैं।'),
  ('STATUS_REJECTED', 'en', 'Nagrik Pulse: complaint {ref} was rejected by the office. See the app for next steps, including appeal.'),
  ('STATUS_CLOSED', 'hi', 'नागरिक पल्स: शिकायत {ref} बंद हो गई है।'),
  ('STATUS_CLOSED', 'en', 'Nagrik Pulse: complaint {ref} is closed.'),
  ('STATUS_MERGED', 'hi', 'नागरिक पल्स: शिकायत {ref} उसी समस्या की दूसरी शिकायत से जोड़ी गई है। आपको उसी के अपडेट मिलेंगे।'),
  ('STATUS_MERGED', 'en', 'Nagrik Pulse: complaint {ref} was joined with another report of the same problem. You will get its updates.'),
  ('APPEAL_DECIDED', 'hi', 'नागरिक पल्स: शिकायत {ref} की अपील पर आदेश हो गया है। ऐप में देखें।'),
  ('APPEAL_DECIDED', 'en', 'Nagrik Pulse: an order has been made on your appeal for complaint {ref}. See the app.');

CREATE TABLE notify.preferences (
  citizen_id   uuid PRIMARY KEY REFERENCES citizen.citizens(id),
  sms_enabled  boolean NOT NULL DEFAULT true,
  every_update boolean NOT NULL DEFAULT false,  -- true lifts the one-SMS-per-complaint-per-day cap
  updated_at   timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notify.outbox (
  id            bigserial PRIMARY KEY,
  recipient_id  uuid NOT NULL REFERENCES citizen.citizens(id),
  grievance_id  uuid REFERENCES intake.grievances(id),
  template_code text NOT NULL,
  vars          jsonb NOT NULL DEFAULT '{}',
  priority      text NOT NULL DEFAULT 'NORMAL' CHECK (priority IN ('NORMAL','EMERGENCY')),
  status        text NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENT','FAILED','SUPPRESSED')),
  reason        text CHECK (reason IS NULL OR length(reason) <= 200), -- why suppressed or failed
  attempts      integer NOT NULL DEFAULT 0,
  not_before    timestamptz NOT NULL DEFAULT now(),
  dedupe_key    text NOT NULL UNIQUE,                                  -- one message per source event
  created_at    timestamptz NOT NULL DEFAULT now(),
  sent_at       timestamptz
);
CREATE INDEX notify_outbox_due ON notify.outbox (not_before) WHERE status = 'QUEUED';
CREATE INDEX notify_outbox_grievance ON notify.outbox (grievance_id, sent_at);

CREATE TABLE notify.deliveries (
  id          bigserial PRIMARY KEY,
  outbox_id   bigint NOT NULL REFERENCES notify.outbox(id),
  channel     text NOT NULL,
  result      text NOT NULL CHECK (result IN ('SENT','ERROR')),
  detail      text CHECK (detail IS NULL OR length(detail) <= 200),
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE notify.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL, hits integer NOT NULL);

SELECT audit.create_outbox('notify');

GRANT USAGE ON SCHEMA notify TO np_notify_rw;
GRANT SELECT ON notify.templates TO np_notify_rw;
GRANT SELECT, INSERT, UPDATE ON notify.preferences, notify.outbox, notify.rate_limits TO np_notify_rw;
GRANT SELECT, INSERT ON notify.deliveries TO np_notify_rw;
GRANT USAGE ON SEQUENCE notify.outbox_id_seq, notify.deliveries_id_seq TO np_notify_rw;
GRANT INSERT ON notify.audit_outbox TO np_notify_rw;
GRANT USAGE ON SEQUENCE notify.audit_outbox_id_seq TO np_notify_rw;

GRANT USAGE ON SCHEMA intake TO np_notify_rw;
GRANT SELECT ON intake.grievance_events TO np_notify_rw;
GRANT SELECT (id, reference_code, citizen_id, complainant_type, node_id, status) ON intake.grievances TO np_notify_rw;
GRANT USAGE ON SCHEMA citizen TO np_notify_rw;
GRANT SELECT (id, mobile_number_enc, preferred_locale, status) ON citizen.citizens TO np_notify_rw;
GRANT USAGE ON SCHEMA "case" TO np_notify_rw;
GRANT SELECT (grievance_id, window_expires_at) ON "case".closure_confirmations TO np_notify_rw;

GRANT USAGE ON SCHEMA notify TO np_audit_relay;
GRANT SELECT, DELETE ON notify.audit_outbox TO np_audit_relay;
