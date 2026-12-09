/**
 * Error-code catalogue for the whole platform.
 *
 * Every failure the API or worker can report has one stable code of the form
 * NP-<AREA>-<NNNN>. The same code appears in:
 *   - the API response body ({ error: { code, message } }),
 *   - the server log line (field `errCode`), and
 *   - the admin console, which shows it to the user so support can search the logs.
 *
 * Rules:
 *   - Codes are never reused or renumbered once released; retire them instead.
 *   - Messages shown to users never contain internal detail (stack traces, SQL, ids
 *     of other people). Internal detail goes to the log only.
 *   - `level` is the log level used when the error is raised. Expected user errors
 *     (wrong password, validation) are `info`/`warn`; faults are `error`.
 *
 * docs/error-codes.md is generated from this file.
 */

/** Log level used when an error with this code is logged. */
export type ErrorLevel = 'info' | 'warn' | 'error' | 'fatal';

/** One entry of the catalogue. */
export interface ErrorSpec {
  /** HTTP status returned to the client. */
  http: number;
  /** Log level for this failure. */
  level: ErrorLevel;
  /** User-facing message in English. */
  en: string;
  /** User-facing message in Hindi. */
  hi: string;
}

// The catalogue. Grouped by area; numbers increase within each area.
export const ERRORS = {
  // ---- Configuration and startup (CFG) ------------------------------------
  'NP-CFG-0001': { http: 500, level: 'fatal', en: 'Server configuration is invalid.', hi: 'सर्वर कॉन्फ़िगरेशन अमान्य है।' },
  'NP-CFG-0002': { http: 500, level: 'fatal', en: 'Encryption keys are missing or invalid.', hi: 'एन्क्रिप्शन कुंजियाँ अनुपलब्ध या अमान्य हैं।' },
  'NP-CFG-0003': { http: 500, level: 'fatal', en: 'Module manifests failed validation.', hi: 'मॉड्यूल मैनिफ़ेस्ट सत्यापन विफल रहा।' },
  'NP-CFG-0004': { http: 500, level: 'fatal', en: 'A route was registered without an access declaration.', hi: 'एक रूट बिना पहुँच घोषणा के पंजीकृत हुआ।' },

  // ---- Database (DB) -------------------------------------------------------
  'NP-DB-0001': { http: 503, level: 'error', en: 'The database is unavailable. Please try again shortly.', hi: 'डेटाबेस उपलब्ध नहीं है। कृपया थोड़ी देर बाद प्रयास करें।' },
  'NP-DB-0002': { http: 503, level: 'error', en: 'The request took too long. Please try again.', hi: 'अनुरोध में बहुत समय लगा। कृपया पुनः प्रयास करें।' },
  'NP-DB-0003': { http: 409, level: 'warn', en: 'This record was changed by someone else. Reload and try again.', hi: 'यह रिकॉर्ड किसी और ने बदल दिया है। पुनः लोड करें।' },
  'NP-DB-0004': { http: 500, level: 'error', en: 'A data integrity rule was violated.', hi: 'डेटा अखंडता नियम का उल्लंघन हुआ।' },

  // ---- HTTP and validation (HTTP, VAL) -------------------------------------
  'NP-HTTP-0001': { http: 404, level: 'info', en: 'Not found.', hi: 'नहीं मिला।' },
  'NP-HTTP-0002': { http: 413, level: 'warn', en: 'The request is too large.', hi: 'अनुरोध बहुत बड़ा है।' },
  'NP-HTTP-0003': { http: 415, level: 'warn', en: 'Unsupported content type.', hi: 'असमर्थित सामग्री प्रकार।' },
  'NP-HTTP-0004': { http: 400, level: 'warn', en: 'The request could not be read.', hi: 'अनुरोध पढ़ा नहीं जा सका।' },
  'NP-VAL-0001': { http: 400, level: 'info', en: 'Some fields are invalid.', hi: 'कुछ फ़ील्ड अमान्य हैं।' },

  // ---- Authentication (AUTH) ----------------------------------------------
  'NP-AUTH-0001': { http: 401, level: 'info', en: 'Please sign in.', hi: 'कृपया साइन इन करें।' },
  'NP-AUTH-0002': { http: 401, level: 'warn', en: 'Username or password is incorrect.', hi: 'उपयोगकर्ता नाम या पासवर्ड गलत है।' },
  'NP-AUTH-0003': { http: 423, level: 'warn', en: 'This account is temporarily locked after repeated failed sign-ins.', hi: 'बार-बार असफल प्रयासों के कारण खाता अस्थायी रूप से बंद है।' },
  'NP-AUTH-0004': { http: 403, level: 'warn', en: 'This account is disabled.', hi: 'यह खाता निष्क्रिय है।' },
  'NP-AUTH-0005': { http: 403, level: 'info', en: 'You must change your password before continuing.', hi: 'आगे बढ़ने से पहले पासवर्ड बदलें।' },
  'NP-AUTH-0006': { http: 400, level: 'info', en: 'The new password does not meet the password rules.', hi: 'नया पासवर्ड नियमों के अनुरूप नहीं है।' },
  'NP-AUTH-0007': { http: 400, level: 'info', en: 'The current password is incorrect.', hi: 'वर्तमान पासवर्ड गलत है।' },

  // ---- Second factor (MFA) -------------------------------------------------
  'NP-MFA-0001': { http: 403, level: 'info', en: 'Second-factor verification is required.', hi: 'दूसरे चरण का सत्यापन आवश्यक है।' },
  'NP-MFA-0002': { http: 403, level: 'info', en: 'You must set up an authenticator app before continuing.', hi: 'आगे बढ़ने से पहले ऑथेंटिकेटर ऐप सेट करें।' },
  'NP-MFA-0003': { http: 401, level: 'warn', en: 'The verification code is incorrect or expired.', hi: 'सत्यापन कोड गलत या समाप्त है।' },
  'NP-MFA-0004': { http: 409, level: 'warn', en: 'An authenticator is already set up for this account.', hi: 'इस खाते के लिए ऑथेंटिकेटर पहले से सेट है।' },
  'NP-MFA-0005': { http: 409, level: 'warn', en: 'Start authenticator setup first.', hi: 'पहले ऑथेंटिकेटर सेटअप शुरू करें।' },

  // ---- Sessions and CSRF (SESS, CSRF) -------------------------------------
  'NP-SESS-0001': { http: 401, level: 'info', en: 'Your session has expired. Please sign in again.', hi: 'आपका सत्र समाप्त हो गया है। कृपया फिर से साइन इन करें।' },
  'NP-SESS-0002': { http: 401, level: 'warn', en: 'This session was signed out.', hi: 'यह सत्र साइन आउट कर दिया गया था।' },
  'NP-CSRF-0001': { http: 403, level: 'warn', en: 'Security token missing or invalid. Reload the page and try again.', hi: 'सुरक्षा टोकन अनुपलब्ध या अमान्य है। पृष्ठ पुनः लोड करें।' },
  'NP-CSRF-0002': { http: 403, level: 'warn', en: 'Request origin not allowed.', hi: 'अनुरोध का स्रोत अनुमत नहीं है।' },

  // ---- Rate limiting (RATE) -----------------------------------------------
  'NP-RATE-0001': { http: 429, level: 'warn', en: 'Too many attempts. Please wait and try again.', hi: 'बहुत अधिक प्रयास। कृपया प्रतीक्षा करें।' },
  'NP-RATE-0002': { http: 429, level: 'info', en: 'You have reached today\'s limit for this. You can do it again tomorrow.', hi: 'आप आज की सीमा तक पहुँच गए हैं। कल फिर से कर सकते हैं।' },

  // ---- Policy / Lego controls (POL) ---------------------------------------
  'NP-POL-0001': { http: 403, level: 'warn', en: 'You do not have permission for this action here.', hi: 'आपको यहाँ इस कार्य की अनुमति नहीं है।' },
  'NP-POL-0002': { http: 403, level: 'info', en: 'This feature is not active here.', hi: 'यह सुविधा यहाँ सक्रिय नहीं है।' },
  'NP-POL-0003': { http: 503, level: 'error', en: 'Access rules are temporarily unavailable.', hi: 'पहुँच नियम अस्थायी रूप से उपलब्ध नहीं हैं।' },

  // ---- Scope tree (SCOPE) --------------------------------------------------
  'NP-SCOPE-0001': { http: 404, level: 'info', en: 'This area is not in the jurisdiction list.', hi: 'यह क्षेत्र क्षेत्राधिकार सूची में नहीं है।' },
  'NP-SCOPE-0002': { http: 400, level: 'info', en: 'This role cannot be assigned at this level.', hi: 'यह भूमिका इस स्तर पर नहीं दी जा सकती।' },

  // ---- Change requests and quorum (CR) ------------------------------------
  'NP-CR-0001': { http: 404, level: 'info', en: 'Change request not found.', hi: 'परिवर्तन अनुरोध नहीं मिला।' },
  'NP-CR-0002': { http: 409, level: 'info', en: 'This change request is no longer open.', hi: 'यह परिवर्तन अनुरोध अब खुला नहीं है।' },
  'NP-CR-0003': { http: 409, level: 'warn', en: 'You have already voted on this change request.', hi: 'आप इस अनुरोध पर पहले ही मत दे चुके हैं।' },
  'NP-CR-0004': { http: 403, level: 'warn', en: 'You cannot approve a change that concerns your own account.', hi: 'आप अपने ही खाते से जुड़े परिवर्तन को अनुमोदित नहीं कर सकते।' },
  'NP-CR-0005': { http: 409, level: 'info', en: 'This change would not change anything.', hi: 'इस परिवर्तन से कुछ नहीं बदलेगा।' },
  'NP-CR-0006': { http: 400, level: 'info', en: 'This is a protected function and cannot be switched off.', hi: 'यह संरक्षित कार्य है, इसे बंद नहीं किया जा सकता।' },
  'NP-CR-0007': { http: 404, level: 'info', en: 'Unknown module or feature.', hi: 'अज्ञात मॉड्यूल या सुविधा।' },
  'NP-CR-0008': { http: 409, level: 'warn', en: 'Approved, but the change could no longer be applied. It has been rejected.', hi: 'अनुमोदित, किंतु परिवर्तन लागू नहीं हो सका; इसे अस्वीकृत किया गया।' },
  'NP-CR-0009': { http: 409, level: 'info', en: 'A similar change request is already open for this area.', hi: 'इस क्षेत्र के लिए समान परिवर्तन अनुरोध पहले से खुला है।' },

  // ---- Kill switch (KILL) --------------------------------------------------
  'NP-KILL-0001': { http: 400, level: 'warn', en: 'Protected modules cannot be emergency-stopped.', hi: 'संरक्षित मॉड्यूल को आपात रूप से रोका नहीं जा सकता।' },
  'NP-KILL-0002': { http: 409, level: 'info', en: 'An emergency stop is already active for this module here.', hi: 'इस मॉड्यूल पर आपात रोक पहले से सक्रिय है।' },
  'NP-KILL-0003': { http: 404, level: 'info', en: 'Emergency stop not found or already cleared.', hi: 'आपात रोक नहीं मिली या पहले ही हटा दी गई।' },

  // ---- Users (USER) --------------------------------------------------------
  'NP-USER-0001': { http: 409, level: 'info', en: 'This username is already taken.', hi: 'यह उपयोगकर्ता नाम पहले से लिया गया है।' },
  'NP-USER-0002': { http: 404, level: 'info', en: 'User not found.', hi: 'उपयोगकर्ता नहीं मिला।' },
  'NP-USER-0003': { http: 409, level: 'warn', en: 'This account holds an oversight role; disabling it needs a change request approved by a quorum.', hi: 'इस खाते के पास निगरानी भूमिका है; इसे निष्क्रिय करने के लिए कोरम-स्वीकृत परिवर्तन अनुरोध आवश्यक है।' },

  // ---- Registry: offices, posts, services (REG) ----------------------------
  'NP-REG-0001': { http: 404, level: 'info', en: 'Office not found.', hi: 'कार्यालय नहीं मिला।' },
  'NP-REG-0002': { http: 404, level: 'info', en: 'Post not found.', hi: 'पद नहीं मिला।' },
  'NP-REG-0003': { http: 404, level: 'info', en: 'Service not found.', hi: 'सेवा नहीं मिली।' },
  'NP-REG-0004': { http: 409, level: 'warn', en: 'This cannot be removed while other records still refer to it.', hi: 'इसे हटाया नहीं जा सकता क्योंकि अन्य रिकॉर्ड अभी भी इससे जुड़े हैं।' },
  'NP-REG-0005': { http: 409, level: 'info', en: 'This service code already exists here.', hi: 'यह सेवा कोड यहाँ पहले से मौजूद है।' },
  'NP-REG-0006': { http: 409, level: 'info', en: 'This post already has a current holder. End that assignment first.', hi: 'इस पद पर पहले से कोई पदधारी है। पहले उसकी नियुक्ति समाप्त करें।' },

  // ---- Jurisdiction classification (CLASS) ---------------------------------
  'NP-CLASS-0001': { http: 404, level: 'info', en: 'Unknown classification axis.', hi: 'अज्ञात वर्गीकरण अक्ष।' },
  'NP-CLASS-0002': { http: 404, level: 'info', en: 'Unknown value for this classification axis.', hi: 'इस वर्गीकरण अक्ष के लिए अज्ञात मान।' },
  'NP-CLASS-0003': { http: 400, level: 'info', en: 'This axis allows more than one value and cannot be set this way.', hi: 'यह अक्ष एक से अधिक मान स्वीकार करता है और इस तरह सेट नहीं किया जा सकता।' },

  // ---- Organization directory (ORG) ----------------------------------------
  'NP-ORG-0001': { http: 404, level: 'info', en: 'Organization entity not found.', hi: 'संगठन संस्था नहीं मिली।' },
  'NP-ORG-0002': { http: 409, level: 'warn', en: 'This cannot be removed while other records still refer to it.', hi: 'इसे हटाया नहीं जा सकता क्योंकि अन्य रिकॉर्ड अभी भी इससे जुड़े हैं।' },
  'NP-ORG-0003': { http: 400, level: 'info', en: 'A parent entity must be in the same or an ancestor node.', hi: 'मूल संस्था उसी या पूर्वज क्षेत्र में होनी चाहिए।' },

  // ---- Grievance intake (INTAKE) --------------------------------------------
  'NP-INTAKE-0001': { http: 404, level: 'info', en: 'Grievance not found.', hi: 'शिकायत नहीं मिली।' },
  'NP-INTAKE-0002': { http: 400, level: 'info', en: 'A grievance must target a known service or organization, or state a subject on its own.', hi: 'शिकायत किसी ज्ञात सेवा या संगठन से जुड़ी होनी चाहिए, या अपना विषय स्पष्ट बताए।' },
  'NP-INTAKE-0003': { http: 400, level: 'info', en: 'That status change is not allowed from the current status.', hi: 'वर्तमान स्थिति से यह बदलाव स्वीकार्य नहीं है।' },
  'NP-INTAKE-0004': { http: 403, level: 'info', en: 'Grievance intake is not switched on here yet.', hi: 'शिकायत दर्ज करना अभी यहाँ सक्रिय नहीं है।' },
  'NP-INTAKE-0005': { http: 400, level: 'info', en: 'Only an authenticated citizen may file under their own identity; use ANONYMOUS otherwise.', hi: 'केवल प्रमाणित नागरिक ही अपनी पहचान से दर्ज कर सकता है; अन्यथा गुमनाम विकल्प का उपयोग करें।' },
  'NP-INTAKE-0006': { http: 400, level: 'info', en: 'Please choose your ward or village, or tick "Not sure of the exact area".', hi: 'कृपया अपना वार्ड या गाँव चुनें, या "सटीक क्षेत्र पता नहीं" चुनें।' },
  'NP-INTAKE-0007': { http: 409, level: 'warn', en: 'This request was already sent with different details. Start a new complaint instead.', hi: 'यह अनुरोध अलग विवरण के साथ पहले ही भेजा जा चुका है। कृपया नई शिकायत शुरू करें।' },
  'NP-INTAKE-0008': { http: 404, level: 'info', en: 'No complaint matches that receipt. Check that you copied it completely.', hi: 'इस रसीद से कोई शिकायत नहीं मिली। जाँचें कि आपने पूरी रसीद कॉपी की है।' },
  'NP-INTAKE-0009': { http: 400, level: 'info', en: 'The Idempotency-Key header must be 16 to 128 letters, digits, dashes or underscores.', hi: 'Idempotency-Key हेडर में 16 से 128 अक्षर, अंक, डैश या अंडरस्कोर होने चाहिए।' },
  'NP-INTAKE-0010': { http: 400, level: 'info', en: 'That service is not offered in the chosen area.', hi: 'चुने गए क्षेत्र में यह सेवा उपलब्ध नहीं है।' },

  'NP-INTAKE-0011': { http: 409, level: 'info', en: 'You are already a reporter on this complaint.', hi: 'आप इस शिकायत में पहले से शामिल हैं।' },
  'NP-INTAKE-0012': { http: 409, level: 'info', en: 'This complaint is closed or merged and cannot be joined. File a new one if the problem is back.', hi: 'यह शिकायत बंद या विलय हो चुकी है, इसमें शामिल नहीं हो सकते। समस्या फिर हो तो नई शिकायत दर्ज करें।' },
  'NP-INTAKE-0013': { http: 409, level: 'info', en: 'Attach a closure proof (photo, order or certificate) taken at the site before marking this resolved.', hi: 'हल चिह्नित करने से पहले स्थल पर लिया गया समापन प्रमाण (फ़ोटो, आदेश या प्रमाण पत्र) जोड़ें।' },
  'NP-INTAKE-0014': { http: 409, level: 'info', en: 'The deadline cannot be paused or resumed in the complaint\'s current state.', hi: 'शिकायत की वर्तमान स्थिति में समय-सीमा रोकी या फिर से शुरू नहीं की जा सकती।' },
  'NP-INTAKE-0015': { http: 403, level: 'info', en: 'The citizen has withdrawn consent to be contacted by offices.', hi: 'नागरिक ने कार्यालयों द्वारा संपर्क की सहमति वापस ले ली है।' },
  'NP-INTAKE-0016': { http: 400, level: 'info', en: 'That locality is not in the chosen area.', hi: 'यह मोहल्ला/कॉलोनी चुने गए क्षेत्र में नहीं है।' },
  'NP-INTAKE-0017': { http: 400, level: 'info', en: 'The security check did not complete. Please submit again.', hi: 'सुरक्षा जाँच पूरी नहीं हुई। कृपया फिर से जमा करें।' },

  // ---- Case engine (CASE) ----------------------------------------------------
  'NP-CASE-0001': { http: 404, level: 'info', en: 'Case not found.', hi: 'मामला नहीं मिला।' },
  'NP-CASE-0002': { http: 400, level: 'info', en: 'That person cannot be assigned: no such active staff account.', hi: 'उस व्यक्ति को सौंपा नहीं जा सकता: ऐसा कोई सक्रिय कर्मचारी खाता नहीं है।' },
  'NP-CASE-0003': { http: 409, level: 'info', en: 'This grievance is not awaiting closure confirmation.', hi: 'यह शिकायत समापन पुष्टि की प्रतीक्षा में नहीं है।' },
  'NP-CASE-0004': { http: 403, level: 'info', en: 'Only the citizen who filed this grievance may confirm or dispute its closure.', hi: 'इस शिकायत को दर्ज करने वाला नागरिक ही इसके समापन की पुष्टि या विवाद कर सकता है।' },
  'NP-CASE-0005': { http: 410, level: 'info', en: 'The window to confirm or dispute this closure has already passed.', hi: 'इस समापन की पुष्टि या विवाद करने की समय-सीमा समाप्त हो चुकी है।' },
  'NP-CASE-0006': { http: 409, level: 'info', en: 'These complaints cannot be merged: one is already merged, closed, or they are the same complaint.', hi: 'इन शिकायतों का विलय नहीं हो सकता: एक पहले से विलय या बंद है, या दोनों एक ही हैं।' },
  'NP-CASE-0007': { http: 400, level: 'info', en: 'Only complaints from the same area can be merged.', hi: 'केवल एक ही क्षेत्र की शिकायतों का विलय हो सकता है।' },
  'NP-CASE-0008': { http: 409, level: 'info', en: 'This case cannot be transferred in its current state.', hi: 'वर्तमान स्थिति में इस मामले को स्थानांतरित नहीं किया जा सकता।' },
  'NP-CASE-0009': { http: 400, level: 'info', en: 'Target area must differ from the current area.', hi: 'लक्ष्य क्षेत्र वर्तमान क्षेत्र से भिन्न होना चाहिए।' },
  'NP-CASE-0010': { http: 409, level: 'info', en: 'This partner department is already attached to the case.', hi: 'यह सहयोगी विभाग पहले से इस मामले से जुड़ा है।' },

  // ---- Official accountability & leadership reporting (ACC) -----------------
  'NP-ACC-0001': { http: 404, level: 'info', en: 'Notice not found.', hi: 'नोटिस नहीं मिला।' },
  'NP-ACC-0002': { http: 400, level: 'info', en: 'That person cannot be given a notice: no such active staff account.', hi: 'उस व्यक्ति को नोटिस नहीं दिया जा सकता: ऐसा कोई सक्रिय कर्मचारी खाता नहीं है।' },
  'NP-ACC-0003': { http: 409, level: 'info', en: 'This notice is not in a state that allows that action.', hi: 'यह नोटिस इस कार्रवाई की अनुमति देने वाली स्थिति में नहीं है।' },
  'NP-ACC-0004': { http: 403, level: 'info', en: 'Only the officer this notice concerns may reply to or appeal it.', hi: 'इस नोटिस से संबंधित अधिकारी ही इसका उत्तर या अपील दे सकता है।' },
  'NP-ACC-0005': { http: 410, level: 'info', en: 'The window to reply to this notice has already passed.', hi: 'इस नोटिस का उत्तर देने की समय-सीमा समाप्त हो चुकी है।' },
  'NP-ACC-0006': { http: 400, level: 'info', en: 'Unknown or inactive pull reason code.', hi: 'अज्ञात या निष्क्रिय पुल कारण कोड।' },

  // ---- Citizen identity (CIT) -----------------------------------------------
  'NP-CIT-0001': { http: 403, level: 'info', en: 'Citizen self-service is not switched on here yet.', hi: 'नागरिक स्व-सेवा अभी यहाँ सक्रिय नहीं है।' },
  'NP-CIT-0002': { http: 400, level: 'info', en: 'Enter a valid 10-digit mobile number.', hi: 'एक मान्य 10 अंकों का मोबाइल नंबर दर्ज करें।' },
  'NP-CIT-0003': { http: 401, level: 'warn', en: 'The code is incorrect or has expired. Request a new one.', hi: 'कोड गलत है या समाप्त हो गया है। नया कोड माँगें।' },
  'NP-CIT-0004': { http: 429, level: 'warn', en: 'Too many attempts for this code. Request a new one.', hi: 'इस कोड के लिए बहुत अधिक प्रयास। नया कोड माँगें।' },
  'NP-CIT-0005': { http: 403, level: 'warn', en: 'This citizen account is disabled.', hi: 'यह नागरिक खाता निष्क्रिय है।' },
  'NP-CIT-0006': { http: 401, level: 'info', en: 'Your session has expired. Please verify your mobile number again.', hi: 'आपका सत्र समाप्त हो गया है। कृपया अपना मोबाइल नंबर फिर से सत्यापित करें।' },
  'NP-CIT-0007': { http: 401, level: 'warn', en: 'This session was signed out.', hi: 'यह सत्र साइन आउट कर दिया गया था।' },
  'NP-CIT-0008': { http: 401, level: 'info', en: 'Please verify your mobile number to continue.', hi: 'जारी रखने के लिए कृपया अपना मोबाइल नंबर सत्यापित करें।' },
  'NP-CIT-0009': { http: 503, level: 'error', en: 'Could not send the verification code right now. Please try again shortly.', hi: 'अभी सत्यापन कोड नहीं भेजा जा सका। कृपया थोड़ी देर बाद प्रयास करें।' },

  // ---- Audit (AUDIT) -------------------------------------------------------
  'NP-AUDIT-0001': { http: 500, level: 'fatal', en: 'The audit log failed an integrity check.', hi: 'ऑडिट लॉग अखंडता जाँच में विफल रहा।' },
  'NP-AUDIT-0002': { http: 500, level: 'error', en: 'The action could not be recorded in the audit log, so it was not performed.', hi: 'कार्य ऑडिट लॉग में दर्ज नहीं हो सका, इसलिए नहीं किया गया।' },
  'NP-AUDIT-0003': { http: 500, level: 'error', en: 'Audit checkpoint signature is invalid.', hi: 'ऑडिट चेकपॉइंट हस्ताक्षर अमान्य है।' },

  // ---- Background worker (WORK) -------------------------------------------
  'NP-WORK-0001': { http: 500, level: 'error', en: 'Background job failed.', hi: 'पृष्ठभूमि कार्य विफल रहा।' },
  'NP-WORK-0002': { http: 500, level: 'error', en: 'Audit relay failed.', hi: 'ऑडिट रिले विफल रहा।' },
  'NP-WORK-0003': { http: 500, level: 'error', en: 'Audit checkpoint signing failed.', hi: 'ऑडिट चेकपॉइंट हस्ताक्षर विफल रहा।' },

  // ---- Media / evidence (MEDIA) --------------------------------------------
  'NP-MEDIA-0001': { http: 404, level: 'info', en: 'File not found.', hi: 'फ़ाइल नहीं मिली।' },
  'NP-MEDIA-0002': { http: 400, level: 'info', en: 'This file type is not allowed. Use a photo (JPEG, PNG), a PDF, an MP4 video or an M4A/Opus audio clip.', hi: 'यह फ़ाइल प्रकार स्वीकार्य नहीं है। फ़ोटो (JPEG, PNG), PDF, MP4 वीडियो या M4A/Opus ऑडियो का उपयोग करें।' },
  'NP-MEDIA-0003': { http: 413, level: 'info', en: 'The file is too large.', hi: 'फ़ाइल बहुत बड़ी है।' },
  'NP-MEDIA-0004': { http: 422, level: 'warn', en: 'The file content does not match its type.', hi: 'फ़ाइल की सामग्री उसके प्रकार से मेल नहीं खाती।' },
  'NP-MEDIA-0005': { http: 422, level: 'warn', en: 'This file failed the safety check and was not accepted.', hi: 'यह फ़ाइल सुरक्षा जाँच में विफल रही और स्वीकार नहीं की गई।' },
  'NP-MEDIA-0006': { http: 403, level: 'info', en: 'This link has expired. Open the file again from the complaint.', hi: 'यह लिंक समाप्त हो गया है। शिकायत से फ़ाइल दोबारा खोलें।' },
  'NP-MEDIA-0007': { http: 409, level: 'info', en: 'This file is not in a state that allows that action.', hi: 'इस फ़ाइल की वर्तमान स्थिति में यह कार्य संभव नहीं है।' },
  'NP-MEDIA-0008': { http: 403, level: 'info', en: 'You cannot attach files to this complaint.', hi: 'आप इस शिकायत में फ़ाइल नहीं जोड़ सकते।' },
  'NP-MEDIA-0009': { http: 400, level: 'info', en: 'Without your name you can attach photos only (JPEG or PNG), so that no hidden details identify you.', hi: 'बिना नाम के आप केवल फ़ोटो (JPEG या PNG) जोड़ सकते हैं, ताकि कोई छिपी जानकारी आपकी पहचान न बताए।' },
  'NP-MEDIA-0010': { http: 503, level: 'error', en: 'Files cannot be checked right now. Please try again shortly.', hi: 'अभी फ़ाइलों की जाँच नहीं हो पा रही है। कृपया थोड़ी देर बाद प्रयास करें।' },
  'NP-MEDIA-0011': { http: 409, level: 'info', en: 'This complaint already has the maximum number of files.', hi: 'इस शिकायत में पहले से अधिकतम फ़ाइलें हैं।' },

  // ---- Notifications (NOTIFY) ---------------------------------------------
  'NP-NOTIFY-0001': { http: 400, level: 'info', en: 'Those notification settings are not valid.', hi: 'ये सूचना सेटिंग मान्य नहीं हैं।' },
  'NP-NOTIFY-0002': { http: 500, level: 'warn', en: 'No message template exists for this event; it was not sent.', hi: 'इस घटना के लिए संदेश टेम्पलेट नहीं है; संदेश नहीं भेजा गया।' },

  // ---- Consent and data rights (CONSENT) ----------------------------------
  'NP-CONSENT-0001': { http: 404, level: 'info', en: 'No privacy notice is published yet.', hi: 'अभी कोई गोपनीयता सूचना प्रकाशित नहीं है।' },
  'NP-CONSENT-0002': { http: 400, level: 'info', en: 'Unknown consent purpose.', hi: 'अज्ञात सहमति उद्देश्य।' },
  'NP-CONSENT-0003': { http: 404, level: 'info', en: 'Request not found.', hi: 'अनुरोध नहीं मिला।' },
  'NP-CONSENT-0004': { http: 409, level: 'info', en: 'This request has already been decided.', hi: 'इस अनुरोध पर पहले ही निर्णय हो चुका है।' },
  'NP-CONSENT-0005': { http: 409, level: 'info', en: 'You already have an open request of this kind.', hi: 'इस प्रकार का आपका एक अनुरोध पहले से खुला है।' },
  'NP-CONSENT-0007': { http: 404, level: 'info', en: 'Complaint about the platform not found.', hi: 'प्लेटफ़ॉर्म संबंधी शिकायत नहीं मिली।' },
  'NP-CONSENT-0008': { http: 404, level: 'info', en: 'Legal order not found.', hi: 'कानूनी आदेश नहीं मिला।' },
  'NP-CONSENT-0009': { http: 409, level: 'info', en: 'This legal order already has a recorded outcome.', hi: 'इस कानूनी आदेश का परिणाम पहले ही दर्ज है।' },
  'NP-CONSENT-0006': { http: 400, level: 'info', en: 'That notice version is not the current one. Reload the page and read the latest notice.', hi: 'यह सूचना संस्करण वर्तमान नहीं है। पृष्ठ दोबारा खोलें और नवीनतम सूचना पढ़ें।' },

  // ---- Statutory appeals (APPEAL) -----------------------------------------
  'NP-APPEAL-0001': { http: 404, level: 'info', en: 'Appeal not found.', hi: 'अपील नहीं मिली।' },
  'NP-APPEAL-0002': { http: 400, level: 'info', en: 'Only complaints about a notified service can be appealed under the service guarantee Act.', hi: 'सेवा गारंटी अधिनियम के तहत केवल अधिसूचित सेवा से जुड़ी शिकायत पर अपील हो सकती है।' },
  'NP-APPEAL-0003': { http: 400, level: 'info', en: 'An appeal can be filed only after the legal time limit has passed or the application was rejected, and within the appeal window.', hi: 'अपील केवल कानूनी समय-सीमा बीतने या आवेदन अस्वीकार होने के बाद, और अपील अवधि के भीतर ही की जा सकती है।' },
  'NP-APPEAL-0004': { http: 409, level: 'info', en: 'An appeal at this level already exists for this complaint.', hi: 'इस शिकायत पर इस स्तर की अपील पहले से है।' },
  'NP-APPEAL-0005': { http: 403, level: 'info', en: 'Only the person who filed the complaint can appeal it.', hi: 'केवल शिकायतकर्ता ही अपील कर सकता है।' },
  'NP-APPEAL-0006': { http: 409, level: 'warn', en: 'The appellate post is vacant; the appeal has been sent to the district for assignment.', hi: 'अपीलीय पद रिक्त है; अपील नियुक्ति के लिए ज़िले को भेजी गई है।' },
  'NP-APPEAL-0007': { http: 409, level: 'info', en: 'An order has already been recorded for this appeal. Orders cannot be changed.', hi: 'इस अपील पर आदेश पहले ही दर्ज हो चुका है। आदेश बदले नहीं जा सकते।' },
  'NP-APPEAL-0008': { http: 400, level: 'info', en: 'A second appeal needs a decided or overdue first appeal.', hi: 'दूसरी अपील के लिए पहली अपील का निर्णय या उसकी समय-सीमा बीतना आवश्यक है।' },
  'NP-APPEAL-0009': { http: 400, level: 'info', en: 'No appeal rules are loaded for this service. The district must load them before appeals can be filed.', hi: 'इस सेवा के लिए अपील नियम लोड नहीं हैं। अपील से पहले ज़िले को नियम लोड करने होंगे।' },

  // ---- AI gateway (AI) -----------------------------------------------------
  'NP-AI-0001': { http: 409, level: 'info', en: 'This AI feature is switched off for this area.', hi: 'यह एआई सुविधा इस क्षेत्र में बंद है।' },
  'NP-AI-0002': { http: 502, level: 'warn', en: 'The AI model did not answer. Please carry on without it.', hi: 'एआई मॉडल ने उत्तर नहीं दिया। कृपया इसके बिना आगे बढ़ें।' },
  'NP-AI-0003': { http: 500, level: 'error', en: 'The AI model is not set up correctly on the server (address not allowed or key missing).', hi: 'सर्वर पर एआई मॉडल सही ढंग से सेट नहीं है (पता अनुमत नहीं या कुंजी नहीं)।' },
  'NP-AI-0004': { http: 400, level: 'info', en: 'This AI feature needs different input.', hi: 'इस एआई सुविधा को अलग इनपुट चाहिए।' },

  // ---- Integrations (INTEG) --------------------------------------------------
  'NP-INTEG-0001': { http: 404, level: 'info', en: 'No such connector.', hi: 'ऐसा कोई कनेक्टर नहीं है।' },
  'NP-INTEG-0002': { http: 500, level: 'warn', en: 'The data source address is not allowed on this server.', hi: 'इस सर्वर पर डेटा स्रोत का पता अनुमत नहीं है।' },
  'NP-INTEG-0003': { http: 502, level: 'warn', en: 'The data source could not be read. The run is logged.', hi: 'डेटा स्रोत पढ़ा नहीं जा सका। यह दर्ज है।' },
  'NP-INTEG-0004': { http: 409, level: 'info', en: 'This connector is switched off. Switch it on by a change request first.', hi: 'यह कनेक्टर बंद है। पहले परिवर्तन अनुरोध से इसे चालू करें।' },

  // ---- Privacy-preserving aggregation (AGG) --------------------------------
  'NP-AGG-0001': { http: 403, level: 'info', en: 'Counts below the privacy threshold (20 distinct cases) are suppressed.', hi: 'गोपनीयता सीमा (20 अलग मामलों) से कम आँकड़े प्रदर्शित नहीं किए जाते।' },
  'NP-AGG-0002': { http: 422, level: 'warn', en: 'Aggregate batch signature or Merkle root verification failed.', hi: 'समेकित बैच हस्ताक्षर या मर्कल रूट सत्यापन विफल रहा।' },

  // ---- Data Mover and federation (MOVER) -----------------------------------
  'NP-MOVER-0001': { http: 404, level: 'info', en: 'Movement envelope not found.', hi: 'डेटा मूवर लिफाफा नहीं मिला।' },
  'NP-MOVER-0002': { http: 403, level: 'warn', en: 'Envelope signature is invalid, expired, or from an untrusted sender.', hi: 'लिफाफे का हस्ताक्षर अमान्य, समाप्त या अविश्वसनीय प्रेषक से है।' },
  'NP-MOVER-0003': { http: 403, level: 'warn', en: 'Replaying a dead-letter movement requires approval from a second operator.', hi: 'डेड-लेटर मूवमेंट को दोबारा चलाने के लिए दूसरे ऑपरेटर की स्वीकृति आवश्यक है।' },
  'NP-MOVER-0004': { http: 502, level: 'warn', en: 'Destination peer host is not allowed or unreachable.', hi: 'गंतव्य सहकर्मी पता अनुमत नहीं है या उस तक पहुँच नहीं हो सकी।' },

  // ---- State and national hub (HUB) ----------------------------------------
  'NP-HUB-0001': { http: 403, level: 'warn', en: 'Sender pod is not active on the hub roster.', hi: 'प्रेषक पॉड हब रोस्टर में सक्रिय नहीं है।' },
  'NP-HUB-0002': { http: 422, level: 'warn', en: 'Hub ingestion failed cryptographic verification.', hi: 'हब इनजेशन क्रिप्टोग्राफ़िक सत्यापन में विफल रहा।' },
  'NP-HUB-0003': { http: 409, level: 'info', en: 'This batch or checkpoint sequence has already been anchored.', hi: 'यह बैच या चेकपॉइंट क्रम पहले से दर्ज है।' },
  'NP-HUB-0004': { http: 404, level: 'info', en: 'Drill-down request not found.', hi: 'ड्रिल-डाउन अनुरोध नहीं मिला।' },

  // ---- Civic bridge and unanswered ledger (BRIDGE) -------------------------
  'NP-BRIDGE-0001': { http: 404, level: 'info', en: 'Official bridge channel not found.', hi: 'आधिकारिक ब्रिज चैनल नहीं मिला।' },
  'NP-BRIDGE-0002': { http: 404, level: 'info', en: 'Bridge submission pack not found.', hi: 'ब्रिज सबमिशन पैक नहीं मिला।' },
  'NP-BRIDGE-0003': { http: 409, level: 'info', en: 'An official reference is already recorded for this pack.', hi: 'इस पैक के लिए आधिकारिक संदर्भ पहले से दर्ज है।' },
  'NP-BRIDGE-0004': { http: 400, level: 'info', en: 'Explicit citizen consent is required to record a bridge pack.', hi: 'ब्रिज पैक दर्ज करने के लिए नागरिक की स्पष्ट सहमति आवश्यक है।' },

  // ---- Constituency and geography overlay (GEO) ----------------------------
  'NP-GEO-0001': { http: 404, level: 'info', en: 'Election area or representative not found.', hi: 'निर्वाचन क्षेत्र या जनप्रतिनिधि नहीं मिला।' },
  'NP-GEO-0002': { http: 400, level: 'info', en: 'Overlap share sum across nodes is out of valid range.', hi: 'नोड्स पर क्षेत्र का अनुपात मान्य सीमा से बाहर है।' },

  // ---- Party realm and representative desk (PARTY) -------------------------
  'NP-PARTY-0001': { http: 404, level: 'info', en: 'Party unit, worker assignment, or contact request not found.', hi: 'दल इकाई, कार्यकर्ता असाइनमेंट या संपर्क अनुरोध नहीं मिला।' },
  'NP-PARTY-0002': { http: 403, level: 'warn', en: 'Action forbidden: assisted agents and representatives cannot view unconsented citizen contact details.', hi: 'कार्रवाई वर्जित: बिना सहमति के नागरिक का संपर्क विवरण देखना अनुमत नहीं है।' },
  'NP-PARTY-0003': { http: 409, level: 'info', en: 'A contact request or worker record already exists.', hi: 'संपर्क अनुरोध या कार्यकर्ता अभिलेख पहले से मौजूद है।' },

  // ---- Election Model Code of Conduct overlay (MCC) ------------------------
  'NP-MCC-0001': { http: 422, level: 'warn', en: 'Election order bundle failed threshold cryptographic verification.', hi: 'निर्वाचन आदेश बंडल थ्रेशोल्ड क्रिप्टोग्राफ़िक सत्यापन में विफल रहा।' },
  'NP-MCC-0002': { http: 403, level: 'warn', en: 'Action temporarily blocked or held under an active election Model Code of Conduct order.', hi: 'सक्रिय आदर्श आचार संहिता आदेश के कारण यह कार्रवाई अस्थायी रूप से रोकी गई है।' },
  'NP-MCC-0003': { http: 400, level: 'info', en: 'Invariant civic features (intake, emergency, whistleblower, data rights, case handling) cannot be restricted.', hi: 'आवश्यक नागरिक सुविधाएँ (शिकायत, आपात, व्हिसलब्लोअर, डेटा अधिकार, निस्तारण) प्रतिबंधित नहीं की जा सकतीं।' },

  // ---- Civic Oversight Councils (GOV) --------------------------------------
  'NP-GOV-0001': { http: 404, level: 'info', en: 'Council, seat, member, meeting, decision, or appeal not found.', hi: 'परिषद, सीट, सदस्य, बैठक, निर्णय या अपील नहीं मिली।' },
  'NP-GOV-0002': { http: 400, level: 'info', en: 'Citizen seats on every oversight council must be at least equal to party seats combined.', hi: 'प्रत्येक निगरानी परिषद में नागरिक सीटें सभी दल सीटों के योग के कम से कम बराबर होनी चाहिए।' },
  'NP-GOV-0003': { http: 409, level: 'info', en: 'Council decision has not met cross-group quorum across all active seat groups.', hi: 'परिषद निर्णय को सभी सक्रिय समूहों में अंतर-समूह कोरम प्राप्त नहीं हुआ है।' },
  'NP-GOV-0004': { http: 403, level: 'warn', en: 'Conflict of interest or separation-of-roles rule prevents this council action or appointment.', hi: 'हितों के टकराव या भूमिका-पृथक्करण नियम के कारण यह परिषद कार्रवाई अनुमत नहीं है।' },

  // ---- Public forum, Jan Sunwai, needs and moderation (FORUM) --------------
  'NP-FORUM-0001': { http: 404, level: 'info', en: 'Forum thread, post, formal question, hearing, or community need not found.', hi: 'मंच सूत्र, पोस्ट, औपचारिक प्रश्न, जन सुनवाई या सामुदायिक आवश्यकता नहीं मिली।' },
  'NP-FORUM-0002': { http: 403, level: 'warn', en: 'Moderation appeals must be decided by a different moderator than the original decider.', hi: 'मॉडरेशन अपील पर निर्णय मूल निर्णयकर्ता से भिन्न मध्यस्थ द्वारा ही लिया जाना चाहिए।' },
  'NP-FORUM-0003': { http: 409, level: 'info', en: 'Question already answered, duplicate vote/slot, or hearing capacity reached.', hi: 'प्रश्न का उत्तर पहले ही दिया जा चुका है, या जन सुनवाई की क्षमता पूर्ण हो चुकी है।' },
  'NP-FORUM-0004': { http: 403, level: 'warn', en: 'Party-tagged forum posts are paused during an active election MCC order.', hi: 'सक्रिय निर्वाचन आचार संहिता के दौरान दल-टैग पोस्ट अस्थायी रूप से रोके गए हैं।' },

  // ---- Bilingual training and certification (LEARN) -------------------------
  'NP-LEARN-0001': { http: 404, level: 'info', en: 'Training course not found.', hi: 'प्रशिक्षण पाठ्यक्रम नहीं मिला।' },

  // ---- Public works and contractors (WORKS) --------------------------------
  'NP-WORKS-0001': { http: 404, level: 'info', en: 'Contractor, work contract, inspection, or penalty not found.', hi: 'ठेकेदार, कार्य अनुबंध, निरीक्षण या जुर्माना नहीं मिला।' },
  'NP-WORKS-0002': { http: 409, level: 'warn', en: 'Contractor is currently debarred and cannot be awarded new work.', hi: 'यह ठेकेदार प्रतिबंधित (डीबार) है और इसे नया कार्य नहीं दिया जा सकता।' },
  'NP-WORKS-0003': { http: 403, level: 'warn', en: 'Penalty or debarment order requires approval from a second independent officer.', hi: 'जुर्माने या प्रतिबंध आदेश के लिए दूसरे स्वतंत्र अधिकारी की स्वीकृति आवश्यक है।' },

  // ---- Ground-truthing and social audit (GROUND) ---------------------------
  'NP-GROUND-0001': { http: 404, level: 'info', en: 'Ground audit task, report, or social audit record not found.', hi: 'ग्राउंड ऑडिट कार्य, रिपोर्ट या सामाजिक अंकेक्षण अभिलेख नहीं मिला।' },
  'NP-GROUND-0002': { http: 409, level: 'info', en: 'An active ground verification verdict has already been submitted for this task.', hi: 'इस कार्य के लिए सक्रिय सत्यापन निर्णय पहले ही दर्ज किया जा चुका है।' },
  'NP-GROUND-0003': { http: 400, level: 'info', en: 'Ground audit submission window is closed or reporter self-reporting is barred.', hi: 'सत्यापन अवधि समाप्त हो चुकी है या स्व-रिपोर्टिंग वर्जित है।' },

  // ---- Integrity, quarantine and anti-retaliation (INTG) -------------------
  'NP-INTG-0001': { http: 404, level: 'info', en: 'Integrity cluster, label, quarantine record, or report not found.', hi: 'सत्यनिष्ठा क्लस्टर, लेबल, क्वारंटीन या रिपोर्ट नहीं मिली।' },
  'NP-INTG-0002': { http: 400, level: 'info', en: 'A FALSE label requires an evidence reference and a closed citizen reply window.', hi: 'FALSE लेबल के लिए साक्ष्य संदर्भ और उत्तर अवधि की समाप्ति आवश्यक है।' },
  'NP-INTG-0003': { http: 403, level: 'warn', en: 'Integrity label appeals must be decided by an independent reviewer.', hi: 'लेबल अपील पर निर्णय किसी स्वतंत्र समीक्षक द्वारा ही लिया जा सकता है।' },

  // ---- Emergency fast lane (EMERG) -----------------------------------------
  'NP-EMERG-0001': { http: 404, level: 'info', en: 'Emergency dispatch event not found.', hi: 'आपातकालीन प्रेषण घटना नहीं मिली।' },

  // ---- Whistleblower encrypted dropbox (DROP) ------------------------------
  'NP-DROP-0001': { http: 404, level: 'info', en: 'Whistleblower dropbox report or receipt secret not found.', hi: 'व्हिसलब्लोअर ड्रॉपबॉक्स रिपोर्ट या रसीद गुप्त कुंजी नहीं मिली।' },

  // ---- Citizen application file tracker (FILES) ----------------------------
  'NP-FILES-0001': { http: 404, level: 'info', en: 'Tracked application file not found.', hi: 'ट्रैक किया गया आवेदन नहीं मिला।' },

  // ---- Official Vault (VAULT) ----------------------------------------------
  'NP-VAULT-0001': { http: 404, level: 'info', en: 'Officer vault record or transfer package not found.', hi: 'अधिकारी वॉल्ट अभिलेख या स्थानांतरण पैकेज नहीं मिला।' },
  'NP-VAULT-0002': { http: 422, level: 'warn', en: 'Vault hash-chain or transfer package Merkle verification failed.', hi: 'वॉल्ट हैश-शृंखला या मर्कल सत्यापन विफल रहा।' },

  // ---- Civic polls and surveys (POLL) --------------------------------------
  'NP-POLL-0001': { http: 404, level: 'info', en: 'Poll not found.', hi: 'सर्वेक्षण नहीं मिला।' },
  'NP-POLL-0002': { http: 403, level: 'warn', en: 'Poll cannot be published without neutrality review or while still open.', hi: 'तटस्थता समीक्षा के बिना या खुला रहते सर्वेक्षण परिणाम प्रकाशित नहीं हो सकते।' },
  'NP-POLL-0003': { http: 409, level: 'info', en: 'Duplicate response nullifier or privacy threshold (k=20) not met.', hi: 'दोहराया गया उत्तर नलीफायर या गोपनीयता सीमा (k=20) पूरी नहीं हुई।' },

  // ---- Public action records and snapshots (PUB) ---------------------------
  'NP-PUB-0001': { http: 403, level: 'warn', en: 'Public action record publishing is paused during active MCC silence periods.', hi: 'सक्रिय आचार संहिता शांति अवधि के दौरान सार्वजनिक प्रकाशन अस्थायी रूप से रोका गया है।' },

  // ---- Multi-channel gateway & Crisis (CHANNEL / CRISIS) -------------------
  'NP-CHAN-0001': { http: 404, level: 'info', en: 'Channel session not found.', hi: 'चैनल सत्र नहीं मिला।' },
  'NP-CRISIS-0001': { http: 404, level: 'info', en: 'Crisis activation or relief transfer not found.', hi: 'आपदा सक्रियण या राहत अंतरण नहीं मिला।' },

  // ---- Business & MSME portal (BIZ) ----------------------------------------
  'NP-BIZ-0001': { http: 404, level: 'info', en: 'Business or MSME case not found.', hi: 'व्यापार या MSME मामला नहीं मिला।' },
  'NP-BIZ-0002': { http: 409, level: 'info', en: 'This status change is not allowed for the current business case state.', hi: 'वर्तमान व्यापार मामले की स्थिति में यह परिवर्तन अनुमत नहीं है।' },
  'NP-BIZ-0003': { http: 502, level: 'warn', en: 'India Post PIN code lookup failed or returned no post offices.', hi: 'इंडिया पोस्ट पिन कोड खोज विफल रही या कोई डाकघर नहीं मिला।' },
  'NP-BIZ-0004': { http: 403, level: 'info', en: 'Only the business filer may submit clarification or confirm closure.', hi: 'केवल दर्ज करने वाला व्यवसाय ही स्पष्टीकरण दे या समापन की पुष्टि कर सकता है।' },

  // ---- BNS 2023 Crime & Judiciary portal (CRIME / JUD) ----------------------
  'NP-CRIME-0001': { http: 404, level: 'info', en: 'Crime or suspicious activity report not found.', hi: 'अपराध या संदिग्ध गतिविधि रिपोर्ट नहीं मिली।' },
  'NP-CRIME-0002': { http: 409, level: 'info', en: 'This status change is not allowed for the current crime report state.', hi: 'वर्तमान रिपोर्ट स्थिति में यह परिवर्तन अनुमत नहीं है।' },
  'NP-JUD-0001': { http: 404, level: 'info', en: 'Court or legal aid request not found.', hi: 'न्यायालय या विधिक सहायता अनुरोध नहीं मिला।' },

  // ---- Policy Simulator & LEGO Dependencies (SIM) ---------------------------
  'NP-SIM-0001': { http: 400, level: 'info', en: 'Simulation payload or target configuration is invalid.', hi: 'सिमुलेशन पेलोड या लक्ष्य कॉन्फ़िगरेशन अमान्य है।' },
  'NP-SIM-0002': { http: 404, level: 'info', en: 'Simulation scenario not found.', hi: 'सिमुलेशन परिदृश्य नहीं मिला।' },
  'NP-SIM-0003': { http: 409, level: 'warn', en: 'Simulation or configuration change conflicts with parent mandate or module dependencies.', hi: 'सिमुलेशन या कॉन्फ़िगरेशन परिवर्तन अभिभावक आदेश या मॉड्यूल निर्भरताओं से टकराता है।' },

  // ---- Retention & Disposal Governance (RET) -------------------------------
  'NP-RET-0001': { http: 409, level: 'warn', en: 'Legal hold or active preservation order blocks disposal of this record.', hi: 'विधिक होल्ड या संरक्षण आदेश के कारण इस अभिलेख का निपटान अवरुद्ध है।' },
  'NP-RET-0002': { http: 403, level: 'warn', en: 'Disposal requires an independent approver (separation of duties).', hi: 'निपटान के लिए एक स्वतंत्र अनुमोदक आवश्यक है (कर्तव्यों का पृथक्करण)।' },
  'NP-RET-0003': { http: 404, level: 'info', en: 'Retention item or disposal request not found.', hi: 'धारण अभिलेख या निपटान अनुरोध नहीं मिला।' },

  // ---- Officer & Vacancy Management (OFF / VAC) -----------------------------
  'NP-OFF-0001': { http: 404, level: 'info', en: 'Officer profile or posting record not found.', hi: 'अधिकारी प्रोफ़ाइल या पदस्थापन अभिलेख नहीं मिला।' },
  'NP-OFF-0002': { http: 409, level: 'info', en: 'Duplicate employee code or cyclic reporting officer hierarchy detected.', hi: 'डुप्लिकेट कर्मचारी कोड या चक्रीय रिपोर्टिंग अधिकारी पदानुक्रम पाया गया।' },
  'NP-VAC-0001': { http: 404, level: 'info', en: 'Vacancy notification record not found.', hi: 'रिक्ति अधिसूचना अभिलेख नहीं मिला।' },
  'NP-VAC-0002': { http: 400, level: 'info', en: 'Advertised vacancies cannot exceed sanctioned strength, or closing date is invalid.', hi: 'विज्ञापित रिक्तियाँ स्वीकृत पदों से अधिक नहीं हो सकतीं, या अंतिम तिथि अमान्य है।' },

  // ---- Civic Oversight Councils (COC) --------------------------------------
  'NP-COC-0001': { http: 409, level: 'warn', en: 'Council decisions cannot be marked valid until mandatory quorum is achieved.', hi: 'अनिवार्य कोरम पूरा होने तक परिषद के निर्णय वैध नहीं माने जा सकते।' },
  'NP-COC-0002': { http: 404, level: 'info', en: 'Council member, meeting, attendance, or decision action record not found.', hi: 'परिषद सदस्य, बैठक, उपस्थिति या निर्णय कार्यवाही अभिलेख नहीं मिला।' },
  'NP-COC-0003': { http: 403, level: 'warn', en: 'Vote records are immutable and can only be amended through an authorised correction record.', hi: 'मतदान अभिलेख अपरिवर्तनीय हैं और केवल अधिकृत सुधार प्रविष्टि द्वारा संशोधित किए जा सकते हैं।' },

  // ---- Jansunwai Date/Time Scheduling (JAN) --------------------------------
  'NP-JAN-0001': { http: 400, level: 'info', en: 'Selected hearing date or time slot is in the past or invalid.', hi: 'चयनित जनसुनवाई तिथि या समय स्लॉट अतीत में है या अमान्य है।' },
  'NP-JAN-0002': { http: 409, level: 'info', en: 'Selected hearing slot or presiding officer is already booked at that time.', hi: 'चयनित जनसुनवाई स्लॉट या पीठासीन अधिकारी उस समय पहले से आरक्षित हैं।' },

  // ---- Just-In-Time (JIT) Emergency Access ---------------------------------
  'NP-JIT-0001': { http: 400, level: 'info', en: 'Reason, business justification, scope, and expiry duration are mandatory for JIT access.', hi: 'JIT पहुँच के लिए कारण, व्यावसायिक औचित्य, क्षेत्र और अवधि अनिवार्य हैं।' },
  'NP-JIT-0002': { http: 403, level: 'warn', en: 'Requesters cannot approve their own elevated or break-glass access request.', hi: 'अनुरोधकर्ता स्वयं के उच्चाधिकार या ब्रेक-ग्लास अनुरोध को स्वीकृत नहीं कर सकते।' },
  'NP-JIT-0003': { http: 404, level: 'info', en: 'JIT access request not found or already expired.', hi: 'JIT पहुँच अनुरोध नहीं मिला या पहले ही समाप्त हो चुका है।' },

  // ---- Master Data Management, Workflows & Forms (MDM / WFE / FRM) ---------
  'NP-MDM-0001': { http: 409, level: 'info', en: 'Duplicate master data record detected; reference or merge the canonical record instead.', hi: 'डुप्लिकेट मास्टर डेटा अभिलेख पाया गया; कृपया मानक अभिलेख संदर्भित या विलय करें।' },
  'NP-MDM-0002': { http: 404, level: 'info', en: 'Master data record not found.', hi: 'मास्टर डेटा अभिलेख नहीं मिला।' },
  'NP-WFE-0001': { http: 400, level: 'info', en: 'Workflow validation failed (cycles, unreachable states, or missing approvals/completions).', hi: 'वर्कफ़्लो सत्यापन विफल रहा (चक्र, अप्राप्य स्थितियाँ, या अनुपस्थित अनुमोदन/पूर्णता)।' },
  'NP-WFE-0002': { http: 404, level: 'info', en: 'Workflow definition or instance not found.', hi: 'वर्कफ़्लो परिभाषा या उदाहरण नहीं मिला।' },
  'NP-FRM-0001': { http: 400, level: 'info', en: 'Dynamic form definition or field validation rules are invalid.', hi: 'डायनामिक फ़ॉर्म परिभाषा या फ़ील्ड सत्यापन नियम अमान्य हैं।' },
  'NP-FRM-0002': { http: 404, level: 'info', en: 'Form definition or version not found.', hi: 'फ़ॉर्म परिभाषा या संस्करण नहीं मिला।' },

  // ---- AI Architecture Discovery & Analytics (ARCH / ANA) ------------------
  'NP-ARCH-0001': { http: 404, level: 'info', en: 'Architecture diagram or change plan not found.', hi: 'आर्किटेक्चर आरेख या परिवर्तन योजना नहीं मिली।' },
  'NP-ARCH-0002': { http: 409, level: 'warn', en: 'Architecture change plan requires technical, business, and security approvals before deployment.', hi: 'तैनाती से पहले तकनीकी, व्यावसायिक और सुरक्षा अनुमोदन आवश्यक हैं।' },
  'NP-ANA-0001': { http: 400, level: 'info', en: 'Analytics filter window or export format is invalid.', hi: 'विश्लेषण फ़िल्टर अवधि या निर्यात प्रारूप अमान्य है।' },

  // ---- Client-side (CLIENT) — reported by the web app ---------------------
  'NP-CLIENT-0001': { http: 0, level: 'warn', en: 'The server could not be reached. Check your connection.', hi: 'सर्वर से संपर्क नहीं हो सका। कनेक्शन जाँचें।' },
  'NP-CLIENT-0002': { http: 0, level: 'error', en: 'A UI rendering failure occurred on this view. Share the Diagnostic ID with support.', hi: 'इस दृश्य में एक UI रेंडरिंग त्रुटि हुई। कृपया डायग्नोस्टिक आईडी सहायता टीम के साथ साझा करें।' },

  // ---- Phase 2 Remediation & Enterprise Workflows --------------------------
  'NP-VAC-0003': { http: 409, level: 'info', en: 'This recruitment stage transition is not permitted or mandatory prerequisites are missing.', hi: 'यह भर्ती चरण परिवर्तन अनुमत नहीं है या अनिवार्य पूर्वापेक्षाएँ अधूरी हैं।' },
  'NP-JIT-0004': { http: 403, level: 'warn', en: 'Selected or acting approver does not hold an authorized approver role for this JIT request.', hi: 'चयनित या कार्यवाहक अनुमोदक के पास इस JIT अनुरोध के लिए अधिकृत भूमिका नहीं है।' },
  'NP-ORG-0004': { http: 409, level: 'warn', en: 'Active dependent offices, services, vacancies, officers, or grievances block archival without reassignment.', hi: 'सक्रिय आश्रित कार्यालय, सेवाएँ, रिक्तियाँ, अधिकारी या शिकायतें बिना पुनः आवंटन के अभिलेखन रोकती हैं।' },
  'NP-REG-0007': { http: 409, level: 'info', en: 'Closure location is outside the configured service geofence radius; supervisor exception approval is required.', hi: 'समापन स्थान निर्धारित सेवा जियोफ़ेंस त्रिज्या से बाहर है; पर्यवेक्षक अपवाद स्वीकृति आवश्यक है।' },
  'NP-REG-0008': { http: 400, level: 'info', en: 'Invalid Indian PIN code or jurisdiction hierarchy mismatch.', hi: 'अमान्य भारतीय पिन कोड या क्षेत्राधिकार पदानुक्रम असंगति।' },
  'NP-CASE-0011': { http: 409, level: 'info', en: 'This responder task action or transition is invalid from the current workflow state.', hi: 'वर्तमान कार्यप्रवाह स्थिति से यह उत्तरदायी कार्रवाई या परिवर्तन अमान्य है।' },
  'NP-CASE-0012': { http: 400, level: 'info', en: 'Invalid escalation ladder configuration or circular routing detected.', hi: 'अमान्य वृद्धि सीढ़ी कॉन्फ़िगरेशन या चक्रीय रूटिंग पाई गई।' },
  'NP-HIER-0001': { http: 400, level: 'info', en: 'Invalid hierarchy parent-child relationship or tier boundary.', hi: 'अमान्य पदानुक्रम माता-पिता/संतान संबंध या स्तर सीमा।' },
  'NP-NOTIFY-0003': { http: 503, level: 'warn', en: 'Notification channel provider is not configured or awaiting verified external credentials.', hi: 'सूचना चैनल प्रदाता कॉन्फ़िगर नहीं है या बाह्य सत्यापित क्रेडेंशियल की प्रतीक्षा में है।' },
  'NP-AI-0005': { http: 403, level: 'warn', en: 'AI guardrail or classification policy blocked external model egress for this request.', hi: 'AI गार्डरेल या वर्गीकरण नीति ने इस अनुरोध के लिए बाह्य मॉडल प्रेषण को रोक दिया।' },
  'NP-INTEG-0005': { http: 502, level: 'warn', en: 'Integration health probe or external sync verification failed.', hi: 'एकीकरण स्वास्थ्य जाँच या बाह्य सिंक सत्यापन विफल रहा।' },
  'NP-HUB-0005': { http: 400, level: 'warn', en: 'POD onboarding certificate or mTLS trust configuration failed validation.', hi: 'POD ऑनबोर्डिंग प्रमाणपत्र या mTLS विश्वास विन्यास सत्यापन विफल रहा।' },
  'NP-CIT-0010': { http: 409, level: 'warn', en: 'Civil death registration not found, duplicate certificate, or approval separation violated.', hi: 'मृत्यु पंजीकरण नहीं मिला, डुप्लिकेट प्रमाणपत्र है, या अनुमोदन पृथक्करण नियम का उल्लंघन हुआ।' },

  // ---- Workflow end states (FLOW) ------------------------------------------
  // Guards that keep every stateful record on a path to a terminal state:
  // escalation ceilings, extension ceilings, separation of duties on an
  // extension, and the resolve-before-close order of the responder machine.
  'NP-FLOW-0001': { http: 409, level: 'info', en: 'This case is already at the highest escalation level; it cannot be escalated further.', hi: 'यह मामला पहले से उच्चतम वृद्धि स्तर पर है; इसे और आगे नहीं बढ़ाया जा सकता।' },
  'NP-FLOW-0002': { http: 409, level: 'info', en: 'The permitted number of deadline extensions for this case has been used up.', hi: 'इस मामले के लिए अनुमत समय-सीमा विस्तार की संख्या समाप्त हो चुकी है।' },
  'NP-FLOW-0003': { http: 403, level: 'warn', en: 'A deadline extension cannot be approved by the officer who requested it.', hi: 'समय-सीमा विस्तार को वही अधिकारी स्वीकृत नहीं कर सकता जिसने इसका अनुरोध किया था।' },
  'NP-FLOW-0004': { http: 409, level: 'info', en: 'This case must be resolved or rejected before it can be closed.', hi: 'इस मामले को बंद करने से पहले इसका निस्तारण या अस्वीकरण आवश्यक है।' },
  'NP-FLOW-0005': { http: 403, level: 'warn', en: 'Only a supervisory officer may close a case.', hi: 'केवल पर्यवेक्षी अधिकारी ही किसी मामले को बंद कर सकता है।' },
  'NP-FLOW-0006': { http: 500, level: 'error', en: 'A background lifecycle sweep could not complete.', hi: 'पृष्ठभूमि जीवनचक्र सफ़ाई पूरी नहीं हो सकी।' },
  // ---- Demo & sample data (DEMO) -------------------------------------------
  // The demo facilities are development-only; core/config.ts refuses to boot a
  // production process with DEMO_OTP enabled, so these are never reachable there.
  'NP-DEMO-0001': { http: 404, level: 'info', en: 'Demo sign-in identities are not available on this server.', hi: 'इस सर्वर पर डेमो साइन-इन पहचान उपलब्ध नहीं है।' },
  'NP-DEMO-0002': { http: 409, level: 'warn', en: 'This record is demonstration data and must not be published or cited as an official figure.', hi: 'यह रिकॉर्ड प्रदर्शन (डेमो) डेटा है और इसे आधिकारिक आँकड़े के रूप में प्रकाशित या उद्धृत नहीं किया जा सकता।' },
  // ---- Security hardening (SEC) -------------------------------------------
  'NP-SEC-0001': { http: 403, level: 'warn', en: 'This record belongs to an area outside your jurisdiction.', hi: 'यह अभिलेख आपके क्षेत्राधिकार से बाहर के क्षेत्र का है।' },
  'NP-SEC-0002': { http: 403, level: 'info', en: 'Open this report with the tracking receipt you were given, not the reference number alone.', hi: 'इस रिपोर्ट को केवल संदर्भ संख्या से नहीं, आपको दी गई ट्रैकिंग रसीद से खोलें।' },
  'NP-SEC-0003': { http: 502, level: 'warn', en: 'That address is not an approved outbound destination.', hi: 'यह पता स्वीकृत बाह्य गंतव्य नहीं है।' },
  'NP-SEC-0004': { http: 403, level: 'warn', en: 'You cannot change your own clearance or access attributes; an independent approver must.', hi: 'आप अपनी स्वयं की अनुमति-श्रेणी या पहुँच विशेषताएँ नहीं बदल सकते; स्वतंत्र अनुमोदक आवश्यक है।' },
  'NP-SEC-0005': { http: 415, level: 'info', en: 'Hidden location and device data cannot be removed from this file type, so it cannot be attached anonymously. Send a JPEG, PNG or WebP image instead.', hi: 'इस फ़ाइल प्रकार से छिपा हुआ स्थान व उपकरण डेटा नहीं हटाया जा सकता, इसलिए इसे गुमनाम रूप से नहीं जोड़ा जा सकता। कृपया JPEG, PNG या WebP चित्र भेजें।' },
  'NP-SEC-0006': { http: 400, level: 'warn', en: 'A remote endpoint cannot be registered as a local in-pod model; raise a quorum change request instead.', hi: 'दूरस्थ एंडपॉइंट को स्थानीय इन-पॉड मॉडल के रूप में पंजीकृत नहीं किया जा सकता; इसके लिए कोरम परिवर्तन अनुरोध करें।' },

  // ---- Catch-all (INT) -----------------------------------------------------
  'NP-INT-0001': { http: 500, level: 'error', en: 'Something went wrong. The incident has been logged.', hi: 'कुछ गड़बड़ हुई। घटना दर्ज कर ली गई है।' }
} as const satisfies Record<string, ErrorSpec>;

