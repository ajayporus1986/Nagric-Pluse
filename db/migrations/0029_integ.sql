-- 0029 Integrations (integ): one place where every outside data source is listed, and
-- where connectors that pull from them run.
--
--   * integ.sources: the catalogue of government and public sources the platform needs,
--     with how they can be reached (open download, open API, key, MoU, none) and status.
--   * integ.connector_settings: on/off, interval, base URL and the NAME of the env variable
--     holding a key. Changed only by a national quorum change request (CONNECTOR_SET).
--   * integ.runs: one row per run. integ.raw_records: what each connector fetched, keyed by
--     the source's own id, with a content hash so unchanged records are not rewritten.
--   * Domain modules (works, justice, representatives...) read raw_records and map them
--     into their own tables; connectors never write into another module's schema.

CREATE SCHEMA integ;
REVOKE ALL ON SCHEMA integ FROM PUBLIC;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'np_integ_rw') THEN CREATE ROLE np_integ_rw NOLOGIN; END IF;
END $$;

CREATE TABLE integ.sources (
  code        text PRIMARY KEY CHECK (code ~ '^[a-z][a-z0-9_]{1,60}$'),
  name        text NOT NULL,
  domain      text NOT NULL CHECK (domain IN ('GEOGRAPHY','GOVERNMENT_DIRECTORY','PROCUREMENT','WORKS','SCHEMES','JUDICIARY','POLICE','ANTI_CORRUPTION','REPRESENTATIVES','ELECTIONS','AUDIT','OTHER')),
  owner_org   text NOT NULL,
  url         text NOT NULL CHECK (url ~ '^https?://'),
  access      text NOT NULL CHECK (access IN ('OPEN_DOWNLOAD','OPEN_API','API_KEY','MOU_REQUIRED','PUBLIC_PAGES_ONLY','NO_MACHINE_ACCESS')),
  status      text NOT NULL CHECK (status IN ('LIVE','READY_NEEDS_CREDENTIALS','NEEDS_MOU','PLANNED','LINK_ONLY')),
  connector   text,
  provides    text NOT NULL,
  notes       text
);

