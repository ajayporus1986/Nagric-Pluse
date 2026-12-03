-- 0020 Consent and data rights (Phase 5, spec F12; DPDP Act, 2023).
--
--   * notices: versioned, bilingual privacy notice with the purposes it asks consent for
--   * records: append-only consent decisions per citizen and purpose; the latest wins
--   * dsr_requests: data-principal rights requests (access, correction, erasure,
--     nominee, grievance) with a due date; the DPO decides exceptions
--   * erasure crypto-shreds identity and media; the de-identified complaint
--     (scrubbed text, area, dates, status) stays for statistics
-- Anonymous filers exercise access and erasure through their receipt secret.

CREATE SCHEMA consent;
REVOKE ALL ON SCHEMA consent FROM PUBLIC;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_consent_rw') THEN CREATE ROLE np_consent_rw NOLOGIN; END IF;
END $$;

CREATE TABLE consent.notices (
  version       integer PRIMARY KEY CHECK (version >= 1),
  text_en       text NOT NULL CHECK (length(text_en) BETWEEN 50 AND 20000),
  text_hi       text NOT NULL CHECK (length(text_hi) BETWEEN 50 AND 20000),
  purposes      jsonb NOT NULL,              -- [{code, required, en, hi}]
  published_by  uuid,                        -- NULL for the seeded first version
  published_at  timestamptz NOT NULL DEFAULT now()
);

-- A first notice so a fresh pod is never without one. The DPO publishes the
-- counsel-approved text as version 2 before go-live (open decision 6).
INSERT INTO consent.notices (version, text_en, text_hi, purposes) VALUES (1,
'Nagrik Pulse is a public grievance service. When you verify your mobile number we keep it encrypted, to sign you in and to send you updates about your complaints. Your complaint text, area, any files you attach, and its progress are shared with the government office that must act on it, and with officers above it who supervise. Personal details you write in a complaint are hidden from every shared summary. You can see, correct or erase your data, name a nominee, and complain to our Data Protection Officer from the Privacy page. Party contact and polls happen only if you separately agree, and you can withdraw that at any time.',
'नागरिक पल्स एक सार्वजनिक शिकायत सेवा है। जब आप अपना मोबाइल नंबर सत्यापित करते हैं तो हम उसे एन्क्रिप्ट करके रखते हैं, ताकि आप साइन इन कर सकें और आपको अपनी शिकायतों के अपडेट भेजे जा सकें। आपकी शिकायत का विवरण, क्षेत्र, जोड़ी गई फ़ाइलें और प्रगति उस सरकारी कार्यालय के साथ साझा होती हैं जिसे कार्रवाई करनी है, और उसके ऊपर के निगरानी अधिकारियों के साथ। शिकायत में लिखी निजी जानकारी हर साझा सारांश से छिपाई जाती है। गोपनीयता पृष्ठ से आप अपना डेटा देख, सुधार या मिटा सकते हैं, नामांकित व्यक्ति चुन सकते हैं और हमारे डेटा संरक्षण अधिकारी से शिकायत कर सकते हैं। दलों से संपर्क और सर्वेक्षण केवल आपकी अलग सहमति से होते हैं, जिसे आप कभी भी वापस ले सकते हैं।',
'[{"code":"GOVT_FOLLOWUP","required":true,"en":"Government offices may contact me about my complaints","hi":"सरकारी कार्यालय मेरी शिकायतों के बारे में मुझसे संपर्क कर सकते हैं"},
  {"code":"PARTY_CONTACT","required":false,"en":"Party workers may contact me about problems in my area","hi":"दल कार्यकर्ता मेरे क्षेत्र की समस्याओं के बारे में मुझसे संपर्क कर सकते हैं"},
  {"code":"PUBLISHER_POLLS","required":false,"en":"I may be invited to public polls","hi":"मुझे सार्वजनिक सर्वेक्षणों में आमंत्रित किया जा सकता है"}]');

