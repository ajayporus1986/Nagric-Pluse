/**
 * Repeatable Role-Specific Interactive Guided Tour for Admin Console & Citizen Portal.
 * Can be reopened any time from TopBar ("Take a Tour") across all roles.
 */
import { useState } from 'react';
import { type Locale } from '@np/shared';

export interface TourStep {
  titleEn: string;
  titleHi: string;
  bodyEn: string;
  bodyHi: string;
  targetHash?: string;
}

const CONSOLE_STEPS_BY_ROLE: Record<string, TourStep[]> = {
  SUPER_ADMIN: [
    {
      titleEn: '1. Jurisdiction & Hierarchical POD Switcher',
      titleHi: '1. क्षेत्र एवं पदानुक्रम POD स्विचर',
      bodyEn: 'Switch instantaneously between National, State, Union Territory, District, City, Municipality, Block, Ward, and Village PODs from the top Jurisdiction Bar or sidebar.',
      bodyHi: 'शीर्ष क्षेत्र बार से राष्ट्रीय, राज्य, केंद्र शासित प्रदेश, जिला, नगर निगम, ब्लॉक और ग्राम स्तर के बीच तुरंत स्विच करें।',
      targetHash: '#/hierarchy'
    },
    {
      titleEn: '2. Executive BI Dashboard, 12 Top-10s & Real Exports',
      titleHi: '2. कार्यकारी BI डैशबोर्ड, शीर्ष-10 और वास्तविक निर्यात',
      bodyEn: 'Monitor 19+ live KPIs, interactive SVG charts, Top-10 bottleneck rankings with explicit formulae, and download native CSV, Excel (.xlsx), PDF, or JSON reports.',
      bodyHi: '19+ लाइव KPI, SVG चार्ट, शीर्ष-10 विश्लेषण देखें और CSV, Excel (.xlsx), PDF या JSON रिपोर्ट डाउनलोड करें।',
      targetHash: '#/analytics'
    },
    {
      titleEn: '3. Five Centralised Engines & AI Architecture Studio',
      titleHi: '3. पाँच केंद्रीय इंजन एवं AI वास्तुकला स्टूडियो',
      bodyEn: 'Govern MDM canonical records, cycle-validated DAG workflows, multi-channel notifications, dynamic forms, and run live codebase + DB scans with interactive SVGs and multi-stage approval gates.',
      bodyHi: 'मास्टर डेटा (MDM), वर्कफ़्लो इंजन, अधिसूचना इंजन, फ़ॉर्म बिल्डर और AI वास्तुकला ड्रिफ्ट स्कैनर चलाएँ।',
      targetHash: '#/engines'
    },
    {
      titleEn: '4. Access Governance, ABAC & JIT Break-Glass',
      titleHi: '4. अभिगम नियंत्रण, ABAC व JIT आपात पहुँच',
      bodyEn: 'Manage RBAC + ABAC attributes, time-bound emergency JIT elevation with strict Separation-of-Duties, auto-expiry, and post-access audit review.',
      bodyHi: 'ABAC विशेषताएँ, समयबद्ध JIT आपातकालीन पहुँच (SoD सहित) और एकीकृत अनुमोदन पंजिका संभालें।',
      targetHash: '#/access'
    }
  ],
  OFFICER: [
    {
      titleEn: '1. Multi-Queue Case & Workload Operations',
      titleHi: '1. बहु-कतार केस एवं कार्यभार संचालन',
      bodyEn: 'Inspect incoming Civic Grievances, isolated Business/MSME filings, BNS Crime alerts, Judiciary dockets, and Jan Sunwai slot requests in one role-scoped console.',
      bodyHi: 'नागरिक शिकायतें, व्यापार/MSME मामले, BNS अपराध सूचनाएँ और जन सुनवाई स्लॉट देखें।',
      targetHash: '#/case'
    },
    {
      titleEn: '2. Officer Lifecycle & Vacancy Tracking',
      titleHi: '2. अधिकारी जीवनचक्र व रिक्ति ट्रैकिंग',
      bodyEn: 'Update postings, additional charges, and recruitment vacancy stages from announcement through joining.',
      bodyHi: 'तैनाती, अतिरिक्त प्रभार और स्वीकृत बनाम रिक्त पदों की भर्ती स्थिति अपडेट करें।',
      targetHash: '#/officers'
    },
    {
      titleEn: '3. Accountability, Works & Ground Audits',
      titleHi: '3. जवाबदेही, कार्य और स्थल ऑडिट',
      bodyEn: 'Respond to CAG/Lokayukta/Superior reviews and validate GPS-locked citizen ground verification against contractor milestones.',
      bodyHi: 'CAG/लोकायुक्त समीक्षाओं का उत्तर दें और ठेकेदार कार्यों के GPS ग्राउंड सत्यापन की जाँच करें।',
      targetHash: '#/ground'
    }
  ],
  DEFAULT: [
    {
      titleEn: '1. Welcome to Nagrik Pulse Governance Console',
      titleHi: '1. नागरिक पल्स शासन कंसोल में स्वागत है',
      bodyEn: 'Every visible tab is strictly bound to your RBAC + ABAC + Hierarchical POD capabilities. Use the Notification Bell in the top bar for live SLA & approval alerts.',
      bodyHi: 'सभी टैब आपके RBAC + ABAC + POD अधिकारों के अनुसार हैं। लाइव अलर्ट के लिए शीर्ष अधिसूचना घंटी देखें।',
      targetHash: '#/analytics'
    },
    {
      titleEn: '2. Built-in Documentation & Error Catalogue',
      titleHi: '2. अंतर्निहित प्रलेखन व त्रुटि संदर्भ',
      bodyEn: 'Open the Docs & Manuals tab anytime for workflow diagrams, service guides, and searchable NP-* error remediation.',
      bodyHi: 'वर्कफ़्लो, उपयोगकर्ता मैनुअल और NP-* त्रुटि समाधान के लिए कभी भी प्रलेखन टैब खोलें।',
      targetHash: '#/docs'
    }
  ]
};