CREATE TABLE integ.connector_settings (
  connector          text PRIMARY KEY CHECK (connector ~ '^[a-z][a-z0-9_]{1,60}$'),
  enabled            boolean NOT NULL DEFAULT false,
  interval_minutes   integer NOT NULL DEFAULT 1440 CHECK (interval_minutes BETWEEN 5 AND 525600),
  base_url           text CHECK (base_url IS NULL OR base_url ~ '^https://'),
  auth_env           text CHECK (auth_env IS NULL OR auth_env ~ '^INTEG_KEY_[A-Z0-9_]{1,40}$'),
  change_request_id  uuid,
  updated_at         timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE integ.runs (
  id            bigserial PRIMARY KEY,
  connector     text NOT NULL,
  trigger       text NOT NULL CHECK (trigger IN ('SCHEDULE','MANUAL','IMPORT')),
  started_at    timestamptz NOT NULL DEFAULT now(),
  finished_at   timestamptz,
  status        text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING','OK','PARTIAL','FAILED','SKIPPED')),
  fetched       integer NOT NULL DEFAULT 0,
  inserted      integer NOT NULL DEFAULT 0,
  changed       integer NOT NULL DEFAULT 0,
  error_code    text,
  error_detail  text CHECK (error_detail IS NULL OR length(error_detail) <= 2000),
  cursor_after  text
);
CREATE INDEX runs_connector ON integ.runs (connector, started_at DESC);
CREATE TABLE integ.cursors (connector text PRIMARY KEY, cursor text, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE integ.raw_records (
  connector     text NOT NULL,
  external_id   text NOT NULL CHECK (length(external_id) BETWEEN 1 AND 300),
  content_hash  bytea NOT NULL,
  payload       jsonb NOT NULL,
  first_seen    timestamptz NOT NULL DEFAULT now(),
  last_seen     timestamptz NOT NULL DEFAULT now(),
  changed_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (connector, external_id)
);
CREATE INDEX raw_records_changed ON integ.raw_records (connector, changed_at);
SELECT audit.create_outbox('integ');

GRANT USAGE ON SCHEMA integ TO np_integ_rw;
GRANT SELECT ON integ.sources, integ.connector_settings TO np_integ_rw;
GRANT SELECT, INSERT, UPDATE ON integ.runs, integ.cursors, integ.raw_records TO np_integ_rw;
GRANT USAGE ON SEQUENCE integ.runs_id_seq TO np_integ_rw;
GRANT INSERT ON integ.audit_outbox TO np_integ_rw;
GRANT USAGE ON SEQUENCE integ.audit_outbox_id_seq TO np_integ_rw;
GRANT USAGE ON SCHEMA integ TO np_platform_rw;
GRANT SELECT, INSERT, UPDATE ON integ.connector_settings TO np_platform_rw;
GRANT USAGE ON SCHEMA integ TO np_audit_relay;
GRANT SELECT, DELETE ON integ.audit_outbox TO np_audit_relay;

-- ---- The source catalogue ---------------------------------------------------
-- Status is honest: LIVE only where a connector runs today; READY_NEEDS_CREDENTIALS where the
-- connector is built and waits for a key; NEEDS_MOU where access needs an agreement with the
-- owner; LINK_ONLY where the platform can only link people to the official page (for example
-- a CAPTCHA-protected service, which the platform never bypasses).
INSERT INTO integ.sources (code, name, domain, owner_org, url, access, status, connector, provides, notes) VALUES
-- Geography and the government directory
('lgd', 'Local Government Directory', 'GEOGRAPHY', 'Ministry of Panchayati Raj / NIC', 'https://lgdirectory.gov.in', 'OPEN_DOWNLOAD', 'PLANNED', 'lgd', 'States, districts, sub-districts, blocks, villages, panchayats, urban bodies, wards, constituencies, ministries, departments and their units, with LGD codes', 'Authoritative source; daily reports downloadable.'),
('lgd_mirror', 'LGD daily mirror (ramSeraph/opendata)', 'GEOGRAPHY', 'Community mirror of LGD', 'https://ramseraph.github.io/opendata/lgd', 'OPEN_DOWNLOAD', 'PLANNED', 'lgd_mirror', 'The same LGD reports as Parquet with checksums', 'Used where lgdirectory.gov.in cannot be reached; verify against LGD before go-live.'),
('data_gov_in', 'Open Government Data Platform', 'OTHER', 'MeitY / NIC', 'https://data.gov.in', 'API_KEY', 'PLANNED', NULL, 'Thousands of government datasets by API (free key)', NULL),
('india_post_pincode', 'All India Pincode Directory', 'GEOGRAPHY', 'Department of Posts', 'https://data.gov.in/resource/all-india-pincode-directory', 'API_KEY', 'PLANNED', NULL, 'Pincode to post office and district', 'Via data.gov.in.'),
-- Procurement and contracts
('cppp', 'Central Public Procurement Portal', 'PROCUREMENT', 'Department of Expenditure / NIC', 'https://eprocure.gov.in/cppp', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Tenders and awards of central ministries, CPSEs and many states', 'No open API for awarded contracts; search uses a CAPTCHA. Bulk access needs an agreement with NIC.'),
('gem', 'Government e-Marketplace', 'PROCUREMENT', 'Ministry of Commerce', 'https://gem.gov.in', 'MOU_REQUIRED', 'NEEDS_MOU', 'gem', 'Orders and contracts placed on GeM, seller details', 'Some aggregate data on data.gov.in; order-level data needs GeM API access.'),
('state_eproc_gepnic', 'State e-procurement portals (NIC GePNIC)', 'PROCUREMENT', 'State governments / NIC', 'https://etenders.gov.in', 'PUBLIC_PAGES_ONLY', 'NEEDS_MOU', 'gepnic', 'State tenders, bid results and award of contract (AOC) notices', 'About 30 state portals on the same software; AOC data needs an NIC data-sharing agreement per state.'),
('ocds_india', 'Open Contracting (OCDS) publications for India', 'PROCUREMENT', 'CivicDataLab and state partners', 'https://data.open-contracting.org/en/search/?q=india', 'OPEN_DOWNLOAD', 'PLANNED', 'ocds', 'Contracting process data in the open standard (e.g. Assam, Himachal Pradesh)', 'Coverage limited to publishing states.'),
('ireps', 'Indian Railways E-Procurement System', 'PROCUREMENT', 'Ministry of Railways', 'https://www.ireps.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Railway tenders and contracts', NULL),
('defproc', 'Defence e-Procurement', 'PROCUREMENT', 'Ministry of Defence', 'https://defproc.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Defence tenders', 'Many records are sensitive; only public notices.'),
-- Works and schemes
('pmgsy_omms', 'PMGSY road works (OMMAS)', 'WORKS', 'Ministry of Rural Development / NRIDA', 'https://omms.nic.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'pmgsy', 'Sanctioned roads, contractor, cost, progress, quality inspections', 'Public MIS reports; machine access via NRIDA.'),
('nrega', 'MGNREGA (NREGASoft)', 'WORKS', 'Ministry of Rural Development', 'https://nrega.nic.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'nrega', 'Works by gram panchayat, expenditure, muster rolls, social audit findings', 'Public reports; also data.gov.in.'),
('egramswaraj', 'eGramSwaraj', 'WORKS', 'Ministry of Panchayati Raj', 'https://egramswaraj.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'egramswaraj', 'Gram panchayat development plans, approved works, payments, office bearers', NULL),
('pmay_g', 'PMAY-G (AwaasSoft)', 'SCHEMES', 'Ministry of Rural Development', 'https://pmayg.nic.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'House sanctions and completion by village', NULL),
('jjm', 'Jal Jeevan Mission (IMIS)', 'SCHEMES', 'Ministry of Jal Shakti', 'https://ejalshakti.gov.in/jjmreport', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'Tap connections and water schemes by village', NULL),
('mplads', 'MPLADS (eSAKSHI)', 'WORKS', 'Ministry of Statistics and PI', 'https://mplads.mospi.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'mplads', 'Works recommended by each MP, sanctioned and completed, with cost', 'Directly links MPs to works.'),
('pm_gatishakti', 'PM Gati Shakti National Master Plan', 'WORKS', 'DPIIT', 'https://pmgatishakti.gov.in', 'MOU_REQUIRED', 'NEEDS_MOU', NULL, 'Infrastructure project layers', 'Restricted to government users.'),
('pfms', 'Public Financial Management System', 'SCHEMES', 'Controller General of Accounts', 'https://pfms.nic.in', 'MOU_REQUIRED', 'NEEDS_MOU', NULL, 'Scheme releases and payments to agencies', NULL),
('cag', 'CAG audit reports', 'AUDIT', 'Comptroller and Auditor General', 'https://cag.gov.in/en/audit-report', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'cag', 'Audit reports by state and sector, findings on works and schemes', NULL),
-- Judiciary
('ecourts_services', 'eCourts services (district and taluka courts)', 'JUDICIARY', 'eCommittee, Supreme Court / NIC', 'https://services.ecourts.gov.in', 'MOU_REQUIRED', 'READY_NEEDS_CREDENTIALS', 'ecourts', 'Case status, orders and cause lists by CNR number', 'Public site uses a CAPTCHA, which the platform never bypasses. Machine access through eCourts/API Setu agreements.'),
('hc_services', 'High Court services (25 High Courts)', 'JUDICIARY', 'eCommittee / High Courts', 'https://hcservices.ecourts.gov.in', 'MOU_REQUIRED', 'READY_NEEDS_CREDENTIALS', 'ecourts', 'High Court case status and orders', 'Same as eCourts.'),
('sci', 'Supreme Court of India', 'JUDICIARY', 'Supreme Court of India', 'https://www.sci.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Case status, judgments, cause lists', 'CAPTCHA-protected; link only until an agreement exists.'),
('njdg', 'National Judicial Data Grid', 'JUDICIARY', 'eCommittee / NIC', 'https://njdg.ecourts.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'njdg', 'Pendency and disposal statistics by court, district and case type', 'Aggregate only.'),
('rera', 'State RERA authorities', 'JUDICIARY', 'State real estate regulators', 'https://rera.mohua.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'rera', 'Registered projects, promoters, complaints and orders', 'Each state runs its own portal; formats differ.'),
('tribunals', 'Tribunals (NCLT, NCLAT, NGT, CAT, DRT, ITAT)', 'JUDICIARY', 'Respective tribunals', 'https://efiling.nclt.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Case status and orders', 'Separate portals; no common API.'),
('consumer_commissions', 'Consumer Commissions (e-Daakhil / CONFONET)', 'JUDICIARY', 'Department of Consumer Affairs', 'https://edaakhil.nic.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Consumer complaints and case status', NULL),
('nalsa', 'National Legal Services Authority', 'JUDICIARY', 'NALSA', 'https://nalsa.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Free legal aid, Lok Adalat schedules', NULL),
('india_code', 'India Code', 'JUDICIARY', 'Legislative Department', 'https://www.indiacode.nic.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'Central and state acts and rules', 'Used to cite the law behind service rules and appeals.'),
-- Police and anti-corruption
('ncrb_cii', 'NCRB Crime in India statistics', 'POLICE', 'National Crime Records Bureau', 'https://www.ncrb.gov.in', 'OPEN_DOWNLOAD', 'PLANNED', 'ncrb', 'Annual crime statistics by state, district and city', 'Also on data.gov.in.'),
('cctns', 'CCTNS (Crime and Criminal Tracking Network and Systems)', 'POLICE', 'NCRB / state police', 'https://ncrb.gov.in/cctns', 'MOU_REQUIRED', 'NEEDS_MOU', 'cctns', 'FIR registration and status', 'Closed police network. Access only through an MoU with NCRB or a state police; FIR details are restricted by law.'),
('digital_police', 'Digital Police Portal', 'POLICE', 'NCRB', 'https://digitalpolice.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Citizen services: FIR search, missing persons, verifications', 'Needs citizen login; link only.'),
('cybercrime', 'National Cyber Crime Reporting Portal', 'POLICE', 'Ministry of Home Affairs (I4C)', 'https://cybercrime.gov.in', 'NO_MACHINE_ACCESS', 'LINK_ONLY', NULL, 'Reporting of cyber crime', 'Referral link; helpline 1930.'),
('erss_112', 'Emergency Response Support System (112)', 'POLICE', 'Ministry of Home Affairs / states', 'https://112.gov.in', 'MOU_REQUIRED', 'NEEDS_MOU', NULL, 'Emergency dispatch', 'SOS hands over to 112; integration needs the state ERSS.'),
('cvc', 'Central Vigilance Commission', 'ANTI_CORRUPTION', 'CVC', 'https://portal.cvc.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Corruption complaints against central officials', NULL),
('lokpal', 'Lokpal of India', 'ANTI_CORRUPTION', 'Lokpal', 'https://lokpal.gov.in', 'PUBLIC_PAGES_ONLY', 'LINK_ONLY', NULL, 'Complaints against public servants', NULL),
('cpgrams', 'CPGRAMS', 'OTHER', 'DARPG', 'https://pgportal.gov.in', 'MOU_REQUIRED', 'NEEDS_MOU', NULL, 'Central grievance redress', 'Citizen-carried bridge already built; system link needs DARPG.'),
-- Representatives and elections
('lok_sabha', 'Lok Sabha members', 'REPRESENTATIVES', 'Lok Sabha Secretariat', 'https://sansad.in/ls/members', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'sansad', 'Sitting MPs, constituency, party, attendance, questions, debates', NULL),
('rajya_sabha', 'Rajya Sabha members', 'REPRESENTATIVES', 'Rajya Sabha Secretariat', 'https://sansad.in/rs/members', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'sansad', 'Sitting members, state, party, term', NULL),
('state_assemblies', 'State legislative assemblies', 'REPRESENTATIVES', 'State legislature secretariats', 'https://www.india.gov.in/my-government/indian-parliament/state-legislatures', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'MLAs, constituency, party', 'Each state publishes its own list; formats differ.'),
('eci_affidavits', 'ECI candidate affidavits', 'ELECTIONS', 'Election Commission of India', 'https://affidavit.eci.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'eci', 'Candidate declarations: assets, liabilities, education, pending cases', 'Self-declared by candidates; shown as declared.'),
('eci_results', 'ECI election results', 'ELECTIONS', 'Election Commission of India', 'https://results.eci.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', 'eci', 'Winners and vote shares by constituency', NULL),
('state_election_commissions', 'State Election Commissions', 'ELECTIONS', 'State Election Commissions', 'https://eci.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'Panchayat and municipal election results: sarpanch, ward members, mayors, councillors', 'One per state; formats differ.'),
('prs', 'PRS Legislative Research', 'REPRESENTATIVES', 'PRS Legislative Research (non-profit)', 'https://prsindia.org', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'MP and MLA attendance, questions, bills', 'Third-party; check reuse terms before import.'),
('urban_bodies', 'Municipal corporations and councils', 'REPRESENTATIVES', 'Urban local bodies', 'https://mohua.gov.in', 'PUBLIC_PAGES_ONLY', 'PLANNED', NULL, 'Mayors, chairpersons, councillors, municipal commissioners', 'Each body publishes its own list.');
