/**
 * Conversational Speech-First Workflow Assistant Engine:
 *   Processes natural spoken/typed turns from citizens and businesses across ALL
 *   workflows (`GRIEVANCE`, `BUSINESS_CASE`, `CRIME_REPORT`, `JUDICIARY_REQUEST`,
 *   `HEARING_REQUEST`, `COMMUNITY_POLL`, `GROUND_AUDIT`), extracts structured
 *   slots, optionally refines questions using an active local SLM/LLM bound to
 *   `voice.conversation`, tracks missing fields, asks targeted follow-up questions
 *   like a live conversation, and builds ready-to-submit application payloads.
 */
import type { Locale } from '@np/shared';
import { scrubPersonalData } from '../intake/scrub.js';

export type VoiceWorkflow =
  | 'AUTO'
  | 'GRIEVANCE'
  | 'BUSINESS_CASE'
  | 'CRIME_REPORT'
  | 'JUDICIARY_REQUEST'
  | 'HEARING_REQUEST'
  | 'COMMUNITY_POLL'
  | 'GROUND_AUDIT';

export interface VoiceCapturedState {
  subject?: string;
  description?: string;
  departmentName?: string;
  category?: string;
  pinCode?: string;
  addressLine?: string;
  urgency?: string;
  disclosureMode?: 'ANONYMOUS' | 'SEMI_ANONYMOUS' | 'FULL_DETAILS';
  bnsChapter?: string;
  bnsSection?: string;
  targetDepartment?: string;
  enterpriseName?: string;
  enterpriseType?: 'MICRO' | 'SMALL' | 'MEDIUM' | 'TRADER' | 'STARTUP';
  financialImpactInr?: number;
  requestType?: string;
  caseCnrNumber?: string;
  proposedPlace?: string;
  preferredWindow?: string;
  pollOptions?: string[];
  verdict?: 'REAL' | 'GHOST' | 'SUBSTANDARD' | 'INCOMPLETE';
  gpsLat?: number;
  gpsLng?: number;
}

export interface ConversationStepResult {
  workflow: Exclude<VoiceWorkflow, 'AUTO'>;
  captured: VoiceCapturedState;
  missingFields: string[];
  completionPct: number;
  readyToSubmit: boolean;
  assistantReply: string;
  questionToAsk: string;
  quickReplies: string[];
}

/** Detects which application workflow a citizen's speech turn describes when workflow is AUTO. */
export function detectWorkflow(text: string): Exclude<VoiceWorkflow, 'AUTO'> {
  const s = text.toLowerCase();
  if (/\b(gst|msme|udyam|factory|license|noc|msefc|delayed payment|customs|trade)\b|व्यापार|एमएसएमई|लाइसेंस|जीएसटी/i.test(s)) {
    return 'BUSINESS_CASE';
  }
  if (/\b(crime|bribe|narcotics|cyber|extortion|bns|theft|assault|threat|corruption tip)\b|अपराध|रिश्वत|साइबर|चोरी|धमकी|नशा/i.test(s)) {
    return 'CRIME_REPORT';
  }
  if (/\b(court|legal aid|lok adalat|bail|dlsa|ecourt|certified copy|lawyer)\b|न्यायालय|अदालत|लोक अदालत|वकील|कानूनी/i.test(s)) {
    return 'JUDICIARY_REQUEST';
  }
  if (/\b(jan sunwai|public hearing|hearing request)\b|जन सुनवाई|जनसुनवाई/i.test(s)) {
    return 'HEARING_REQUEST';
  }
  if (/\b(poll|survey|vote|opinion|community vote)\b|सर्वेक्षण|मतदान|पोल/i.test(s)) {
    return 'COMMUNITY_POLL';
  }
  if (/\b(ground|ghost work|substandard|road construction|inspection|verify work)\b|जमीनी जांच|ज़मीनी|ठेकेदार|घटिया निर्माण/i.test(s)) {
    return 'GROUND_AUDIT';
  }
  return 'GRIEVANCE';
}

