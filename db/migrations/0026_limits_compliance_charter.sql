-- 0026 Phase 5:
--   F97  volume limits from policy data, and an accessible proof-of-work for anonymous filing.
--        A person's own complaint is never blocked: over-limit sharing is just not shared,
--        over-limit support waits until tomorrow.
--   F116 intermediary compliance desk: legal orders recorded with citation, deadlines, outcome, counter-notice
--   F117 data trust charter: versioned; changed only by a national quorum change request

-- ---- F97 --------------------------------------------------------------------
CREATE TABLE platform.volume_limits (
  code        text PRIMARY KEY CHECK (code ~ '^[A-Z][A-Z_]{2,40}$'),
  value       integer NOT NULL CHECK (value >= 0),
  unit        text NOT NULL CHECK (unit IN ('PER_PERSON_PER_DAY','BITS')),
  note        text NOT NULL
);
INSERT INTO platform.volume_limits (code, value, unit, note) VALUES
  ('SUPPORT', 50, 'PER_PERSON_PER_DAY', '"Add my voice" per person per day'),
  ('SHARE', 10, 'PER_PERSON_PER_DAY', 'complaints shared with neighbours per person per day (more are filed, just not shared)'),
  ('ANON_POW', 12, 'BITS', 'proof-of-work difficulty for anonymous filing (about 4,000 hashes: under a second on a basic phone)');

CREATE TABLE intake.volume_counters (
  bucket  bytea NOT NULL,          -- HMAC of person and limit code: counts without recording who
  day     date NOT NULL,
  hits    integer NOT NULL,
  PRIMARY KEY (bucket, day)
);
CREATE TABLE intake.pow_used (
  challenge_hash  bytea PRIMARY KEY,
  expires_at      timestamptz NOT NULL
);

-- ---- F116 -------------------------------------------------------------------
CREATE TABLE consent.legal_orders (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind               text NOT NULL CHECK (kind IN ('TAKEDOWN','INFORMATION','BLOCKING','PRESERVATION')),
  issuing_authority  text NOT NULL CHECK (length(issuing_authority) BETWEEN 3 AND 300),
  legal_basis        text NOT NULL CHECK (length(legal_basis) BETWEEN 3 AND 500),  -- statute / rule / section cited in the order
  reference_no       text NOT NULL CHECK (length(reference_no) BETWEEN 1 AND 200),
  target_ref         text NOT NULL CHECK (length(target_ref) BETWEEN 1 AND 500),   -- what the order is about (content id, account, complaint reference)
  received_at        timestamptz NOT NULL,
  due_at             timestamptz NOT NULL,
  gag                boolean NOT NULL DEFAULT false,  -- the order forbids telling the person concerned
  charter_version    integer NOT NULL,                -- data trust charter in force when received
  status             text NOT NULL DEFAULT 'RECEIVED' CHECK (status IN ('RECEIVED','COMPLIED','PARTLY_COMPLIED','CHALLENGED','REJECTED')),
  action_note        text CHECK (action_note IS NULL OR length(action_note) <= 4000),
  counter_notice     text CHECK (counter_notice IS NULL OR length(counter_notice) <= 4000),
  recorded_by        uuid NOT NULL,
  decided_by         uuid,
  decided_at         timestamptz,
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (due_at > received_at)
);
CREATE INDEX legal_orders_open ON consent.legal_orders (status, due_at);

-- ---- F117 -------------------------------------------------------------------
CREATE TABLE platform.charter_versions (
  version            integer PRIMARY KEY CHECK (version >= 1),
  text_en            text NOT NULL CHECK (length(text_en) BETWEEN 100 AND 30000),
  text_hi            text NOT NULL CHECK (length(text_hi) BETWEEN 100 AND 30000),
  change_request_id  uuid,                      -- NULL only for the seeded first version
  published_at       timestamptz NOT NULL DEFAULT now()
);
INSERT INTO platform.charter_versions (version, text_en, text_hi) VALUES (1,
'Nagrik Pulse data trust charter (interim, version 1). 1. Who answers for the data: in an area where government offices are connected, the district pod operator and its Data Protection Officer answer for all personal data; in civic-only areas, the operator does. 2. No sale: personal data is never sold, rented or traded, to anyone. 3. No targeting: no data from this platform may be used to target, profile or contact people for elections or campaigns; party contact happens only with a citizen''s separate consent. 4. Police and other requests: data is disclosed only against a written order citing its legal basis, recorded in the compliance register; the person concerned is told unless the order lawfully forbids it; bulk or speculative requests are refused. 5. Changes: this charter changes only by a national council quorum, and every version stays public.',
'नागरिक पल्स डेटा ट्रस्ट चार्टर (अंतरिम, संस्करण 1)। 1. डेटा का उत्तरदायित्व: जिन क्षेत्रों में सरकारी कार्यालय जुड़े हैं, वहाँ ज़िला पॉड संचालक और उसका डेटा संरक्षण अधिकारी सभी व्यक्तिगत डेटा के लिए उत्तरदायी हैं; केवल नागरिक क्षेत्रों में संचालक उत्तरदायी है। 2. कोई बिक्री नहीं: व्यक्तिगत डेटा किसी को भी कभी बेचा, किराए पर या व्यापार नहीं किया जाता। 3. कोई लक्ष्यीकरण नहीं: इस प्लेटफ़ॉर्म का कोई डेटा चुनाव या अभियान के लिए लोगों को लक्षित करने, उनकी प्रोफ़ाइल बनाने या संपर्क करने में उपयोग नहीं हो सकता; दलों से संपर्क केवल नागरिक की अलग सहमति से। 4. पुलिस और अन्य अनुरोध: डेटा केवल कानूनी आधार बताने वाले लिखित आदेश पर दिया जाता है, जो अनुपालन रजिस्टर में दर्ज होता है; संबंधित व्यक्ति को बताया जाता है जब तक आदेश कानूनन मना न करे; थोक या अनुमान पर आधारित अनुरोध अस्वीकार होते हैं। 5. बदलाव: यह चार्टर केवल राष्ट्रीय परिषद के कोरम से बदलता है, और हर संस्करण सार्वजनिक रहता है।');

ALTER TABLE platform.change_requests DROP CONSTRAINT change_requests_kind_check;
ALTER TABLE platform.change_requests ADD CONSTRAINT change_requests_kind_check CHECK (kind IN (
  'MODULE_SETTING','FEATURE_SETTING','REALM_SETTING','PERMISSION','ROLE_GRANT','ROLE_REVOKE',
  'KILL_SWITCH_RATIFY','QUORUM_CONFIG','USER_ENABLE','USER_RESET_CREDENTIALS','USER_DISABLE','SERVICE_SLA_SET',
  'NODE_CLASSIFICATION_SET','OFFICE_PARTICIPATION_SET','LOCALITY_ADD','SCOPE_NODE_ADD','CHARTER_PUBLISH','VOLUME_LIMIT_SET'));

GRANT SELECT, INSERT, UPDATE ON platform.volume_limits, platform.charter_versions TO np_platform_rw;
GRANT SELECT ON platform.volume_limits, platform.charter_versions TO np_intake_rw, np_consent_rw;
GRANT SELECT, INSERT, UPDATE ON intake.volume_counters, intake.pow_used TO np_intake_rw;
GRANT DELETE ON intake.pow_used TO np_intake_rw;
GRANT SELECT, INSERT, UPDATE ON consent.legal_orders TO np_consent_rw;
GRANT USAGE ON SCHEMA platform TO np_consent_rw;