const CITIZEN_TOUR_STEPS: TourStep[] = [
  {
    titleEn: '1. GPS-First Area & Conversational Voice Assistant',
    titleHi: '1. GPS-प्रथम क्षेत्र चयन व वॉयस सहायक',
    bodyEn: 'Lock your GPS location (or PIN code / State-District-Block-Ward selector) once to tailor grievances, works contracts, and local polls. Use Talk & File to speak complaints conversationally.',
    bodyHi: 'अपनी GPS लोकेशन या पिन कोड चुनें और बोलकर संवादात्मक रूप से शिकायत दर्ज करें।',
    targetHash: '#file'
  },
  {
    titleEn: '2. Track Receipts, Dedicated Business/MSME & Judiciary Desks',
    titleHi: '2. रसीद ट्रैक करें, व्यापार/MSME व न्यायालय डेस्क',
    bodyEn: 'Citizen civic complaints, Business/MSME tax & licensing cases, Confidential BNS Crime alerts, and DLSA/Court dockets run on isolated workflows with real SLA tracking.',
    bodyHi: 'नागरिक शिकायतें, व्यापार/MSME कर व लाइसेंस मामले, गोपनीय अपराध सूचनाएँ और न्यायालय ट्रैकिंग अलग-अलग कार्यप्रवाह पर चलते हैं।',
    targetHash: '#business'
  },
  {
    titleEn: '3. Public Works, GPS Ground Reality, Polls & Jan Sunwai Slots',
    titleHi: '3. सार्वजनिक कार्य, GPS स्थल सत्यापन, सर्वेक्षण व जन सुनवाई',
    bodyEn: 'Inspect contractor financial records, submit GPS-verified site photos/videos, vote on area polls, and book department Jan Sunwai date & time slots without double-booking.',
    bodyHi: 'ठेकेदारों के कार्य विवरण देखें, GPS फोटो/वीडियो सत्यापन दें, मतदान करें और जन सुनवाई स्लॉट बुक करें।',
    targetHash: '#polls'
  },
  {
    titleEn: '4. Official Financial Disclosures & Emergency 112 / 108',
    titleHi: '4. अधिकारी संपत्ति घोषणा व आपातकालीन 112 / 108',
    bodyEn: 'Audit declared officer assets/financials, submit documented tips in Confidence, or launch native 112/108 emergency diallers directly.',
    bodyHi: 'अधिकारियों के घोषित वित्तीय विवरण जाँचें, साक्ष्य सहित सूचना दें या 112/108 पर सीधे कॉल करें।',
    targetHash: '#emergency'
  }
];