CREATE TABLE consent.records (
  id              bigserial PRIMARY KEY,
  citizen_id      uuid NOT NULL REFERENCES citizen.citizens(id),
  purpose         text NOT NULL CHECK (purpose ~ '^[A-Z][A-Z_]{2,40}$'),
  granted         boolean NOT NULL,
  notice_version  integer NOT NULL REFERENCES consent.notices(version),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX consent_records_latest ON consent.records (citizen_id, purpose, id DESC);

CREATE TABLE consent.dsr_requests (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  citizen_id      uuid REFERENCES citizen.citizens(id),     -- NULL for a receipt-holder request
  receipt_hash    bytea,                                    -- anonymous: the complaint's receipt hash
  kind            text NOT NULL CHECK (kind IN ('ACCESS','CORRECTION','ERASURE','NOMINEE','GRIEVANCE')),
  detail          text CHECK (detail IS NULL OR length(detail) <= 4000),
  nominee_enc     text,                                     -- field-encrypted {name, mobile}
  status          text NOT NULL DEFAULT 'OPEN' CHECK (status IN ('OPEN','DONE','REJECTED')),
  due_at          timestamptz NOT NULL,
  outcome         text CHECK (outcome IS NULL OR length(outcome) <= 4000),
  decided_by      uuid,                                     -- DPO user id, or NULL when completed automatically
  decided_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CHECK ((citizen_id IS NULL) <> (receipt_hash IS NULL))
);
CREATE INDEX dsr_open ON consent.dsr_requests (status, due_at);
CREATE INDEX dsr_citizen ON consent.dsr_requests (citizen_id);

CREATE TABLE consent.rate_limits (bucket text PRIMARY KEY, window_start timestamptz NOT NULL, hits integer NOT NULL);

SELECT audit.create_outbox('consent');

GRANT USAGE ON SCHEMA consent TO np_consent_rw;
GRANT SELECT, INSERT ON consent.notices TO np_consent_rw;
GRANT SELECT, INSERT ON consent.records TO np_consent_rw;
GRANT USAGE ON SEQUENCE consent.records_id_seq TO np_consent_rw;
GRANT SELECT, INSERT, UPDATE ON consent.dsr_requests, consent.rate_limits TO np_consent_rw;
GRANT INSERT ON consent.audit_outbox TO np_consent_rw;
GRANT USAGE ON SEQUENCE consent.audit_outbox_id_seq TO np_consent_rw;

-- Access export and erasure reach into the modules that hold the citizen's data.
GRANT USAGE ON SCHEMA citizen TO np_consent_rw;
GRANT SELECT, UPDATE (mobile_hash, mobile_number_enc, display_name, preferred_locale, status) ON citizen.citizens TO np_consent_rw;
GRANT SELECT (id, citizen_id, revoked_at) ON citizen.sessions TO np_consent_rw;
GRANT UPDATE (revoked_at, revoke_reason) ON citizen.sessions TO np_consent_rw;
GRANT USAGE ON SCHEMA intake TO np_consent_rw;
GRANT SELECT (id, reference_code, citizen_id, receipt_hash, node_id, subject, description, summary_scrubbed, status, created_at, updated_at, complainant_type)
  ON intake.grievances TO np_consent_rw;
GRANT UPDATE (description, subject) ON intake.grievances TO np_consent_rw;
GRANT SELECT ON intake.grievance_events TO np_consent_rw;
GRANT USAGE ON SCHEMA media TO np_consent_rw;
GRANT SELECT (id, owner_kind, owner_id, grievance_id, purpose, mime, size, status, created_at) ON media.objects TO np_consent_rw;

-- Citizens see their consent state from the citizen module's session routes.
GRANT USAGE ON SCHEMA consent TO np_citizen_rw;
GRANT SELECT ON consent.notices TO np_citizen_rw;

GRANT USAGE ON SCHEMA consent TO np_audit_relay;
GRANT SELECT, DELETE ON consent.audit_outbox TO np_audit_relay;
