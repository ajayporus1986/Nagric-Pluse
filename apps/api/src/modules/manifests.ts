/**
 * Manifests of the modules built into Phase 0.
 *
 * Governance itself (platform registry, staff identity, audit) is marked
 * invariant: no setting, realm switch or kill switch can take it away, so the
 * platform can never lock its own administrators out. Authorization still
 * applies to every action.
 *
 * Later modules add their own manifest file and register it in ALL_MANIFESTS.
 */
import { validateManifestSet, type ModuleManifest } from '@np/shared';

/** Roles that can see the jurisdiction tree (every staff role). */
const ALL_STAFF_VIEW = Object.fromEntries(
  [
    'ASSISTED_AGENT', 'OFFICER', 'OFFICE_HEAD', 'DEPARTMENT_HEAD', 'DISTRICT_MAGISTRATE', 'AUTHORITY_CEO', 'STATE_LEADERSHIP',
    'NATIONAL_LEADERSHIP', 'EMERGENCY_OPERATOR', 'CONTRACTOR', 'PARTY_WORKER', 'PARTY_UNIT_ADMIN', 'ELECTION_OFFICER',
    'ELECTION_APPROVER', 'INTEGRITY_REVIEWER', 'POLL_REVIEWER', 'WHISTLE_REVIEWER', 'REALM_GOVERNOR', 'DATA_PROTECTION_OFFICER',
    'OBSERVER', 'PLATFORM_OPERATOR'
  ].map((r) => [r, ['view']])
);

/** Roles that administer the registry at their own level (office heads and up). */
const REGISTRY_ADMIN = {
  OFFICE_HEAD: ['view', 'create', 'update'],
  DEPARTMENT_HEAD: ['view', 'create', 'update', 'delete'],
  DISTRICT_MAGISTRATE: ['view', 'create', 'update', 'delete'],
  AUTHORITY_CEO: ['view', 'create', 'update', 'delete'],
  REALM_GOVERNOR: ['view'],
  OBSERVER: ['view'],
  DATA_PROTECTION_OFFICER: ['view']
};

