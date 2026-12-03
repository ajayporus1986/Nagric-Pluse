/**
 * The AI features the gateway offers. Each is a narrow, fixed task with its own
 * instructions; callers never send free-form prompts, so a model cannot be
 * turned into a general chatbot or told to ignore its instructions.
 */
export interface AiFeature {
  code: string;
  module: string;
  name: { en: string; hi: string };
  input: 'TEXT' | 'GRIEVANCE' | 'STATS' | 'AUDIO';
  /** Model classes that may serve it. */
  classes: ReadonlyArray<'LLM' | 'SLM' | 'ASR'>;
  instruction: string;
}

export const AI_FEATURES: ReadonlyArray<AiFeature> = [
  {
    code: 'case.summarise', module: 'case', input: 'GRIEVANCE', classes: ['LLM', 'SLM'],
    name: { en: 'Summarise a complaint for the officer', hi: 'अधिकारी के लिए शिकायत का सार' },
    instruction: 'Summarise this citizen complaint for a government officer in at most 3 short sentences: the problem, the place, and how long it has gone on. Do not add facts. Do not name anyone.'
  },
  {
    code: 'intake.classify', module: 'intake', input: 'TEXT', classes: ['LLM', 'SLM'],
    name: { en: 'Suggest the complaint category', hi: 'शिकायत की श्रेणी सुझाएँ' },
    instruction: 'Pick the single best category for this civic complaint from: WATER, SEWERAGE, ROADS, STREETLIGHT, SANITATION, ELECTRICITY, HEALTH, EDUCATION, POLICE, REVENUE, OTHER. Reply with the category word only.'
  },
  {
    code: 'citizen.translate', module: 'citizen', input: 'TEXT', classes: ['LLM', 'SLM'],
    name: { en: 'Translate between Hindi and English', hi: 'हिंदी और अंग्रेज़ी के बीच अनुवाद' },
    instruction: 'Translate the text into the target language. Keep it plain. Reply with the translation only.'
  },
  {
    code: 'dashboard.narrate', module: 'accountability', input: 'STATS', classes: ['LLM', 'SLM'],
    name: { en: 'Explain a dashboard in plain words', hi: 'डैशबोर्ड को सरल शब्दों में समझाएँ' },
    instruction: 'You are given aggregate complaint statistics for an area as JSON. In at most 4 sentences, say what stands out: the biggest backlog, the worst delay, and any sharp change. Use only the numbers given.'
  },
  {
    code: 'voice.transcribe', module: 'intake', input: 'AUDIO', classes: ['ASR'],
    name: { en: 'Turn a voice note into text', hi: 'वॉइस नोट को पाठ में बदलें' },
    instruction: 'Transcribe the speech.'
  },
  {
    code: 'voice.conversation', module: 'ai', input: 'TEXT', classes: ['SLM', 'LLM'],
    name: { en: 'Conversational speech intake & follow-up Q&A', hi: 'संवाद-आधारित वॉइस आवेदन एवं अनुवर्ती प्रश्न' },
    instruction: 'Extract structured civic intake fields from the citizen speech turn and ask one concise clarifying follow-up question in the caller language for any missing field. Respond strictly with valid JSON: {"assistantReply":"...","questionToAsk":"..."}.'
  },
  {
    code: 'triage.route', module: 'case', input: 'TEXT', classes: ['SLM', 'LLM'],
    name: { en: 'Department routing & urgency triage', hi: 'विभाग रूटिंग और तात्कालिकता निर्धारण' },
    instruction: 'Identify the responsible government department/ministry, civic category, and urgency (LOW, NORMAL, HIGH, IMMEDIATE) in 2 concise sentences without naming individuals.'
  },
  {
    code: 'work.audit_summary', module: 'works', input: 'TEXT', classes: ['SLM', 'LLM'],
    name: { en: 'Public works & financial audit synthesis', hi: 'लोक निर्माण व वित्तीय ऑडिट सार' },
    instruction: 'Synthesise verified contract milestones, GPS ground-audit findings, and declared vs flagged financial ratios into a neutral 3-sentence oversight note.'
  },
  {
    code: 'legal.aid_assist', module: 'judiciary', input: 'TEXT', classes: ['LLM', 'SLM'],
    name: { en: 'Legal aid, BNS section & Lok Adalat guidance', hi: 'विधिक सहायता, BNS धारा एवं लोक अदालत मार्गदर्शन' },
    instruction: 'Identify the closest DLSA legal aid path or BNS 2023 chapter/section and summarize citizen documentation needed, neutrally stating a panel advocate makes legal decisions.'
  }
];

export const AI_FEATURE_CODES: string[] = AI_FEATURES.map((f) => f.code);
export const aiFeature = (code: string): AiFeature | undefined => AI_FEATURES.find((f) => f.code === code);