/** Extracts domain entities, PIN codes, currency impacts, departments, and categories from speech text. */
export function extractSlotsFromSpeech(
  rawText: string,
  workflow: Exclude<VoiceWorkflow, 'AUTO'>,
  prior: VoiceCapturedState
): VoiceCapturedState {
  const clean = scrubPersonalData(rawText).scrubbed.replace(/\s+/g, ' ').trim();
  const next: VoiceCapturedState = { ...prior };

  // Concatenate multi-turn narrative into description cleanly
  if (clean && !['yes', 'no', 'confirm', 'हाँ', 'नहीं'].includes(clean.toLowerCase())) {
    if (!next.description) next.description = clean;
    else if (!next.description.toLowerCase().includes(clean.toLowerCase())) {
      next.description = `${next.description}\n${clean}`.slice(0, 4000);
    }
  }

  // Derive concise subject from first meaningful phrase if absent
  if (!next.subject && clean.length >= 6) {
    const firstSentence = clean.split(/[.!?।\n]/)[0]?.trim() || clean;
    next.subject = firstSentence.slice(0, 120);
  }

  // Indian 6-digit PIN code detection
  const pinMatch = clean.match(/\b([1-9][0-9]{5})\b/);
  if (pinMatch) next.pinCode = pinMatch[1];

  // Financial impact in INR (supports digits, lakh/crore hints)
  const lakhMatch = clean.match(/\b(\d+(?:\.\d+)?)\s*(?:lakh|lac|लाख)\b/i);
  const inrMatch = clean.match(/(?:rs\.?|inr|₹)\s*([0-9,]{3,12})/i);
  if (lakhMatch) next.financialImpactInr = Math.round(Number(lakhMatch[1]) * 100000);
  else if (inrMatch) next.financialImpactInr = Number(inrMatch[1]!.replace(/,/g, ''));

  // Department & civic category cues
  const deptRules: ReadonlyArray<[RegExp, string, string]> = [
    [/\b(water|tap|pipeline|jal nigam|supply)\b|पानी|पेयजल|नल|जल निगम/i, 'Jal Nigam & Municipal Water Supply', 'WATER'],
    [/\b(road|pothole|pwd|culvert|drain|bridge)\b|सड़क|गड्ढ|पीडब्ल्यूडी|नाला/i, 'Public Works Department (PWD)', 'ROADS'],
    [/\b(electricity|power|transformer|street ?light|discom)\b|बिजली|ट्रांसफार्मर|स्ट्रीट/i, 'Electricity & Streetlight Utility', 'ELECTRICITY'],
    [/\b(garbage|waste|drainage|municipal|ulb|sanitation|trade license)\b|कचरा|सफाई|नगर पालिका|नगर निगम/i, 'Municipal Corporation / ULB', 'SANITATION'],
    [/\b(gst|tax|income tax|cbdt|revenue|mutation|land|tehsil)\b|जीएसटी|कर|राजस्व|तहसील|जमीन/i, 'Tax, Revenue & Commercial Taxes Dept', 'TAX_GST'],
    [/\b(police|cyber|bribe|acb|vigilance|narcotics)\b|पुलिस|साइबर|रिश्वत|सतर्कता/i, 'Police & Vigilance Department', 'POLICE'],
    [/\b(health|hospital|doctor|ambulance|medicine)\b|अस्पताल|डॉक्टर|दवा/i, 'Medical, Health & Family Welfare', 'HEALTH'],
    [/\b(school|education|teacher|scholarship)\b|स्कूल|शिक्षा|छात्रवृत्ति/i, 'School & Higher Education Dept', 'EDUCATION']
  ];
  for (const [re, dept, cat] of deptRules) {
    if (re.test(clean)) {
      next.departmentName ??= dept;
      next.category ??= cat;
      break;
    }
  }

  // Workflow-specific structured slots
  if (workflow === 'BUSINESS_CASE') {
    if (!next.enterpriseName) {
      const m = clean.match(/\b(?:for|firm|company|unit|enterprise|traders|industries|msme)\s+([A-Z][A-Za-z0-9 &\-.]{2,45})/i);
      if (m?.[1]) next.enterpriseName = m[1].trim();
    }
    if (!next.enterpriseType) {
      if (/\bmicro\b|सूक्ष्म/i.test(clean)) next.enterpriseType = 'MICRO';
      else if (/\bsmall\b|लघु/i.test(clean)) next.enterpriseType = 'SMALL';
      else if (/\bmedium\b|मध्यम/i.test(clean)) next.enterpriseType = 'MEDIUM';
      else if (/\bstartup\b|स्टार्टअप/i.test(clean)) next.enterpriseType = 'STARTUP';
      else if (/\btrader|shop|vendor\b|व्यापारी|दुकान/i.test(clean)) next.enterpriseType = 'TRADER';
    }
    if (!next.category || !['TAX_GST', 'FIRE_NOC', 'POLLUTION_PCB', 'DELAYED_PAYMENT_MSEFC', 'MUNICIPAL_LICENSE', 'ELECTRICITY_LOAD'].includes(next.category)) {
      if (/\b(gst|tax|refund)\b|जीएसटी/i.test(clean)) next.category = 'TAX_GST';
      else if (/\bfire|noc\b/i.test(clean)) next.category = 'FIRE_NOC';
      else if (/\bpollution|pcb|cte\b/i.test(clean)) next.category = 'POLLUTION_PCB';
      else if (/\bpayment|msefc|overdue\b|भुगतान/i.test(clean)) next.category = 'DELAYED_PAYMENT_MSEFC';
      else if (/\bpower|feeder|electricity\b/i.test(clean)) next.category = 'ELECTRICITY_LOAD';
    }
  } else if (workflow === 'CRIME_REPORT') {
    if (!next.disclosureMode) {
      if (/\b(semi)\b|अर्ध/i.test(clean)) next.disclosureMode = 'SEMI_ANONYMOUS';
      else if (/\b(full details|my name|with name)\b|नाम सहित/i.test(clean)) next.disclosureMode = 'FULL_DETAILS';
      else if (/\b(anonymous|secret|hide identity)\b|गुप्त/i.test(clean)) next.disclosureMode = 'ANONYMOUS';
    }
    if (!next.targetDepartment) {
      if (/\bcyber|phishing|otp|upi\b|साइबर/i.test(clean)) next.targetDepartment = 'CYBER_CELL_1930';
      else if (/\bbribe|acb|vigilance|corruption\b|रिश्वत/i.test(clean)) next.targetDepartment = 'ACB_VIGILANCE';
      else if (/\bdrug|narcotics|ncb\b|नशा/i.test(clean)) next.targetDepartment = 'NARCOTICS_NCB';
      else if (/\bpolice|theft|assault\b|पुलिस/i.test(clean)) next.targetDepartment = 'STATE_POLICE';
    }
    if (!next.bnsChapter) {
      if (next.targetDepartment === 'CYBER_CELL_1930') {
        next.bnsChapter = 'SPECIAL_ACTS_CYBER_NDPS';
        next.bnsSection = 'IT Act 66C/66D + BNS 318';
      } else if (next.targetDepartment === 'ACB_VIGILANCE') {
        next.bnsChapter = 'PUBLIC_SERVANTS_OFFENCES';
        next.bnsSection = 'PC Act s.7 + BNS 198-205';
      } else if (next.targetDepartment === 'STATE_POLICE') {
        next.bnsChapter = 'PROPERTY_THEFT_FRAUD';
        next.bnsSection = 'BNS 303-324';
      }
    }
    if (!next.urgency) {
      if (/\b(immediate|now|danger|threat|ongoing|attack)\b|तुरंत|खतरा|अभी/i.test(clean)) next.urgency = 'IMMEDIATE_THREAT';
      else if (/\b(high|urgent|serious)\b|गंभीर/i.test(clean)) next.urgency = 'HIGH';
    }
  } else if (workflow === 'JUDICIARY_REQUEST') {
    const cnrMatch = clean.match(/\b([A-Z]{4}[0-9]{8,14})\b/);
    if (cnrMatch) next.caseCnrNumber = cnrMatch[1];
    if (!next.requestType) {
      if (/\blok adalat|settlement|compromise\b|लोक अदालत/i.test(clean)) next.requestType = 'LOK_ADALAT_REFERRAL';
      else if (/\bcopy|certified|order copy\b|नकल/i.test(clean)) next.requestType = 'CERTIFIED_COPY_DELAY';
      else if (/\becourt|filing|efiling\b/i.test(clean)) next.requestType = 'ECOURTS_FILING_HELP';
      else if (/\bvictim|compensation\b/i.test(clean)) next.requestType = 'VICTIM_COMPENSATION_BNS';
      else if (/\b(free legal|dlsa|lawyer|legal aid)\b|वकील|विधिक सहायता/i.test(clean)) next.requestType = 'FREE_LEGAL_AID_DLSA';
    }
  } else if (workflow === 'GROUND_AUDIT') {
    if (!next.verdict) {
      if (/\bghost|missing|nothing built|fake\b|फर्जी|कुछ नहीं बना/i.test(clean)) next.verdict = 'GHOST';
      else if (/\bsubstandard|poor|crumbling|bad quality\b|घटिया/i.test(clean)) next.verdict = 'SUBSTANDARD';
      else if (/\bincomplete|half|pending\b|अधूरा/i.test(clean)) next.verdict = 'INCOMPLETE';
      else if (/\breal|verified|built|completed\b|सही|पूरा बना/i.test(clean)) next.verdict = 'REAL';
    }
  } else if (workflow === 'COMMUNITY_POLL') {
    const optsMatch = clean.match(/(?:options?|between|choices?)[:\s]+(.+)$/i);
    if (optsMatch?.[1]) {
      const splitOpts = optsMatch[1].split(/[,/|]|\bor\b|या/i).map((x) => x.trim()).filter((x) => x.length >= 2);
      if (splitOpts.length >= 2) next.pollOptions = splitOpts.slice(0, 6);
    }
  }

  return next;
}

