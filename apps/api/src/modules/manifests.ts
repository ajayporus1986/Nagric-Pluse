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
    'ASSISTED_AGENT', 'NAGRIK_MITRA', 'OFFICER', 'OFFICE_HEAD', 'ELECTED_REPRESENTATIVE', 'PANCHAYAT_SECRETARY', 'ULB_COMMISSIONER', 'DEPARTMENT_HEAD', 'DISTRICT_MAGISTRATE', 'AUTHORITY_CEO', 'STATE_DEPARTMENT_HEAD', 'STATE_GRIEVANCE_CELL', 'STATE_LEADERSHIP',
    'MINISTRY_NODAL_OFFICER', 'NATIONAL_LEADERSHIP', 'EMERGENCY_OPERATOR', 'CONTRACTOR', 'PARTY_WORKER', 'PARTY_UNIT_ADMIN', 'ELECTION_OFFICER',
    'ELECTION_APPROVER', 'INTEGRITY_REVIEWER', 'MODERATOR', 'POLL_REVIEWER', 'WHISTLE_REVIEWER', 'REALM_GOVERNOR', 'COUNCIL_MEMBER', 'DATA_PROTECTION_OFFICER',
    'OBSERVER', 'CAG_AUDITOR', 'LOKAYUKTA_OFFICER', 'PLATFORM_OPERATOR', 'SUPER_ADMIN'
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
        actions: ['view', 'create', 'update', 'delete'],
        invariant: true,
        auditedActions: ['create', 'update', 'delete'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update'],
          PLATFORM_OPERATOR: ['view', 'create', 'update', 'delete'],
          REALM_GOVERNOR: ['view', 'create', 'update', 'delete']
        }
      },
      {
        code: 'platform.modules',
        name: { en: 'Modules and settings', hi: 'मॉड्यूल और सेटिंग्स' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['update'],
        defaultGrants: {
          REALM_GOVERNOR: ['view'],
          PLATFORM_OPERATOR: ['view'],
          OBSERVER: ['view'],
          DATA_PROTECTION_OFFICER: ['view'],
          DISTRICT_MAGISTRATE: ['view'],
          STATE_LEADERSHIP: ['view'],
          NATIONAL_LEADERSHIP: ['view'],
          SUPER_ADMIN: ['view', 'update']
        }
      },
      {
        code: 'platform.mdm',
        name: { en: 'Master data management', hi: 'मास्टर डेटा प्रबंधन' },
        actions: ['view', 'create', 'update', 'approve'],
        invariant: true,
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          PLATFORM_OPERATOR: ['view', 'create', 'update', 'approve'],
          REALM_GOVERNOR: ['view', 'create', 'update', 'approve'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update']
        }
      },
      {
        code: 'platform.workflows',
        name: { en: 'Central workflow engine', hi: 'केंद्रीय वर्कफ़्लो इंजन' },
        actions: ['view', 'create', 'update', 'approve'],
        invariant: true,
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          PLATFORM_OPERATOR: ['view', 'create', 'update'],
          REALM_GOVERNOR: ['view', 'create', 'update', 'approve'],
          DISTRICT_MAGISTRATE: ['view', 'create']
        }
      },
      {
        code: 'platform.forms',
        name: { en: 'Configurable form builder', hi: 'कॉन्फ़िगर करने योग्य फ़ॉर्म बिल्डर' },
        actions: ['view', 'create', 'update', 'approve'],
        invariant: true,
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          PLATFORM_OPERATOR: ['view', 'create', 'update', 'approve'],
          REALM_GOVERNOR: ['view', 'create', 'update', 'approve'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update']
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
      },
      {
        code: 'iam.jit',
        name: { en: 'JIT emergency access & approval register', hi: 'तत्काल आपातकालीन पहुँच एवं स्वीकृति पंजिका' },
        actions: ['view', 'create', 'approve', 'update'],
        invariant: true,
        auditedActions: ['create', 'approve', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICER: ['view', 'create'],
          OFFICE_HEAD: ['view', 'create'],
          DEPARTMENT_HEAD: ['view', 'create'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'approve'],
          REALM_GOVERNOR: ['view', 'create', 'approve', 'update'],
          DATA_PROTECTION_OFFICER: ['view', 'approve'],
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
      },
      {
        code: 'registry.vacancies',
        name: { en: 'Sanctioned strength & vacancy announcements', hi: 'स्वीकृत पद एवं रिक्ति अधिसूचना' },
        actions: ['view', 'create', 'update', 'delete', 'approve', 'export'],
        auditedActions: ['create', 'update', 'delete', 'approve', 'export'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ...REGISTRY_ADMIN,
          STATE_LEADERSHIP: ['view', 'create', 'update', 'approve', 'export'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update', 'approve', 'export'],
          PLATFORM_OPERATOR: ['view', 'create', 'update']
        }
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
      },
      {
        code: 'citizen.death_registry',
        name: { en: 'Civil death registration & multi-ministry/UIDAI sync', hi: 'नागरिक मृत्यु पंजीकरण एवं बहु-मंत्रालय/यूआईडीएआई सिंक' },
        actions: ['view', 'create', 'update', 'approve'],
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICE_HEAD: ['view', 'create', 'update'],
          PANCHAYAT_SECRETARY: ['view', 'create'],
          ULB_COMMISSIONER: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update', 'approve'],
          STATE_LEADERSHIP: ['view', 'approve'],
          NATIONAL_LEADERSHIP: ['view', 'approve'],
          DATA_PROTECTION_OFFICER: ['view']
        }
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
      },
      {
        code: 'case.transfers',
        name: { en: 'Cross-pod / hub case transfers', hi: 'पॉड/हब मामला स्थानांतरण' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          STATE_GRIEVANCE_CELL: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'],
          MINISTRY_NODAL_OFFICER: ['view', 'create', 'update'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update']
        }
      },
      {
        code: 'case.partners',
        name: { en: 'Joint multi-department cases', hi: 'संयुक्त अंतर-विभागीय मामले' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICE_HEAD: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          AUTHORITY_CEO: ['view', 'create', 'update']
        }
      },
      {
        code: 'case.workload',
        name: { en: 'Vacancy & officer caseload panel', hi: 'रिक्ति एवं कार्यभार पैनल' },
        actions: ['view'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          DEPARTMENT_HEAD: ['view'],
          DISTRICT_MAGISTRATE: ['view'],
          STATE_LEADERSHIP: ['view'],
          OBSERVER: ['view']
        }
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
          ELECTED_REPRESENTATIVE: ['view'], STATE_DEPARTMENT_HEAD: ['view'], STATE_LEADERSHIP: ['view'],
          MINISTRY_NODAL_OFFICER: ['view'], NATIONAL_LEADERSHIP: ['view'], INTEGRITY_REVIEWER: ['view'],
          WHISTLE_REVIEWER: ['view'], CAG_AUDITOR: ['view'], LOKAYUKTA_OFFICER: ['view'],
          REALM_GOVERNOR: ['view'], COUNCIL_MEMBER: ['view'], OBSERVER: ['view'], DATA_PROTECTION_OFFICER: ['view'], PLATFORM_OPERATOR: ['view']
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
        // Seeing which model serves which feature where, configuring BYO local SLM/LLM runtimes, and viewing usage counts.
        code: 'ai.admin',
        name: { en: 'AI models and bindings', hi: 'एआई मॉडल और बाइंडिंग' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: { REALM_GOVERNOR: ['view'], DATA_PROTECTION_OFFICER: ['view'], PLATFORM_OPERATOR: ['view'], OBSERVER: ['view'], DISTRICT_MAGISTRATE: ['view'], STATE_LEADERSHIP: ['view'], NATIONAL_LEADERSHIP: ['view'], SUPER_ADMIN: ['view', 'create', 'update'] }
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
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'create'], DISTRICT_MAGISTRATE: ['view', 'create'], STATE_LEADERSHIP: ['view', 'create'], NATIONAL_LEADERSHIP: ['view', 'create'] }
      },
      {
        code: 'integ.health',
        name: { en: 'Integration Health Centre, Service Status & QA Release Gates', hi: 'एकीकरण स्वास्थ्य केंद्र, सेवा स्थिति एवं QA रिलीज़ गेट्स' },
        actions: ['view', 'create', 'update', 'approve'],
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          PLATFORM_OPERATOR: ['view', 'create', 'update', 'approve'],
          REALM_GOVERNOR: ['view', 'approve'],
          DISTRICT_MAGISTRATE: ['view', 'create'],
          STATE_LEADERSHIP: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'],
          DATA_PROTECTION_OFFICER: ['view']
        }
      }
    ]
  },
  {
    id: 'agg',
    version: '0.1.0',
    name: { en: 'Privacy-preserving aggregator', hi: 'गोपनीयता-संरक्षित समेकन' },
    realm: 'GOVERNANCE',
    invariant: true,
    // Invariant modules may depend only on invariant ones; reads intake/org data via its own grants.
    requires: ['platform'],
    features: [
      {
        code: 'agg.metrics',
        name: { en: 'k=20 suppressed & noised aggregates', hi: 'k=20 समेकित आँकड़े' },
        actions: ['view', 'create', 'export'],
        invariant: true,
        auditedActions: ['create', 'export'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          DISTRICT_MAGISTRATE: ['view', 'export'],
          STATE_LEADERSHIP: ['view', 'export'],
          NATIONAL_LEADERSHIP: ['view', 'export'],
          PLATFORM_OPERATOR: ['view', 'create', 'export'],
          OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'mover',
    version: '0.1.0',
    name: { en: 'Data Mover & federation', hi: 'डेटा मूवर एवं संघ' },
    realm: 'GOVERNANCE',
    invariant: true,
    requires: ['platform'],
    features: [
      {
        code: 'mover.movements',
        name: { en: 'Signed inter-tier envelopes & sagas', hi: 'हस्ताक्षरित अंतर-स्तरीय लिफाफे' },
        actions: ['view', 'create', 'special'],
        invariant: true,
        auditedActions: ['create', 'special'],
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'create', 'special'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'] }
      },
      {
        code: 'mover.dead_letters',
        name: { en: 'Dual-control dead-letter replay', hi: 'दोहरे नियंत्रण डेड-लेटर पुनःप्रयास' },
        actions: ['view', 'approve'],
        invariant: true,
        auditedActions: ['approve'],
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'approve'], REALM_GOVERNOR: ['view'] }
      }
    ]
  },
  {
    id: 'hub',
    version: '0.1.0',
    name: { en: 'State and national hub', hi: 'राज्य एवं राष्ट्रीय हब' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'org'],
    features: [
      {
        code: 'hub.dashboards',
        name: { en: 'State, department & ministry dashboards & pod collection', hi: 'राज्य व मंत्रालय डैशबोर्ड एवं पॉड डेटा संग्रह' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          ULB_COMMISSIONER: ['view', 'create'],
          AUTHORITY_CEO: ['view', 'create'],
          DISTRICT_MAGISTRATE: ['view', 'create'],
          STATE_DEPARTMENT_HEAD: ['view', 'create'],
          STATE_GRIEVANCE_CELL: ['view', 'create'],
          STATE_LEADERSHIP: ['view', 'create'],
          MINISTRY_NODAL_OFFICER: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'],
          CAG_AUDITOR: ['view', 'create'],
          LOKAYUKTA_OFFICER: ['view', 'create'],
          PLATFORM_OPERATOR: ['view', 'create'],
          OBSERVER: ['view']
        }
      },
      {
        code: 'hub.drilldown',
        name: { en: 'Logged cross-pod drill-down requests', hi: 'लॉग किए गए पॉड ड्रिल-डाउन' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          STATE_DEPARTMENT_HEAD: ['view', 'create'],
          STATE_GRIEVANCE_CELL: ['view', 'create'],
          STATE_LEADERSHIP: ['view', 'create'],
          MINISTRY_NODAL_OFFICER: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'],
          OBSERVER: ['view']
        }
      },
      {
        code: 'hub.ingest',
        name: { en: 'Pod roster, batch ingest & checkpoint anchors', hi: 'पॉड रोस्टर व चेकपॉइंट एंकरिंग' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['create', 'approve'],
        defaultGrants: { PLATFORM_OPERATOR: ['view', 'create', 'approve'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'bridge',
    version: '0.1.0',
    name: { en: 'Civic bridge & unanswered ledger', hi: 'नागरिक ब्रिज एवं अनुत्तरित बही' },
    realm: 'CITIZEN',
    invariant: true,
    // Invariant modules may depend only on invariant ones; reads intake/registry via its own grants.
    requires: ['platform'],
    features: [
      {
        code: 'bridge.channels',
        name: { en: 'Cited official channels directory', hi: 'आधिकारिक चैनल निर्देशिका' },
        actions: ['view'],
        invariant: true,
        defaultGrants: ALL_STAFF_VIEW
      },
      {
        code: 'bridge.packs',
        name: { en: 'Citizen-carried bridge packs & tracking', hi: 'नागरिक ब्रिज पैक और संदर्भ' },
        actions: ['view', 'create', 'update'],
        invariant: true,
        auditedActions: ['create', 'update'],
        defaultGrants: { ...ALL_STAFF_VIEW, ASSISTED_AGENT: ['view', 'create', 'update'], OFFICER: ['view'] }
      },
      {
        code: 'bridge.unanswered',
        name: { en: 'Unanswered official channel ledger', hi: 'अनुत्तरित आधिकारिक बही' },
        actions: ['view'],
        invariant: true,
        defaultGrants: ALL_STAFF_VIEW
      }
    ]
  },
  {
    id: 'geo',
    version: '0.1.0',
    name: { en: 'Constituency & delimitation overlay', hi: 'निर्वाचन क्षेत्र मानचित्रण' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam'],
    features: [
      {
        code: 'geo.areas',
        name: { en: 'Election areas & node overlap map', hi: 'निर्वाचन क्षेत्र एवं नोड मानचित्र' },
        actions: ['view'],
        defaultGrants: { ...ALL_STAFF_VIEW, ELECTED_REPRESENTATIVE: ['view'], PARTY_WORKER: ['view'], PARTY_UNIT_ADMIN: ['view'], OBSERVER: ['view'] }
      },
      {
        code: 'geo.representatives',
        name: { en: 'Elected representatives directory', hi: 'जनप्रतिनिधि निर्देशिका' },
        actions: ['view'],
        defaultGrants: { ...ALL_STAFF_VIEW, ELECTED_REPRESENTATIVE: ['view'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'party',
    version: '0.1.0',
    name: { en: 'Party realm, Rep Desk & assisted agents', hi: 'दल क्षेत्र, जनप्रतिनिधि डेस्क एवं सहायक एजेंट' },
    realm: 'PARTY',
    requires: ['platform', 'geo', 'intake'],
    features: [
      {
        code: 'party.units',
        name: { en: 'Party cadre units & agent rosters', hi: 'दल इकाइयाँ एवं कार्यकर्ता सूची' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: { PARTY_UNIT_ADMIN: ['view', 'create', 'update'], PARTY_WORKER: ['view'], REALM_GOVERNOR: ['view', 'create', 'update'], OBSERVER: ['view'] }
      },
      {
        code: 'party.area_view',
        name: { en: 'Watermarked area view, verifications & contact requests', hi: 'वॉटरमार्क क्षेत्रीय दृश्य व संपर्क अनुरोध' },
        actions: ['view', 'create'],
        auditedActions: ['view', 'create'],
        defaultGrants: {
          PARTY_WORKER: ['view', 'create'], PARTY_UNIT_ADMIN: ['view', 'create'],
          ELECTED_REPRESENTATIVE: ['view', 'create'], ASSISTED_AGENT: ['view', 'create'],
          NAGRIK_MITRA: ['view', 'create'], OBSERVER: ['view']
        }
      },
      {
        code: 'party.escalations',
        name: { en: 'Elected representative escalation desk', hi: 'जनप्रतिनिधि उच्च-स्तरीय डेस्क' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: { ELECTED_REPRESENTATIVE: ['view', 'create'], DISTRICT_MAGISTRATE: ['view'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'mcc',
    version: '0.1.0',
    name: { en: 'Election Model Code of Conduct overlay', hi: 'आदर्श आचार संहिता (MCC) प्रवर्तन' },
    realm: 'ELECTION_AUTHORITY',
    invariant: true,
    requires: ['platform'],
    features: [
      {
        code: 'mcc.orders',
        name: { en: 'Signed election order bundles', hi: 'हस्ताक्षरित निर्वाचन आदेश बंडल' },
        actions: ['view', 'create', 'approve', 'special'],
        invariant: true,
        auditedActions: ['create', 'approve', 'special'],
        defaultGrants: { ELECTION_OFFICER: ['view', 'create'], ELECTION_APPROVER: ['view', 'create', 'approve', 'special'], REALM_GOVERNOR: ['view'], OBSERVER: ['view'] }
      },
      {
        code: 'mcc.held_items',
        name: { en: 'MCC hold & release queue', hi: 'आचार संहिता रोक कतार' },
        actions: ['view', 'approve'],
        invariant: true,
        auditedActions: ['approve'],
        defaultGrants: { ELECTION_OFFICER: ['view'], ELECTION_APPROVER: ['view', 'approve'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'gov',
    version: '0.1.0',
    name: { en: 'Civic Oversight Councils', hi: 'नागरिक निगरानी परिषद' },
    realm: 'GOVERNANCE',
    invariant: true,
    requires: ['platform', 'iam'],
    features: [
      {
        code: 'gov.councils',
        name: { en: 'Councils, lot draws, meetings & cross-group votes', hi: 'परिषद, लॉट ड्रॉ, बैठकें व अंतर-समूह मतदान' },
        actions: ['view', 'create', 'update', 'approve'],
        invariant: true,
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: { ...ALL_STAFF_VIEW, COUNCIL_MEMBER: ['view', 'create', 'update', 'approve'], REALM_GOVERNOR: ['view', 'create', 'approve'], OBSERVER: ['view'] }
      },
      {
        code: 'gov.appointments',
        name: { en: 'Council appointments & civic appeals', hi: 'परिषद नियुक्तियाँ व द्वितीय अपील' },
        actions: ['view', 'create', 'approve'],
        invariant: true,
        auditedActions: ['create', 'approve'],
        defaultGrants: { COUNCIL_MEMBER: ['view', 'create', 'approve'], REALM_GOVERNOR: ['view', 'approve'], OBSERVER: ['view'] }
      },
      {
        code: 'gov.registry',
        name: { en: 'Governance policies, rules, circulars & schemes registry', hi: 'शासन नीति, नियम, परिपत्र एवं योजना पंजिका' },
        actions: ['view', 'create', 'update', 'approve'],
        invariant: true,
        auditedActions: ['create', 'update', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          REALM_GOVERNOR: ['view', 'create', 'update', 'approve'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update', 'approve'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update', 'approve'],
          COUNCIL_MEMBER: ['view', 'approve'],
          OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'forum',
    version: '0.1.0',
    name: { en: 'Public forum, Jan Sunwai & ward needs', hi: 'सार्वजनिक मंच, जन सुनवाई व क्षेत्रीय आवश्यकताएँ' },
    realm: 'CITIZEN',
    requires: ['platform', 'intake', 'registry'],
    features: [
      {
        code: 'forum.threads',
        name: { en: 'Public threads, formal questions & promises', hi: 'सार्वजनिक चर्चा, औपचारिक प्रश्न व वादे' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, ELECTED_REPRESENTATIVE: ['view', 'create', 'update'],
          OFFICER: ['view', 'create', 'update'], OFFICE_HEAD: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'], DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          MODERATOR: ['view'], PARTY_WORKER: ['view', 'create'], ASSISTED_AGENT: ['view', 'create'], OBSERVER: ['view']
        }
      },
      {
        code: 'forum.moderation',
        name: { en: 'Moderation queue & independent appeals', hi: 'मॉडरेशन कतार व स्वतंत्र अपील' },
        actions: ['view', 'approve', 'special'],
        auditedActions: ['approve', 'special'],
        defaultGrants: { MODERATOR: ['view', 'approve', 'special'], INTEGRITY_REVIEWER: ['view', 'approve'], OBSERVER: ['view'] }
      },
      {
        code: 'forum.hearings',
        name: { en: 'Jan Sunwai hearings & slot bookings', hi: 'जन सुनवाई बैठकें व स्लॉट बुकिंग' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          OFFICE_HEAD: ['view', 'create', 'update'], PANCHAYAT_SECRETARY: ['view', 'create', 'update'],
          ULB_COMMISSIONER: ['view', 'create', 'update'], ELECTED_REPRESENTATIVE: ['view', 'create'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'learn',
    version: '0.1.0',
    name: { en: 'Bilingual training & certification', hi: 'द्विभाषी प्रशिक्षण एवं प्रमाणन' },
    realm: 'GOVERNMENT',
    requires: ['platform'],
    features: [
      {
        code: 'learn.courses',
        name: { en: 'Role training modules & quizzes', hi: 'भूमिका प्रशिक्षण पाठ्यक्रम व प्रश्नोत्तरी' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, OFFICER: ['view', 'create'], OFFICE_HEAD: ['view', 'create'],
          PARTY_WORKER: ['view', 'create'], PARTY_UNIT_ADMIN: ['view', 'create'],
          ASSISTED_AGENT: ['view', 'create'], NAGRIK_MITRA: ['view', 'create'],
          MODERATOR: ['view', 'create'], COUNCIL_MEMBER: ['view', 'create'],
          ELECTED_REPRESENTATIVE: ['view', 'create'], PLATFORM_OPERATOR: ['view', 'create'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'works',
    version: '0.1.0',
    name: { en: 'Public works & contractor ledger', hi: 'सार्वजनिक निर्माण एवं ठेकेदार बही' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'org', 'intake'],
    features: [
      {
        code: 'works.contracts',
        name: { en: 'Public works, milestones & DLP defects', hi: 'सार्वजनिक कार्य, माइलस्टोन एवं DLP' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, ELECTED_REPRESENTATIVE: ['view'], CONTRACTOR: ['view'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'], DEPARTMENT_HEAD: ['view', 'create', 'update'],
          OFFICE_HEAD: ['view', 'create', 'update'], ULB_COMMISSIONER: ['view', 'create', 'update'],
          PANCHAYAT_SECRETARY: ['view', 'create', 'update'], AUTHORITY_CEO: ['view', 'create', 'update'], OBSERVER: ['view']
        }
      },
      {
        code: 'works.inspections',
        name: { en: 'Geo-tagged works inspections', hi: 'भू-टैग कार्य निरीक्षण' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, OFFICER: ['view', 'create'], OFFICE_HEAD: ['view', 'create'],
          DEPARTMENT_HEAD: ['view', 'create'], DISTRICT_MAGISTRATE: ['view', 'create'],
          ULB_COMMISSIONER: ['view', 'create'], PANCHAYAT_SECRETARY: ['view', 'create'], CONTRACTOR: ['view'], OBSERVER: ['view']
        }
      },
      {
        code: 'works.sanctions',
        name: { en: 'Dual-control contractor penalties & debarment', hi: 'ठेकेदार जुर्माना एवं प्रतिबंध' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['create', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create', 'approve'], DEPARTMENT_HEAD: ['view', 'create', 'approve'],
          OFFICE_HEAD: ['view', 'create', 'approve'], STATE_DEPARTMENT_HEAD: ['view', 'approve'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'audit_ground',
    version: '0.1.0',
    name: { en: 'Ground-truthing, social audits & scheme checks', hi: 'ग्राउंड ऑडिट, सामाजिक अंकेक्षण एवं योजना जाँच' },
    realm: 'CITIZEN',
    requires: ['platform', 'works'],
    features: [
      {
        code: 'audit_ground.tasks',
        name: { en: 'Ground verification tasks & reality scores', hi: 'स्थल सत्यापन कार्य एवं वास्तविकता स्कोर' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], OFFICE_HEAD: ['view', 'create'],
          DEPARTMENT_HEAD: ['view', 'create'], PANCHAYAT_SECRETARY: ['view', 'create'],
          ULB_COMMISSIONER: ['view', 'create'], COUNCIL_MEMBER: ['view', 'create'],
          INTEGRITY_REVIEWER: ['view', 'create'], OBSERVER: ['view']
        }
      },
      {
        code: 'audit_ground.social_audits',
        name: { en: 'Social audits & village scheme checks', hi: 'सामाजिक अंकेक्षण एवं ग्राम योजना जाँच' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], PANCHAYAT_SECRETARY: ['view', 'create'],
          ULB_COMMISSIONER: ['view', 'create'], COUNCIL_MEMBER: ['view', 'create'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'integrity',
    version: '0.1.0',
    name: { en: 'Integrity, quarantine & anti-retaliation', hi: 'सत्यनिष्ठा, क्वारंटीन एवं प्रतिशोध संरक्षण' },
    realm: 'PLATFORM',
    requires: ['platform', 'intake'],
    features: [
      {
        code: 'integrity.clusters',
        name: { en: 'Campaign detectors & quarantine controls', hi: 'अभियान पहचान एवं क्वारंटीन नियंत्रण' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['create', 'approve'],
        defaultGrants: { INTEGRITY_REVIEWER: ['view', 'create', 'approve'], OBSERVER: ['view'] }
      },
      {
        code: 'integrity.labels',
        name: { en: 'Abuse labels, sanctions & harassment protection', hi: 'लेबल, दंड एवं अधिकारी उत्पीड़न सुरक्षा' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['create', 'approve'],
        defaultGrants: { INTEGRITY_REVIEWER: ['view', 'create', 'approve'], DISTRICT_MAGISTRATE: ['view'], OBSERVER: ['view'] }
      },
      {
        code: 'integrity.retaliation',
        name: { en: 'Anti-retaliation & adverse-action watch cell', hi: 'प्रतिशोध-रोधी प्रकोष्ठ' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: { WHISTLE_REVIEWER: ['view', 'create', 'update'], INTEGRITY_REVIEWER: ['view', 'update'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'emergency',
    version: '0.1.0',
    name: { en: 'Emergency 112/108 fast lane', hi: 'आपातकालीन 112/108 त्वरित सेवा' },
    realm: 'GOVERNMENT',
    invariant: true,
    // Invariant fast-lane cannot be switched off even if intake settings change.
    requires: ['platform'],
    features: [
      {
        code: 'emergency.events',
        name: { en: 'Emergency dispatch monitor & outcomes', hi: 'आपातकालीन प्रेषण एवं परिणाम' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['update'],
        defaultGrants: {
          EMERGENCY_OPERATOR: ['view', 'update'], DISTRICT_MAGISTRATE: ['view', 'update'],
          OFFICE_HEAD: ['view', 'update'], OFFICER: ['view', 'update'], STATE_GRIEVANCE_CELL: ['view'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'dropbox',
    version: '0.1.0',
    name: { en: 'Whistleblower encrypted dropbox', hi: 'गोपनीय व्हिसलब्लोअर ड्रॉपबॉक्स' },
    realm: 'PLATFORM',
    invariant: true,
    requires: ['platform'],
    features: [
      {
        code: 'dropbox.reports',
        name: { en: 'Isolated whistleblower review cell queue', hi: 'व्हिसलब्लोअर समीक्षा प्रकोष्ठ कतार' },
        actions: ['view', 'update'],
        invariant: true,
        auditedActions: ['update'],
        defaultGrants: { WHISTLE_REVIEWER: ['view', 'update'] }
      }
    ]
  },
  {
    id: 'files',
    version: '0.1.0',
    name: { en: 'Citizen application file tracker', hi: 'आवेदन फ़ाइल ट्रैकर' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'registry'],
    features: [
      {
        code: 'files.applications',
        name: { en: 'Tracked applications & desk transit SLA', hi: 'आवेदन एवं डेस्क समय-सीमा ट्रैकर' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, OFFICER: ['view', 'create', 'update'], OFFICE_HEAD: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'], DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          PANCHAYAT_SECRETARY: ['view', 'create', 'update'], ULB_COMMISSIONER: ['view', 'create', 'update'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'vault',
    version: '0.1.0',
    name: { en: 'Official career vault & HRMS feed', hi: 'अधिकारी सेवा वॉल्ट एवं HRMS फ़ीड' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'iam', 'audit'],
    features: [
      {
        code: 'vault.records',
        name: { en: 'OID-keyed career records, replies & access logs', hi: 'OID-आधारित सेवा अभिलेख एवं पहुँच लॉग' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['view', 'create', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, ELECTED_REPRESENTATIVE: ['view'], STATE_LEADERSHIP: ['view', 'create', 'approve'], NATIONAL_LEADERSHIP: ['view', 'create', 'approve'],
          MINISTRY_NODAL_OFFICER: ['view'], STATE_DEPARTMENT_HEAD: ['view'],
          DISTRICT_MAGISTRATE: ['view', 'create'], DEPARTMENT_HEAD: ['view', 'create'], INTEGRITY_REVIEWER: ['view', 'approve'],
          WHISTLE_REVIEWER: ['view', 'approve'], CAG_AUDITOR: ['view'], LOKAYUKTA_OFFICER: ['view', 'approve'], OBSERVER: ['view']
        }
      },
      {
        code: 'vault.transfers',
        name: { en: 'Signed Merkle transfer packages & HRMS feed', hi: 'हस्ताक्षरित स्थानांतरण पैकेज एवं HRMS फ़ीड' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: { STATE_LEADERSHIP: ['view', 'create'], NATIONAL_LEADERSHIP: ['view', 'create'], PLATFORM_OPERATOR: ['view', 'create'], OBSERVER: ['view'] }
      },
      {
        code: 'vault.officers',
        name: { en: 'Officer lifecycle directory, postings & workload charges', hi: 'अधिकारी जीवनचक्र, पदस्थापन एवं कार्यभार' },
        actions: ['view', 'create', 'update', 'export'],
        auditedActions: ['create', 'update', 'export'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          DISTRICT_MAGISTRATE: ['view', 'create', 'update', 'export'],
          DEPARTMENT_HEAD: ['view', 'create', 'update', 'export'],
          STATE_DEPARTMENT_HEAD: ['view', 'create', 'update', 'export'],
          STATE_LEADERSHIP: ['view', 'create', 'update', 'export'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update', 'export'],
          PLATFORM_OPERATOR: ['view', 'create', 'update']
        }
      }
    ]
  },
  {
    id: 'poll',
    version: '0.1.0',
    name: { en: 'Civic polls & neutrality reviews', hi: 'नागरिक सर्वेक्षण एवं तटस्थता समीक्षा' },
    realm: 'CITIZEN',
    requires: ['platform', 'consent'],
    features: [
      {
        code: 'poll.manage',
        name: { en: 'Polls, neutrality sign-off & k=20 results', hi: 'सर्वेक्षण, तटस्थता अनुमोदन व k=20 परिणाम' },
        actions: ['view', 'create', 'approve'],
        auditedActions: ['create', 'approve'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], STATE_LEADERSHIP: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'], PARTY_UNIT_ADMIN: ['view', 'create'],
          COUNCIL_MEMBER: ['view', 'create', 'approve'], POLL_REVIEWER: ['view', 'approve'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'pub',
    version: '0.1.0',
    name: { en: 'Public action records, commendations & snapshots', hi: 'सार्वजनिक कार्रवाई अभिलेख एवं प्रशंसा' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'mcc', 'accountability'],
    features: [
      {
        code: 'pub.actions',
        name: { en: 'You Said We Did entries & public snapshots', hi: 'कार्रवाई अभिलेख व सार्वजनिक सारांश' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], OFFICE_HEAD: ['view', 'create'],
          DEPARTMENT_HEAD: ['view', 'create'], PANCHAYAT_SECRETARY: ['view', 'create'],
          ULB_COMMISSIONER: ['view', 'create'], STATE_LEADERSHIP: ['view', 'create'],
          NATIONAL_LEADERSHIP: ['view', 'create'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'channel',
    version: '0.1.0',
    name: { en: 'Omnichannel IVR / SMS / WhatsApp gateway', hi: 'ओमनीचैनल IVR / SMS / व्हाट्सएप गेटवे' },
    realm: 'CITIZEN',
    requires: ['platform', 'intake'],
    features: [
      {
        code: 'channel.sessions',
        name: { en: 'Omnichannel dialogue sessions', hi: 'चैनल संवाद सत्र' },
        actions: ['view', 'create'],
        defaultGrants: { ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], EMERGENCY_OPERATOR: ['view', 'create'], OBSERVER: ['view'] }
      }
    ]
  },
  {
    id: 'intel',
    version: '0.1.0',
    name: { en: 'Advisory NLP categorization & clustering', hi: 'सलाहकार AI वर्गीकरण एवं समूहन' },
    realm: 'GOVERNMENT',
    requires: ['platform', 'intake'],
    features: [
      {
        code: 'intel.insights',
        name: { en: 'Advisory triage predictions & clusters', hi: 'सलाहकार वर्गीकरण एवं क्लस्टर' },
        actions: ['view', 'create'],
        auditedActions: ['create'],
        defaultGrants: {
          ...ALL_STAFF_VIEW, DISTRICT_MAGISTRATE: ['view', 'create'], OFFICE_HEAD: ['view', 'create'],
          DEPARTMENT_HEAD: ['view', 'create'], OFFICER: ['view', 'create'], STATE_GRIEVANCE_CELL: ['view', 'create'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'crisis',
    version: '0.1.0',
    name: { en: 'Crisis & disaster response mode', hi: 'आपदा एवं संकट प्रतिक्रिया मोड' },
    realm: 'OPERATIONS',
    requires: ['platform', 'emergency'],
    features: [
      {
        code: 'crisis.mode',
        name: { en: 'Crisis activation & hierarchical resource relief', hi: 'आपदा सक्रियण एवं राहत संसाधन वितरण' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'], EMERGENCY_OPERATOR: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'], NATIONAL_LEADERSHIP: ['view', 'create', 'update'],
          PLATFORM_OPERATOR: ['view', 'create', 'update'], OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'business',
    version: '0.1.0',
    name: { en: 'Business & MSME Ease-of-Doing-Business desk', hi: 'व्यापार एवं MSME सुगमता डेस्क' },
    realm: 'CITIZEN',
    requires: ['platform', 'citizen', 'registry', 'org'],
    features: [
      {
        code: 'business.cases',
        name: { en: 'Business & MSME grievances, clearances & inspections', hi: 'व्यापार व MSME शिकायत, स्वीकृति एवं निरीक्षण' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICER: ['view', 'create', 'update'],
          OFFICE_HEAD: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          ULB_COMMISSIONER: ['view', 'create', 'update'],
          AUTHORITY_CEO: ['view', 'create', 'update'],
          STATE_DEPARTMENT_HEAD: ['view', 'create', 'update'],
          STATE_GRIEVANCE_CELL: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'],
          MINISTRY_NODAL_OFFICER: ['view', 'create', 'update'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update'],
          OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'crime',
    version: '0.1.0',
    name: { en: 'BNS 2023 Crime & Suspicious Activity Desk', hi: 'भारतीय न्याय संहिता (BNS) अपराध एवं संदिग्ध गतिविधि डेस्क' },
    realm: 'OPERATIONS',
    requires: ['platform', 'citizen'],
    features: [
      {
        code: 'crime.reports',
        name: { en: 'Anonymous / semi-anonymous / named BNS 2023 reports & dispatch', hi: 'गुप्त / अर्ध-गुप्त / नामित BNS 2023 अपराध रिपोर्टिंग एवं प्रेषण' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICER: ['view', 'create', 'update'],
          OFFICE_HEAD: ['view', 'create', 'update'],
          DEPARTMENT_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          EMERGENCY_OPERATOR: ['view', 'create', 'update'],
          WHISTLE_REVIEWER: ['view', 'update'],
          INTEGRITY_REVIEWER: ['view', 'update'],
          STATE_DEPARTMENT_HEAD: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'],
          MINISTRY_NODAL_OFFICER: ['view', 'create', 'update'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update'],
          OBSERVER: ['view']
        }
      }
    ]
  },
  {
    id: 'judiciary',
    version: '0.1.0',
    name: { en: 'Citizen Judiciary Dashboard & Legal Aid (NALSA / e-Courts)', hi: 'नागरिक न्यायपालिका डैशबोर्ड एवं विधिक सहायता' },
    realm: 'CITIZEN',
    requires: ['platform', 'citizen', 'appeal'],
    features: [
      {
        code: 'judiciary.portal',
        name: { en: 'Court directory, pendency analytics, Lok Adalat & DLSA legal aid', hi: 'न्यायालय निर्देशिका, लंबित मामले, लोक अदालत एवं DLSA सहायता' },
        actions: ['view', 'create', 'update'],
        auditedActions: ['create', 'update'],
        defaultGrants: {
          ...ALL_STAFF_VIEW,
          OFFICER: ['view', 'create', 'update'],
          OFFICE_HEAD: ['view', 'create', 'update'],
          DISTRICT_MAGISTRATE: ['view', 'create', 'update'],
          STATE_LEADERSHIP: ['view', 'create', 'update'],
          NATIONAL_LEADERSHIP: ['view', 'create', 'update'],
          OBSERVER: ['view']
        }
      }
    ]
  }
];

/**
 * Automatically grants `SUPER_ADMIN` every declared action across every module
 * feature so a national/root Super Admin can inspect and manage the entire platform.
 */
function withSuperAdminGrants(raw: unknown[]): unknown[] {
  return raw.map((mod) => {
    const m = mod as { features?: Array<{ actions?: string[]; defaultGrants?: Record<string, string[]> }> };
    return {
      ...m,
      features: (m.features ?? []).map((f) => ({
        ...f,
        defaultGrants: {
          ...(f.defaultGrants ?? {}),
          SUPER_ADMIN: [...(f.actions ?? ['view'])]
        }
      }))
    };
  });
}

/**
 * All manifests, validated and in dependency order. Validation runs at import
 * time so a bad manifest stops the process before it serves traffic.
 */
export const ALL_MANIFESTS: ModuleManifest[] = validateManifestSet(withSuperAdminGrants(RAW));