/** Union of all known error codes. */
export type ErrorCode = keyof typeof ERRORS;

const CATEGORY_METADATA: Record<string, { category: string; module: string; action: string }> = {
  CFG: { category: 'CFG', module: 'Platform Boot', action: 'Verify server environment variables and manifests.' },
  DB: { category: 'DATA', module: 'Database Layer', action: 'Retry operation or inspect PostgreSQL health and constraints.' },
  HTTP: { category: 'API', module: 'HTTP Gateway', action: 'Verify request method, Content-Type, and JSON body size.' },
  VAL: { category: 'VAL', module: 'Schema Validation', action: 'Correct highlighted input fields and resubmit.' },
  AUTH: { category: 'AUTH', module: 'Authentication', action: 'Verify credentials, lockout window, or sign in again.' },
  MFA: { category: 'AUTH', module: 'Multi-Factor Auth', action: 'Ensure authenticator clock is synced and enter a valid 6-digit TOTP.' },
  SESS: { category: 'AUTH', module: 'Session Management', action: 'Re-authenticate to obtain a fresh session.' },
  CSRF: { category: 'AUTHZ', module: 'CSRF Protection', action: 'Reload the page and retry from an authorized origin.' },
  RATE: { category: 'API', module: 'Rate Limiter', action: 'Wait until the throttle window resets before retrying.' },
  POL: { category: 'AUTHZ', module: 'RBAC/ABAC Policy Engine', action: 'Request access within your authorized jurisdiction or wait for module activation.' },
  SCOPE: { category: 'VAL', module: 'Administrative Hierarchy', action: 'Choose a valid Nation/State/UT/District/City/Block/Village node.' },
  CR: { category: 'WF', module: 'Quorum Change Requests', action: 'Review pending quorum conflicts, payload schema, and peer approvals.' },
  KILL: { category: 'CFG', module: 'Kill Switches', action: 'Check module dependency requirements and 24h ceiling.' },
  USER: { category: 'AUTHZ', module: 'User & Access Admin', action: 'Verify separation of duties and quorum requirements for sensitive roles.' },
  REG: { category: 'MDM', module: 'Offices, Posts & Services', action: 'Resolve active child posts/services or duplicate codes before retiring.' },
  CLASS: { category: 'MDM', module: 'Classifications', action: 'Select valid active classification axes and values.' },
  ORG: { category: 'MDM', module: 'Organisational Directory', action: 'Resolve active child units or parent jurisdiction scope.' },
  SIM: { category: 'POL', module: 'Policy Simulator', action: 'Select a switchable module/feature/realm and resolve mandate conflicts.' },
  RET: { category: 'RET', module: 'Records Retention', action: 'Clear active legal holds and obtain independent disposal approval.' },
  OFF: { category: 'OFF', module: 'Officer Management', action: 'Check employee ID uniqueness and non-cyclic reporting hierarchy.' },
  VAC: { category: 'VAC', module: 'Vacancy Management', action: 'Ensure advertised count <= sanctioned posts and closing date is valid.' },
  COC: { category: 'COC', module: 'Civic Oversight Councils', action: 'Confirm meeting quorum before validating or voting on decisions.' },
  JAN: { category: 'JAN', module: 'Jansunwai Scheduling', action: 'Choose a future available date/time slot without officer conflicts.' },
  JIT: { category: 'AUTHZ', module: 'JIT & Break-Glass Access', action: 'Provide business justification and route to an independent approver.' },
  MDM: { category: 'MDM', module: 'Master Data Engine', action: 'Reference or merge existing canonical master records.' },
  WFE: { category: 'WF', module: 'Workflow Engine', action: 'Eliminate cycles/unreachable states and ensure every branch reaches completion.' },
  FRM: { category: 'CFG', module: 'Form Builder', action: 'Fix invalid field types, conditional references, or validation bounds.' },
  ARCH: { category: 'SYS', module: 'AI Architecture Engine', action: 'Complete technical, business, and security approvals before deploying.' },
  ANA: { category: 'ANA', module: 'BI & Analytics', action: 'Use a valid date window and supported export format (CSV/XLSX/PDF/JSON).' },
  FILES: { category: 'FILE', module: 'Document & File Tracker', action: 'Check file ID, MIME type, size limit, and clean AV status.' },
  MEDIA: { category: 'FILE', module: 'Media Vault', action: 'Upload a permitted image/video/audio/PDF within size and scan rules.' },
  AUDIT: { category: 'SYS', module: 'Immutable Audit Ledger', action: 'Contact Security Audit Admin immediately; integrity verification failed.' },
  HIER: { category: 'HIER', module: 'Hierarchy & POD Governance', action: 'Verify parent-child administrative tier rules and active scope nodes.' },
  NOTIFY: { category: 'COMMS', module: 'Multichannel Notification Engine', action: 'Configure and test channel provider credentials in Notification Engine / Health Centre.' },
  INTEG: { category: 'INTEG', module: 'Integrations & Health Centre', action: 'Check connector credentials, allowlisted host, and live health probe logs.' },
  HUB: { category: 'FED', module: 'POD Federation & Hub', action: 'Verify POD mTLS certificate, key fingerprint, and onboarding approval stage.' },
  AI: { category: 'AI', module: 'LLM/SLM Gateway & Guardrails', action: 'Route classified workloads to local/in-pod SLM or adjust approved guardrail policies.' },
  CIT: { category: 'CIT', module: 'Citizen Identity & Vital Events', action: 'Verify citizen session, mobile OTP, or civil death registration prerequisites.' },
  CLIENT: { category: 'API', module: 'Web Client', action: 'Check network connectivity and share Diagnostic ID if UI error persists.' },
  FLOW: { category: 'WF', module: 'Workflow End States', action: 'See docs/workflow-state-machines.md for the states, the terminal states and what drives each transition.' },
  DEMO: { category: 'CFG', module: 'Demo & Sample Data', action: 'Enable NP_DEMO_OTP on a development pod only, and never treat a row flagged isDemo as an official figure.' },
  SEC: { category: 'AUTHZ', module: 'Security Hardening', action: 'Act within the scope of the record itself, present the tracking receipt, or route the change through an independent approver.' },
  INT: { category: 'SYS', module: 'System Core', action: 'Share requestId with platform support to inspect structured logs.' }
};