/** Evaluates missing required fields per workflow and produces the next conversational follow-up question. */
export function buildConversationalStep(
  workflow: Exclude<VoiceWorkflow, 'AUTO'>,
  captured: VoiceCapturedState,
  locale: Locale
): ConversationStepResult {
  const hi = locale === 'hi';
  const hasGpsOrPin = Boolean((captured.gpsLat && captured.gpsLng) || captured.pinCode || captured.addressLine);

  const checks: Array<{ field: string; ok: boolean; qEn: string; qHi: string; quick: string[] }> = [];

  if (workflow === 'GRIEVANCE') {
    checks.push(
      {
        field: 'description',
        ok: Boolean(captured.description && captured.description.length >= 12),
        qEn: 'What exact civic problem occurred, and since when has it been happening?',
        qHi: 'कृपया बताएं कि नागरिक समस्या क्या है और यह कब से हो रही है?',
        quick: hi ? ['नल में गंदा पानी आ रहा है', 'सड़क पर बड़े गड्ढे हैं', 'स्ट्रीटलाइट 7 दिन से बंद है'] : ['Dirty water supply issue', 'Road potholes need repair', 'Streetlights broken for 7 days']
      },
      {
        field: 'departmentName',
        ok: Boolean(captured.departmentName),
        qEn: 'Which department or authority handles this (e.g., Municipal ULB, Water Supply, PWD Roads, Electricity, or Revenue)?',
        qHi: 'यह समस्या किस विभाग या निकाय से संबंधित है (जैसे नगर निगम, जल विभाग, पीडब्ल्यूडी, बिजली या राजस्व)?',
        quick: ['Jal Nigam / Water Supply', 'Municipal Corporation / ULB', 'Public Works (PWD)', 'Electricity Utility']
      },
      {
        field: 'location',
        ok: hasGpsOrPin,
        qEn: 'Please tap Use GPS or tell me the PIN code / ward / street locality where this occurred.',
        qHi: 'कृपया GPS बटन दबाएं या स्थान का पिन कोड / वार्ड / मोहल्ला बताएं।',
        quick: ['PIN 201306', 'PIN 203207', 'PIN 110001']
      }
    );
  } else if (workflow === 'BUSINESS_CASE') {
    checks.push(
      {
        field: 'enterpriseName',
        ok: Boolean(captured.enterpriseName),
        qEn: 'What is the name and type of your enterprise or MSME unit (Micro, Small, Medium, Trader, or Startup)?',
        qHi: 'आपके उद्यम या MSME इकाई का नाम और प्रकार क्या है (सूक्ष्म, लघु, मध्यम, व्यापारी या स्टार्टअप)?',
        quick: ['Micro MSME Manufacturing Unit', 'Small Retail Trader', 'Tech Startup Pvt Ltd']
      },
      {
        field: 'category',
        ok: Boolean(captured.category),
        qEn: 'Which regulatory hurdle is it — GST/Tax Refund, Fire NOC, Pollution Consent (PCB), Municipal Trade License, or MSEFC Delayed Payment?',
        qHi: 'यह किस प्रकार की व्यावसायिक समस्या है — GST/कर, फायर NOC, प्रदूषण (PCB), ट्रेड लाइसेंस या MSEFC बकाया भुगतान?',
        quick: ['TAX_GST', 'FIRE_NOC', 'POLLUTION_PCB', 'DELAYED_PAYMENT_MSEFC']
      },
      {
        field: 'location',
        ok: hasGpsOrPin,
        qEn: 'What is the PIN code or industrial area / market location of your unit?',
        qHi: 'आपकी व्यावसायिक इकाई का पिन कोड या औद्योगिक क्षेत्र/बाज़ार कहाँ है?',
        quick: ['PIN 201306', 'PIN 201301', 'PIN 400001']
      }
    );
  } else if (workflow === 'CRIME_REPORT') {
    checks.push(
      {
        field: 'disclosureMode',
        ok: Boolean(captured.disclosureMode),
        qEn: 'How should your identity be handled — Fully Anonymous, Semi-Anonymous (alias only), or Full Details?',
        qHi: 'आपकी पहचान कैसे रखी जाए — पूर्णतः गुप्त (Anonymous), अर्ध-गुप्त, या पूर्ण विवरण सहित?',
        quick: ['ANONYMOUS', 'SEMI_ANONYMOUS', 'FULL_DETAILS']
      },
      {
        field: 'targetDepartment',
        ok: Boolean(captured.targetDepartment),
        qEn: 'Which enforcement unit should receive this BNS tip — Cyber Cell 1930, Anti-Corruption Bureau (ACB), Narcotics NCB, or State Police?',
        qHi: 'यह BNS सूचना किस विभाग को भेजें — साइबर सेल 1930, भ्रष्टाचार निरोधक ब्यूरो (ACB), नारकोटिक्स NCB, या पुलिस?',
        quick: ['CYBER_CELL_1930', 'ACB_VIGILANCE', 'NARCOTICS_NCB', 'STATE_POLICE']
      },
      {
        field: 'description',
        ok: Boolean(captured.description && captured.description.length >= 15),
        qEn: 'Describe what happened, approximate date/place, and any vehicle, account, or URL clue without naming innocent bystanders.',
        qHi: 'क्या घटना हुई, संभावित समय/स्थान और कोई संदिग्ध विवरण बताएं।',
        quick: []
      }
    );
  } else if (workflow === 'JUDICIARY_REQUEST') {
    checks.push(
      {
        field: 'requestType',
        ok: Boolean(captured.requestType),
        qEn: 'What judicial support do you need — Free Legal Aid (DLSA), Lok Adalat settlement, Certified Copy Delay, or e-Courts Filing Help?',
        qHi: 'आपको कौन सी न्यायिक सहायता चाहिए — निःशुल्क विधिक सहायता (DLSA), लोक अदालत, प्रमाणित प्रति विलंब, या ई-कोर्ट सहायता?',
        quick: ['FREE_LEGAL_AID_DLSA', 'LOK_ADALAT_REFERRAL', 'CERTIFIED_COPY_DELAY', 'ECOURTS_FILING_HELP']
      },
      {
        field: 'description',
        ok: Boolean(captured.description && captured.description.length >= 12),
        qEn: 'Share the brief background and your Case CNR number if already filed in court.',
        qHi: 'कृपया संक्षिप्त विवरण और यदि उपलब्ध हो तो केस CNR नंबर बताएं।',
        quick: ['Pre-litigation matter (No CNR yet)']
      }
    );
  } else if (workflow === 'HEARING_REQUEST') {
    checks.push(
      {
        field: 'departmentName',
        ok: Boolean(captured.departmentName),
        qEn: 'Which specific Government Department or Ministry should hold this Jan Sunwai hearing?',
        qHi: 'यह जन सुनवाई किस विशिष्ट विभाग या मंत्रालय के साथ आयोजित करने का अनुरोध है?',
        quick: ['Jal Nigam & Water Supply', 'Public Works (PWD)', 'Electricity Utility', 'Municipal Corporation']
      },
      {
        field: 'description',
        ok: Boolean(captured.description && captured.description.length >= 12),
        qEn: 'What local issue should the officers listen to at the Jan Sunwai, and what public place/date window works best?',
        qHi: 'जन सुनवाई में अधिकारियों को किस समस्या पर ध्यान देना चाहिए और कौन सा स्थान/समय उपयुक्त रहेगा?',
        quick: ['Saturday 11:00 AM at Panchayat/Ward Hall']
      }
    );
  } else if (workflow === 'COMMUNITY_POLL') {
    checks.push(
      {
        field: 'subject',
        ok: Boolean(captured.subject && captured.subject.length >= 8),
        qEn: 'What civic question should citizens in your ward/district vote on?',
        qHi: 'आपके वार्ड या क्षेत्र के नागरिक किस विषय पर मतदान करें?',
        quick: ['Priority work for Ward Development Fund', 'Morning vs Evening water supply slot']
      },
      {
        field: 'pollOptions',
        ok: Boolean(captured.pollOptions && captured.pollOptions.length >= 2),
        qEn: 'Tell me at least two voting choices (for example: Options: Solar street lights, Covered drains, Footpath).',
        qHi: 'कम से कम दो मतदान विकल्प बताएं (उदाहरण: सोलर स्ट्रीट लाइट, ढकी हुई नाली)।',
        quick: ['Options: Solar street lights, Covered drains', 'Options: Yes - Approve, No - Revise']
      }
    );
  } else {
    // GROUND_AUDIT
    checks.push(
      {
        field: 'verdict',
        ok: Boolean(captured.verdict),
        qEn: 'What is your field inspection verdict for this public work — REAL, SUBSTANDARD, INCOMPLETE, or GHOST?',
        qHi: 'इस सार्वजनिक कार्य की ज़मीनी स्थिति क्या है — REAL (सही), SUBSTANDARD (घटिया), INCOMPLETE (अधूरा), या GHOST (अस्तित्वहीन)?',
        quick: ['REAL', 'SUBSTANDARD', 'INCOMPLETE', 'GHOST']
      },
      {
        field: 'gps',
        ok: Boolean(captured.gpsLat && captured.gpsLng),
        qEn: 'Ground reporting strictly requires a live GPS lock at the site. Please enable GPS now.',
        qHi: 'फर्जीवाड़ा रोकने के लिए ज़मीनी रिपोर्ट में साइट का लाइव GPS लोकेशन अनिवार्य है। कृपया GPS लॉक करें।',
        quick: []
      }
    );
  }

  const missing = checks.filter((c) => !c.ok);
  const doneCount = checks.length - missing.length;
  const completionPct = checks.length === 0 ? 100 : Math.round((doneCount / checks.length) * 100);
  const firstMissing = missing[0];

  const questionToAsk = firstMissing
    ? hi
      ? firstMissing.qHi
      : firstMissing.qEn
    : hi
      ? 'सभी आवश्यक जानकारी एकत्र हो गई है! कृपया विवरण जांचें और "फॉर्म में भरें / सबमिट करें" दबाएं।'
      : 'All key details are captured! Please review the structured fields below and click Apply to Form or Submit Now.';

  const workflowLabels: Record<Exclude<VoiceWorkflow, 'AUTO'>, { en: string; hi: string }> = {
    GRIEVANCE: { en: 'Citizen Complaint', hi: 'नागरिक शिकायत' },
    BUSINESS_CASE: { en: 'Business & MSME Case', hi: 'व्यापार एवं MSME प्रकरण' },
    CRIME_REPORT: { en: 'BNS 2023 Crime Report', hi: 'BNS अपराध सूचना' },
    JUDICIARY_REQUEST: { en: 'Judiciary & Legal Aid', hi: 'न्यायपालिका एवं विधिक सहायता' },
    HEARING_REQUEST: { en: 'Jan Sunwai Request', hi: 'जन सुनवाई अनुरोध' },
    COMMUNITY_POLL: { en: 'Community Poll', hi: 'सामुदायिक सर्वेक्षण' },
    GROUND_AUDIT: { en: 'GPS Ground Audit', hi: 'GPS ज़मीनी सत्यापन' }
  };

  const wfLabel = hi ? workflowLabels[workflow].hi : workflowLabels[workflow].en;
  const assistantReply = firstMissing
    ? hi
      ? `[${wfLabel} • ${completionPct}% पूर्ण] समझ लिया गया। ${questionToAsk}`
      : `[${wfLabel} • ${completionPct}% complete] Got it. ${questionToAsk}`
    : hi
      ? `[${wfLabel} • 100% तैयार] ${questionToAsk}`
      : `[${wfLabel} • 100% ready] ${questionToAsk}`;

  return {
    workflow,
    captured,
    missingFields: missing.map((m) => m.field),
    completionPct,
    readyToSubmit: missing.length === 0,
    assistantReply,
    questionToAsk,
    quickReplies: firstMissing?.quick ?? []
  };
}
