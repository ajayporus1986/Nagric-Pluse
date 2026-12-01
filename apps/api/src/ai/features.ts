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
  }
];

export const AI_FEATURE_CODES: string[] = AI_FEATURES.map((f) => f.code);
export const aiFeature = (code: string): AiFeature | undefined => AI_FEATURES.find((f) => f.code === code);