/** Raw manifest definitions (validated below). */
const RAW: unknown[] = [
  {
    id: 'platform',
    version: '0.1.0',
    name: { en: 'Platform registry', hi: 'प्लेटफ़ॉर्म रजिस्ट्री' },
    realm: 'GOVERNANCE',
    invariant: true,
    features: [
      {
        code: 'platform.scope',
        name: { en: 'Jurisdiction tree', hi: 'क्षेत्राधिकार वृक्ष' },
        actions: ['view'],
        invariant: true,
        defaultGrants: ALL_STAFF_VIEW
      },
      {
        code: 'platform.modules',
        name: { en: 'Modules and settings', hi: 'मॉड्यूल और सेटिंग्स' },
        actions: ['view'],
        invariant: true,
        defaultGrants: {
          REALM_GOVERNOR: ['view'],
          PLATFORM_OPERATOR: ['view'],
          OBSERVER: ['view'],
          DATA_PROTECTION_OFFICER: ['view'],
          DISTRICT_MAGISTRATE: ['view']
        }
      },
      {
        code: 'platform.change_requests',
        name: { en: 'Change requests', hi: 'परिवर्तन अनुरोध' },
        actions: ['view', 'create', 'approve'],
        invariant: true,
        auditedActions: ['create', 'approve'],
        defaultGrants: {
          REALM_GOVERNOR: ['view', 'create', 'approve'],
          OBSERVER: ['view'],
          DATA_PROTECTION_OFFICER: ['view']
        }
      },
      {
        code: 'platform.kill_switch',
        name: { en: 'Emergency stop', hi: 'आपात रोक' },
        actions: ['view', 'special'],
        invariant: true,
        auditedActions: ['special'],
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'special'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'iam',
    version: '0.1.0',
    name: { en: 'Staff identity', hi: 'कर्मचारी पहचान' },
    realm: 'GOVERNANCE',
    invariant: true,
    requires: ['platform'],
    features: [
      {
        code: 'iam.users',
        name: { en: 'Staff accounts', hi: 'कर्मचारी खाते' },
        actions: ['view', 'create', 'update'],
        invariant: true,
        auditedActions: ['create', 'update'],
        defaultGrants: {
          REALM_GOVERNOR: ['view', 'create', 'update'],
          PLATFORM_OPERATOR: ['view'],
          DATA_PROTECTION_OFFICER: ['view'],
          OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'audit',
    version: '0.1.0',
    name: { en: 'Audit ledger', hi: 'ऑडिट बही' },
    realm: 'GOVERNANCE',
    invariant: true,
    features: [
      {
        code: 'audit.ledger',
        name: { en: 'Audit log', hi: 'ऑडिट लॉग' },
        actions: ['view', 'special'],
        invariant: true,
        auditedActions: ['view', 'special'],
        defaultGrants: {
          OBSERVER: ['view', 'special'],
          DATA_PROTECTION_OFFICER: ['view', 'special'],
          REALM_GOVERNOR: ['view', 'special'],
          PLATFORM_OPERATOR: ['view', 'special']
        }
      }
    ]
  },
  {
    id: 'registry',
    version: '0.1.0',
    name: { en: 'Office & service registry', hi: 'कार्यालय एवं सेवा रजिस्ट्री' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam'],
    features: [
      {
        code: 'registry.offices',
        name: { en: 'Offices', hi: 'कार्यालय' },
        actions: ['view', 'create', 'update', 'delete'],
        auditedActions: ['create', 'update', 'delete'],
        defaultGrants: { ...ALL_STAFF_VIEW, ...REGISTRY_ADMIN }
      },
      {
        code: 'registry.posts',
        name: { en: 'Posts & post holders', hi: 'पद एवं पदधारी' },
        actions: ['view', 'create', 'update', 'delete'],
        auditedActions: ['create', 'update', 'delete'],
        defaultGrants: { ...ALL_STAFF_VIEW, ...REGISTRY_ADMIN }
      },
      {
        code: 'registry.services',
        name: { en: 'Notified services & timelines', hi: 'सूचित सेवाएँ एवं समय-सीमा' },
        // Everything except the SLA itself is a direct, audited edit; the SLA
        // changes only through a change request (platform.change_requests),
        // so 'update' here never touches sla_days — see registry routes.
        actions: ['view', 'create', 'update', 'delete'],
        auditedActions: ['create', 'update', 'delete'],
        defaultGrants: { ...ALL_STAFF_VIEW, ...REGISTRY_ADMIN }
      }
    ]
  },
  {
    id: 'org',
    version: '0.1.0',
    name: { en: 'Organization directory', hi: 'संगठन निर्देशिका' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam'],
    features: [
      {
        code: 'org.directory',
        name: { en: 'Departments, authorities & service providers', hi: 'विभाग, प्राधिकरण एवं सेवा प्रदाता' },
        actions: ['view', 'create', 'update', 'delete'],
        auditedActions: ['create', 'update', 'delete'],
        defaultGrants: { ...ALL_STAFF_VIEW, ...REGISTRY_ADMIN }
      }
    ]
  },
  {
    id: 'citizen',
    version: '0.1.0',
    name: { en: 'Citizen identity', hi: 'नागरिक पहचान' },
    realm: 'GOVERNMENT',
    // Switchable (not invariant): a district can enable citizen self-service
    // only once it is ready, and can disable it anywhere in its subtree with
    // the ordinary Lego module toggle (see platform.module_settings).
    requires: ['platform'],
    features: [
      {
        code: 'citizen.identity',
        name: { en: 'Mobile OTP sign-in', hi: 'मोबाइल ओटीपी साइन-इन' },
        // Citizens hold no role in the Lego model, so no defaultGrants apply
        // to them; the citizen routes check availability directly via
        // PolicyService.featureAvailable, not through a staff decision.
        // 'view' is kept only so staff-facing module/feature lists (e.g. a
        // future "what's switched on here" screen) can show this feature.
        actions: ['view'],
        defaultGrants: ALL_STAFF_VIEW
      }
    ]
  },
  {
    id: 'intake',
    version: '0.1.0',
    name: { en: 'Grievance intake', hi: 'शिकायत दर्ज' },
    realm: 'GOVERNMENT',
    // Switchable: a district enables citizen-facing intake only once its
    // registry/org data is ready, same pattern as the citizen module.
    requires: ['platform', 'iam', 'registry', 'org', 'citizen'],
    features: [
      {
        code: 'intake.grievances',
        name: { en: 'Grievances', hi: 'शिकायतें' },
        // Citizen filing is public (checked via PolicyService.featureAvailable,
        // same as citizen.identity) and carries no staff role, so only the
        // staff-facing view/update (status-triage) actions appear here.
        // 'update' here means moving a grievance through its status machine
        // (see intake/routes.ts TRANSITIONS), not editing its content.
        actions: ['view', 'update'],
        auditedActions: ['update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ASSISTED_AGENT: ['view', 'update'],
          OFFICER: ['view', 'update'],
          OFFICE_HEAD: ['view', 'update'],
          DEPARTMENT_HEAD: ['view', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'update'],
          AUTHORITY_CEO: ['view', 'update']
        }
      }
    ]
  },
  {
    id: 'case',
    version: '0.1.0',
    name: { en: 'Case engine', hi: 'मामला प्रणाली' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam', 'intake'],
    features: [
      {
        code: 'case.assignments',
        name: { en: 'Assign cases to staff', hi: 'मामले कर्मचारियों को सौंपें' },
        actions: ['view', 'update'],
        auditedActions: ['update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ASSISTED_AGENT: ['view', 'update'],
          OFFICER: ['view', 'update'],
          OFFICE_HEAD: ['view', 'update'],
          DEPARTMENT_HEAD: ['view', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'update'],
          AUTHORITY_CEO: ['view', 'update']
        }
      },
      {
        // The officer's own work queue: cases assigned to them, plus
        // unassigned cases in their office. Any role that can be assigned a
        // case needs to see this; view-only roles (department head and up)
        // see it too, for the same oversight reason they see the grievance list.
        code: 'case.inbox',
        name: { en: 'Responder inbox', hi: 'उत्तरदायी इनबॉक्स' },
        actions: ['view'],
        auditedActions: [],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ASSISTED_AGENT: ['view'],
          OFFICER: ['view'],
          OFFICE_HEAD: ['view'],
          DEPARTMENT_HEAD: ['view'],
          DISTRICT_MAGISTRATE: ['view'],
          AUTHORITY_CEO: ['view']
        }
      },
      {
        // F33: which role (or post) each escalation level reaches in an area,
        // from the state's rules. Set by the district; seniors see their queue.
        code: 'case.escalation_ladder',
        name: { en: 'Escalation ladder', hi: 'वृद्धि सीढ़ी' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: { ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], STATE_LEADERSHIP: ['view', 'create'] }
      }
    ]
  },
  {
    id: 'accountability',
    version: '0.1.0',
    name: { en: 'Official accountability & leadership reporting', hi: 'अधिकारी जवाबदेही एवं नेतृत्व रिपोर्टिंग' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam', 'org', 'registry', 'intake', 'case'],
    features: [
      {
        // Office/process-level KPIs -- always computed, never gated (see
        // migration header). Broadly viewable, same as the grievance list
        // and responder inbox it is derived from.
        code: 'accountability.dashboard',
        name: { en: 'Leadership dashboard', hi: 'नेतृत्व डैशबोर्ड' },
        actions: ['view'],
        defaultGrants: ALL_STAFF_VIEW
      },
      {
        // Person-level (officer) metrics -- evidence-gated at the data
        // layer (accountability.person_metrics.evidence_met), and kept to a
        // narrower audience than the office-level dashboard: oversight and
        // leadership roles, not an officer's own peers.
        code: 'accountability.officers',
        name: { en: 'Officer-level metrics', hi: 'अधिकारी-स्तरीय मेट्रिक्स' },
        actions: ['view'],
        auditedActions: ['view'],
        defaultGrants: {
          DEPARTMENT_HEAD: ['view'], DISTRICT_MAGISTRATE: ['view'], AUTHORITY_CEO: ['view'],
          STATE_LEADERSHIP: ['view'], NATIONAL_LEADERSHIP: ['view'], INTEGRITY_REVIEWER: ['view'],
          REALM_GOVERNOR: ['view'], OBSERVER: ['view'], DATA_PROTECTION_OFFICER: ['view'], PLATFORM_OPERATOR: ['view']
        }
      },
      {
        // Due process: notice -> officer's own reply -> independent review
        // (Integrity Reviewer) -> appeal. 'create' issues a notice,
        // 'update' covers the named officer's own reply/appeal (checked in
        // the route, not by role alone), 'approve' is the reviewer's sign-off.
        code: 'accountability.notices',
        name: { en: 'Due-process notices', hi: 'नियत-प्रक्रिया नोटिस' },
        actions: ['view', 'create', 'update', 'approve'],
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ASSISTED_AGENT: ['view', 'update'],
          OFFICER: ['view', 'update'],
          OFFICE_HEAD: ['view', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          AUTHORITY_CEO: ['view', 'create', 'update'],
          INTEGRITY_REVIEWER: ['view', 'create', 'approve']
        }
      },
      {
        // On-demand leadership pull: a logged, reason-coded request,
        // restricted to the existing state/national leadership roles per
        // the confirmed decision -- Lego's own node-hierarchy check means a
        // role assigned at a STATE node already covers every district below
        // it, so no extra authorization code is needed here.
        code: 'accountability.pulls',
        name: { en: 'Leadership data pulls', hi: 'नेतृत्व डेटा पुल' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          STATE_LEADERSHIP: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'],
          DISTRICT_MAGISTRATE: ['view'],
          REALM_GOVERNOR: ['view'],
          OBSERVER: ['view'],
          DATA_PROTECTION_OFFICER: ['view'],
          PLATFORM_OPERATOR: ['view']
        }
      }
    ]
  },
  {
    id: 'media',
    version: '0.1.0',
    name: { en: 'Evidence and media', hi: 'साक्ष्य और मीडिया' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'intake'],
    features: [
      {
        // Citizen uploads are public routes (like filing); staff see a
        // complaint's files through intake.grievances view, and attach
        // closure proof through intake.grievances update.
        code: 'media.evidence',
        name: { en: 'Photos and documents', hi: 'फ़ोटो और दस्तावेज़' },
        actions: ['view'],
        defaultGrants: ALL_STAFF_VIEW
      }
    ]
  },
  {
    id: 'notify',
    version: '0.1.0',
    name: { en: 'Notifications', hi: 'सूचनाएँ' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'intake'],
    features: [
      {
        // Delivery log and failures, for the operator console. Message
        // content to citizens is template-only (no free text).
        code: 'notify.deliveries',
        name: { en: 'Message deliveries', hi: 'संदेश वितरण' },
        actions: ['view'],
        defaultGrants: { PLATFORM_OPERATOR: ['view'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'], DATA_PROTECTION_OFFICER: ['view'], DISTRICT_MAGISTRATE: ['view'] }
      }
    ]
  },
  {
    id: 'consent',
    version: '0.1.0',
    name: { en: 'Consent and data rights', hi: 'सहमति और डेटा अधिकार' },
    realm: 'GOVERNANCE',
    // Statutory (DPDP Act, 2023): no setting can switch a citizen's rights off.
    invariant: true,
    // Invariant modules may depend only on invariant ones; it reads citizen data through its own grants.
    requires: ['platform'],
    features: [
      {
        code: 'consent.notices',
        name: { en: 'Privacy notices', hi: 'गोपनीयता सूचनाएँ' },
        actions: ['view', 'create'],
        invariant: true,
        auditedActions: ['create'],
        defaultGrants: { DATA_PROTECTION_OFFICER: ['view', 'create'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'] }
      },
      {
        code: 'consent.requests',
        name: { en: 'Data rights requests', hi: 'डेटा अधिकार अनुरोध' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['view', 'update'],
        defaultGrants: { DATA_PROTECTION_OFFICER: ['view', 'update'], OBSERVER: ['view'] }
      },
      {
        // F18: complaints about the platform itself; never routed to an office.
        code: 'consent.platform_complaints',
        name: { en: 'Complaints about the platform', hi: 'प्लेटफ़ॉर्म के बारे में शिकायतें' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['update'],
        defaultGrants: { DATA_PROTECTION_OFFICER: ['view', 'update'], PLATFORM_OPERATOR: ['view', 'update'], OBSERVER: ['view'] }
      },
      {
        // F116: the intermediary grievance / compliance desk: legal orders with citation and deadline.
        code: 'consent.compliance',
        name: { en: 'Legal orders and compliance', hi: 'कानूनी आदेश और अनुपालन' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['view', 'update'],
        defaultGrants: { DATA_PROTECTION_OFFICER: ['view', 'update'], PLATFORM_OPERATOR: ['view'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'appeal',
    version: '0.1.0',
    name: { en: 'Statutory appeals', hi: 'वैधानिक अपील' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'registry', 'intake'],
    features: [
      {
        // Deciding appeals: the appellate officer queue and orders. Orders
        // are append-only; amounts are entered exactly as ordered.
        code: 'appeal.appeals',
        name: { en: 'Appeals and orders', hi: 'अपील और आदेश' },
        actions: ['view', 'update'],
        auditedActions: ['update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICE_HEAD: ['view', 'update'],
          DEPARTMENT_HEAD: ['view', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'update'],
          AUTHORITY_CEO: ['view', 'update']
        }
      },
      {
        // Appeal windows and deadlines per notified service, from the state's
        // service guarantee Act and its rules. Never computed by the platform.
        code: 'appeal.rules',
        name: { en: 'Appeal rules', hi: 'अपील नियम' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: { ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], DEPARTMENT_HEAD: ['view', 'create'] }
      }
    ]
  },
  {
    // AI gateway: a language model (LLM) or small model (SLM) chosen per AI
    // feature and per area by quorum change requests. Not invariant: it can be
    // switched off per area, or stopped everywhere with a kill switch.
    id: 'ai',
    version: '0.1.0',
    name: { en: 'AI assistance', hi: 'एआई सहायता' },
    realm: 'GOVERNANCE',
    requires: ['platform'],
    features: [
      {
        // Calling an AI feature (summaries, translation, category hints, dashboard narration, voice transcription).
        code: 'ai.use',
        name: { en: 'Use AI assistance', hi: 'एआई सहायता का उपयोग' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ASSISTED_AGENT: ['view', 'create'], OFFICER: ['view', 'create'], OFFICE_HEAD: ['view', 'create'], DEPARTMENT_HEAD: ['view', 'create'],
          DISTRICT_MAGISTRATE: ['view', 'create'], AUTHORITY_CEO: ['view', 'create'], STATE_LEADERSHIP: ['view', 'create'], NATIONAL_LEADERSHIP: ['view', 'create']
        }
      },
      {
        // Seeing which model serves which feature where, and usage counts (no content is ever logged).
        code: 'ai.admin',
        name: { en: 'AI models and bindings', hi: 'एआई मॉडल और बाइंडिंग' },
        actions: ['view'],
        defaultGrants: { REALM_GOVERNOR: ['view'], DATA_PROTECTION_OFFICER: ['view'], PLATFORM_OPERATOR: ['view'], OBSERVER: ['view'], DISTRICT_MAGISTRATE: ['view'], STATE_LEADERSHIP: ['view'], NATIONAL_LEADERSHIP: ['view'] }
      }
    ]
  },
  {
    // Integrations: the catalogue of outside sources and the connectors that pull from them.
    id: 'integ',
    version: '0.1.0',
    name: { en: 'Data sources', hi: 'डेटा स्रोत' },
    realm: 'GOVERNANCE',
    requires: ['platform'],
    features: [
      {
        code: 'integ.view',
        name: { en: 'See connectors and runs', hi: 'कनेक्टर और रन देखें' },
        actions: ['view'],
        defaultGrants: { REALM_GOVERNOR: ['view'], PLATFORM_OPERATOR: ['view'], OBSERVER: ['view'], DATA_PROTECTION_OFFICER: ['view'], DISTRICT_MAGISTRATE: ['view'], STATE_LEADERSHIP: ['view'], NATIONAL_LEADERSHIP: ['view'] }
      },
      {
        code: 'integ.operate',
        name: { en: 'Run a connector now', hi: 'कनेक्टर अभी चलाएँ' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'create'] }
      }
    ]
  }
];

/**
 * All manifests, validated and in dependency order. Validation runs at import
 * time so a bad manifest stops the process before it serves traffic.
 */
export const ALL_MANIFESTS: ModuleManifest[] = validateManifestSet(RAW);