/** Structured error registry entry including classification, remediation, and user action guidance. */
export interface RichErrorSpec extends ErrorSpec {
  code: ErrorCode;
  category: string;
  severity: ErrorLevel;
  affectedModule: string;
  recommendedAction: string;
  userActionRequired: boolean;
}

/** Returns enriched metadata for an NP-* error code without mutating the compact ERRORS map. */
export function describeError(code: ErrorCode): RichErrorSpec {
  const spec = ERRORS[code];
  const area = code.split('-')[1] ?? 'INT';
  const meta = CATEGORY_METADATA[area] ?? {
    category: area,
    module: area,
    action: 'Review request inputs, permissions, or system logs using requestId.'
  };
  return {
    ...spec,
    code,
    category: meta.category,
    severity: spec.level,
    affectedModule: meta.module,
    recommendedAction: meta.action,
    userActionRequired: spec.http >= 400 && spec.http < 500
  };
}

/** Full structured error code catalogue sorted by code. */
export function listErrorCatalog(): RichErrorSpec[] {
  return (Object.keys(ERRORS) as ErrorCode[]).sort().map(describeError);
}

/** Shape of every error response body returned by the API. */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    /** Correlates the response with server log lines. */
    requestId?: string;
    /** Explicit technical diagnostic identifier for tracing & support tickets. */
    diagnosticId?: string;
    /** Safe actionable guidance for end users. */
    guidance?: string;
    /** Field-level validation problems, when code is NP-VAL-0001. */
    fields?: { path: string; message: string }[];
  };
}

/** True if the value is a known error code (used when parsing untrusted input). */
export function isErrorCode(v: unknown): v is ErrorCode {
  return typeof v === 'string' && Object.prototype.hasOwnProperty.call(ERRORS, v);
}
