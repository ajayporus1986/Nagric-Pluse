-- 0062 (NP-SEC) Stop keeping house-level coordinates on anonymous reports.
--
-- crime.reports already has two CHECKs that keep a reporter's name, contact and
-- IP off an ANONYMOUS row (0039:61-62). They stop at identifiers, and location
-- is an identifier: a lat/lng pair to six decimal places is a doorstep, and in a
-- village of a few hundred households a doorstep is a person. The same pair also
-- joins cleanly against any other geo dataset, which is what makes a structured
-- coordinate so much more dangerous than the same fact written in prose.
--
-- vault.public_tips has no disclosure mode at all: every tip arrives on a public
-- route with `ip: null` in the audit record and an optional alias, so every tip
-- is structurally anonymous — and it was storing the submitter's device GPS.
--
-- The fix keeps the feature and removes the identification:
--   * coordinates are rounded to 2 decimal places, about 1.1 km, so the cell is
--     the village or the ward rather than the house;
--   * ANONYMOUS crime reports keep pin_code and post_office (a postal area holds
--     thousands of people) but store no free-text address_line.
-- The investigating officer still has the reporter's own narrative in
-- `description`, which is not published and which may name the exact place.
--
-- Honest limitation: `intake/scrub.ts` catches phone, Aadhaar, PAN and e-mail
-- but not addresses, so a reporter who types their street into `description`
-- still stores it. That is a scrubber gap, recorded here, not something a
-- constraint can fix.
--
-- Existing rows are corrected in place rather than deleted: the sample data the
-- owner wants kept stays, with the retention rule applied to it.

-- ---------------------------------------------------------------------------
-- 1. crime.reports — correct the rows that already exist, then constrain.
-- ---------------------------------------------------------------------------
UPDATE crime.reports
   SET location_lat = round(location_lat::numeric, 2)::double precision,
       location_lng = round(location_lng::numeric, 2)::double precision,
       address_line = NULL
 WHERE disclosure_mode = 'ANONYMOUS'
   AND (address_line IS NOT NULL
        OR location_lat <> round(location_lat::numeric, 2)::double precision
        OR location_lng <> round(location_lng::numeric, 2)::double precision);

ALTER TABLE crime.reports
  ADD CONSTRAINT crime_reports_anon_location_coarse CHECK (
    disclosure_mode <> 'ANONYMOUS' OR (
      address_line IS NULL
      AND (location_lat IS NULL OR location_lat = round(location_lat::numeric, 2)::double precision)
      AND (location_lng IS NULL OR location_lng = round(location_lng::numeric, 2)::double precision)
    )
  );

-- ---------------------------------------------------------------------------
-- 2. vault.public_tips — every tip is anonymous, so the rule has no exception.
-- ---------------------------------------------------------------------------
UPDATE vault.public_tips
   SET gps_lat = round(gps_lat::numeric, 2)::double precision,
       gps_lng = round(gps_lng::numeric, 2)::double precision
 WHERE gps_lat <> round(gps_lat::numeric, 2)::double precision
    OR gps_lng <> round(gps_lng::numeric, 2)::double precision;

ALTER TABLE vault.public_tips
  ADD CONSTRAINT vault_public_tips_gps_coarse CHECK (
    (gps_lat IS NULL OR gps_lat = round(gps_lat::numeric, 2)::double precision)
    AND (gps_lng IS NULL OR gps_lng = round(gps_lng::numeric, 2)::double precision)
  );