export function TourOverlay({
  open,
  mode,
  roleCode,
  locale,
  onClose,
  onNavigate
}: {
  open: boolean;
  mode: 'console' | 'citizen';
  roleCode?: string;
  locale: Locale;
  onClose: () => void;
  onNavigate?: (hash: string) => void;
}) {
  const [stepIdx, setStepIdx] = useState(0);
  if (!open) return null;

  const steps: TourStep[] =
    mode === 'citizen'
      ? CITIZEN_TOUR_STEPS
      : (CONSOLE_STEPS_BY_ROLE[roleCode === 'SUPER_ADMIN' ? 'SUPER_ADMIN' : roleCode?.includes('OFFICER') || roleCode === 'SUPERVISOR' || roleCode === 'DISTRICT_COLLECTOR' ? 'OFFICER' : 'DEFAULT'] ?? CONSOLE_STEPS_BY_ROLE.DEFAULT) ?? CITIZEN_TOUR_STEPS;

  const safeIdx = Math.min(stepIdx, steps.length - 1);
  const current = steps[safeIdx]!;
  const isLast = safeIdx >= steps.length - 1;

  return (
    <div className="tour-backdrop" role="dialog" aria-modal="true" aria-label="Interactive Guided Tour" data-testid="guided-tour-modal">
      <div className="tour-card">
        <div className="spread">
          <span className="tour-step-pill">
            {locale === 'hi' ? `चरण ${safeIdx + 1} / ${steps.length}` : `Step ${safeIdx + 1} of ${steps.length}`}
            {roleCode ? ` · ${roleCode}` : ''}
          </span>
          <button type="button" className="secondary small" onClick={onClose}>
            {locale === 'hi' ? 'टूर बंद करें' : 'Close Tour'}
          </button>
        </div>
        <h3>{locale === 'hi' ? current.titleHi : current.titleEn}</h3>
        <p className="small">{locale === 'hi' ? current.bodyHi : current.bodyEn}</p>
        <div className="spread">
          <div className="row">
            {current.targetHash && (
              <button
                type="button"
                className="secondary small"
                onClick={() => {
                  if (onNavigate) onNavigate(current.targetHash!);
                  else window.location.hash = current.targetHash!;
                }}
              >
                {locale === 'hi' ? 'इस अनुभाग पर जाएँ →' : 'Open Section →'}
              </button>
            )}
          </div>
          <div className="row">
            {safeIdx > 0 && (
              <button type="button" className="secondary small" onClick={() => setStepIdx(safeIdx - 1)}>
                {locale === 'hi' ? 'पिछला' : 'Previous'}
              </button>
            )}
            {!isLast ? (
              <button type="button" onClick={() => setStepIdx(safeIdx + 1)}>
                {locale === 'hi' ? 'अगला' : 'Next Step'}
              </button>
            ) : (
              <button type="button" onClick={() => { setStepIdx(0); onClose(); }}>
                {locale === 'hi' ? 'समाप्त करें' : 'Finish Tour'}
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
