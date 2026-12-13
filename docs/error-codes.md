# Error codes

_Generated from `packages/shared/src/errors.ts` by `scripts/gen-error-docs.mjs`. Do not edit by hand._

Every failure carries one of these codes in the API response (`error.code`), in the server log (`errCode`) and in the console, together with a request reference (`requestId` / `reqId`). To investigate a report, search the logs for the reference.


## Configuration and startup

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CFG-0001` | 500 | fatal | Server configuration is invalid. | सर्वर कॉन्फ़िगरेशन अमान्य है। |
| `NP-CFG-0002` | 500 | fatal | Encryption keys are missing or invalid. | एन्क्रिप्शन कुंजियाँ अनुपलब्ध या अमान्य हैं। |
| `NP-CFG-0003` | 500 | fatal | Module manifests failed validation. | मॉड्यूल मैनिफ़ेस्ट सत्यापन विफल रहा। |
| `NP-CFG-0004` | 500 | fatal | A route was registered without an access declaration. | एक रूट बिना पहुँच घोषणा के पंजीकृत हुआ। |

## Database

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-DB-0001` | 503 | error | The database is unavailable. Please try again shortly. | डेटाबेस उपलब्ध नहीं है। कृपया थोड़ी देर बाद प्रयास करें। |
| `NP-DB-0002` | 503 | error | The request took too long. Please try again. | अनुरोध में बहुत समय लगा। कृपया पुनः प्रयास करें। |
| `NP-DB-0003` | 409 | warn | This record was changed by someone else. Reload and try again. | यह रिकॉर्ड किसी और ने बदल दिया है। पुनः लोड करें। |
| `NP-DB-0004` | 500 | error | A data integrity rule was violated. | डेटा अखंडता नियम का उल्लंघन हुआ। |

## HTTP

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-HTTP-0001` | 404 | info | Not found. | नहीं मिला। |
| `NP-HTTP-0002` | 413 | warn | The request is too large. | अनुरोध बहुत बड़ा है। |
| `NP-HTTP-0003` | 415 | warn | Unsupported content type. | असमर्थित सामग्री प्रकार। |
| `NP-HTTP-0004` | 400 | warn | The request could not be read. | अनुरोध पढ़ा नहीं जा सका। |

## Validation

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-VAL-0001` | 400 | info | Some fields are invalid. | कुछ फ़ील्ड अमान्य हैं। |

## Sign-in

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-AUTH-0001` | 401 | info | Please sign in. | कृपया साइन इन करें। |
| `NP-AUTH-0002` | 401 | warn | Username or password is incorrect. | उपयोगकर्ता नाम या पासवर्ड गलत है। |
| `NP-AUTH-0003` | 423 | warn | This account is temporarily locked after repeated failed sign-ins. | बार-बार असफल प्रयासों के कारण खाता अस्थायी रूप से बंद है। |
| `NP-AUTH-0004` | 403 | warn | This account is disabled. | यह खाता निष्क्रिय है। |
| `NP-AUTH-0005` | 403 | info | You must change your password before continuing. | आगे बढ़ने से पहले पासवर्ड बदलें। |
| `NP-AUTH-0006` | 400 | info | The new password does not meet the password rules. | नया पासवर्ड नियमों के अनुरूप नहीं है। |
| `NP-AUTH-0007` | 400 | info | The current password is incorrect. | वर्तमान पासवर्ड गलत है। |

## Second factor

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-MFA-0001` | 403 | info | Second-factor verification is required. | दूसरे चरण का सत्यापन आवश्यक है। |
| `NP-MFA-0002` | 403 | info | You must set up an authenticator app before continuing. | आगे बढ़ने से पहले ऑथेंटिकेटर ऐप सेट करें। |
| `NP-MFA-0003` | 401 | warn | The verification code is incorrect or expired. | सत्यापन कोड गलत या समाप्त है। |
| `NP-MFA-0004` | 409 | warn | An authenticator is already set up for this account. | इस खाते के लिए ऑथेंटिकेटर पहले से सेट है। |
| `NP-MFA-0005` | 409 | warn | Start authenticator setup first. | पहले ऑथेंटिकेटर सेटअप शुरू करें। |

## Sessions

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-SESS-0001` | 401 | info | Your session has expired. Please sign in again. | आपका सत्र समाप्त हो गया है। कृपया फिर से साइन इन करें। |
| `NP-SESS-0002` | 401 | warn | This session was signed out. | यह सत्र साइन आउट कर दिया गया था। |

## Request forgery protection

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CSRF-0001` | 403 | warn | Security token missing or invalid. Reload the page and try again. | सुरक्षा टोकन अनुपलब्ध या अमान्य है। पृष्ठ पुनः लोड करें। |
| `NP-CSRF-0002` | 403 | warn | Request origin not allowed. | अनुरोध का स्रोत अनुमत नहीं है। |

## Rate limits

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-RATE-0001` | 429 | warn | Too many attempts. Please wait and try again. | बहुत अधिक प्रयास। कृपया प्रतीक्षा करें। |
| `NP-RATE-0002` | 429 | info | You have reached today's limit for this. You can do it again tomorrow. | आप आज की सीमा तक पहुँच गए हैं। कल फिर से कर सकते हैं। |

## Access policy (Lego controls)

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-POL-0001` | 403 | warn | You do not have permission for this action here. | आपको यहाँ इस कार्य की अनुमति नहीं है। |
| `NP-POL-0002` | 403 | info | This feature is not active here. | यह सुविधा यहाँ सक्रिय नहीं है। |
| `NP-POL-0003` | 503 | error | Access rules are temporarily unavailable. | पहुँच नियम अस्थायी रूप से उपलब्ध नहीं हैं। |

## Jurisdiction tree

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-SCOPE-0001` | 404 | info | This area is not in the jurisdiction list. | यह क्षेत्र क्षेत्राधिकार सूची में नहीं है। |
| `NP-SCOPE-0002` | 400 | info | This role cannot be assigned at this level. | यह भूमिका इस स्तर पर नहीं दी जा सकती। |

## Change requests and quorum

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CR-0001` | 404 | info | Change request not found. | परिवर्तन अनुरोध नहीं मिला। |
| `NP-CR-0002` | 409 | info | This change request is no longer open. | यह परिवर्तन अनुरोध अब खुला नहीं है। |
| `NP-CR-0003` | 409 | warn | You have already voted on this change request. | आप इस अनुरोध पर पहले ही मत दे चुके हैं। |
| `NP-CR-0004` | 403 | warn | You cannot approve a change that concerns your own account. | आप अपने ही खाते से जुड़े परिवर्तन को अनुमोदित नहीं कर सकते। |
| `NP-CR-0005` | 409 | info | This change would not change anything. | इस परिवर्तन से कुछ नहीं बदलेगा। |
| `NP-CR-0006` | 400 | info | This is a protected function and cannot be switched off. | यह संरक्षित कार्य है, इसे बंद नहीं किया जा सकता। |
| `NP-CR-0007` | 404 | info | Unknown module or feature. | अज्ञात मॉड्यूल या सुविधा। |
| `NP-CR-0008` | 409 | warn | Approved, but the change could no longer be applied. It has been rejected. | अनुमोदित, किंतु परिवर्तन लागू नहीं हो सका; इसे अस्वीकृत किया गया। |
| `NP-CR-0009` | 409 | info | A similar change request is already open for this area. | इस क्षेत्र के लिए समान परिवर्तन अनुरोध पहले से खुला है। |

## Emergency stop

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-KILL-0001` | 400 | warn | Protected modules cannot be emergency-stopped. | संरक्षित मॉड्यूल को आपात रूप से रोका नहीं जा सकता। |
| `NP-KILL-0002` | 409 | info | An emergency stop is already active for this module here. | इस मॉड्यूल पर आपात रोक पहले से सक्रिय है। |
| `NP-KILL-0003` | 404 | info | Emergency stop not found or already cleared. | आपात रोक नहीं मिली या पहले ही हटा दी गई। |

## Staff accounts

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-USER-0001` | 409 | info | This username is already taken. | यह उपयोगकर्ता नाम पहले से लिया गया है। |
| `NP-USER-0002` | 404 | info | User not found. | उपयोगकर्ता नहीं मिला। |
| `NP-USER-0003` | 409 | warn | This account holds an oversight role; disabling it needs a change request approved by a quorum. | इस खाते के पास निगरानी भूमिका है; इसे निष्क्रिय करने के लिए कोरम-स्वीकृत परिवर्तन अनुरोध आवश्यक है। |

## Office & service registry

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-REG-0001` | 404 | info | Office not found. | कार्यालय नहीं मिला। |
| `NP-REG-0002` | 404 | info | Post not found. | पद नहीं मिला। |
| `NP-REG-0003` | 404 | info | Service not found. | सेवा नहीं मिली। |
| `NP-REG-0004` | 409 | warn | This cannot be removed while other records still refer to it. | इसे हटाया नहीं जा सकता क्योंकि अन्य रिकॉर्ड अभी भी इससे जुड़े हैं। |
| `NP-REG-0005` | 409 | info | This service code already exists here. | यह सेवा कोड यहाँ पहले से मौजूद है। |
| `NP-REG-0006` | 409 | info | This post already has a current holder. End that assignment first. | इस पद पर पहले से कोई पदधारी है। पहले उसकी नियुक्ति समाप्त करें। |

## Jurisdiction classification

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CLASS-0001` | 404 | info | Unknown classification axis. | अज्ञात वर्गीकरण अक्ष। |
| `NP-CLASS-0002` | 404 | info | Unknown value for this classification axis. | इस वर्गीकरण अक्ष के लिए अज्ञात मान। |
| `NP-CLASS-0003` | 400 | info | This axis allows more than one value and cannot be set this way. | यह अक्ष एक से अधिक मान स्वीकार करता है और इस तरह सेट नहीं किया जा सकता। |

## Organization directory

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-ORG-0001` | 404 | info | Organization entity not found. | संगठन संस्था नहीं मिली। |
| `NP-ORG-0002` | 409 | warn | This cannot be removed while other records still refer to it. | इसे हटाया नहीं जा सकता क्योंकि अन्य रिकॉर्ड अभी भी इससे जुड़े हैं। |
| `NP-ORG-0003` | 400 | info | A parent entity must be in the same or an ancestor node. | मूल संस्था उसी या पूर्वज क्षेत्र में होनी चाहिए। |

## Grievance intake

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-INTAKE-0001` | 404 | info | Grievance not found. | शिकायत नहीं मिली। |
| `NP-INTAKE-0002` | 400 | info | A grievance must target a known service or organization, or state a subject on its own. | शिकायत किसी ज्ञात सेवा या संगठन से जुड़ी होनी चाहिए, या अपना विषय स्पष्ट बताए। |
| `NP-INTAKE-0003` | 400 | info | That status change is not allowed from the current status. | वर्तमान स्थिति से यह बदलाव स्वीकार्य नहीं है। |
| `NP-INTAKE-0004` | 403 | info | Grievance intake is not switched on here yet. | शिकायत दर्ज करना अभी यहाँ सक्रिय नहीं है। |
| `NP-INTAKE-0005` | 400 | info | Only an authenticated citizen may file under their own identity; use ANONYMOUS otherwise. | केवल प्रमाणित नागरिक ही अपनी पहचान से दर्ज कर सकता है; अन्यथा गुमनाम विकल्प का उपयोग करें। |
| `NP-INTAKE-0006` | 400 | info | Please choose your ward or village, or tick "Not sure of the exact area". | कृपया अपना वार्ड या गाँव चुनें, या "सटीक क्षेत्र पता नहीं" चुनें। |
| `NP-INTAKE-0007` | 409 | warn | This request was already sent with different details. Start a new complaint instead. | यह अनुरोध अलग विवरण के साथ पहले ही भेजा जा चुका है। कृपया नई शिकायत शुरू करें। |
| `NP-INTAKE-0008` | 404 | info | No complaint matches that receipt. Check that you copied it completely. | इस रसीद से कोई शिकायत नहीं मिली। जाँचें कि आपने पूरी रसीद कॉपी की है। |
| `NP-INTAKE-0009` | 400 | info | The Idempotency-Key header must be 16 to 128 letters, digits, dashes or underscores. | Idempotency-Key हेडर में 16 से 128 अक्षर, अंक, डैश या अंडरस्कोर होने चाहिए। |
| `NP-INTAKE-0010` | 400 | info | That service is not offered in the chosen area. | चुने गए क्षेत्र में यह सेवा उपलब्ध नहीं है। |
| `NP-INTAKE-0011` | 409 | info | You are already a reporter on this complaint. | आप इस शिकायत में पहले से शामिल हैं। |
| `NP-INTAKE-0012` | 409 | info | This complaint is closed or merged and cannot be joined. File a new one if the problem is back. | यह शिकायत बंद या विलय हो चुकी है, इसमें शामिल नहीं हो सकते। समस्या फिर हो तो नई शिकायत दर्ज करें। |
| `NP-INTAKE-0013` | 409 | info | Attach a closure proof (photo, order or certificate) taken at the site before marking this resolved. | हल चिह्नित करने से पहले स्थल पर लिया गया समापन प्रमाण (फ़ोटो, आदेश या प्रमाण पत्र) जोड़ें। |
| `NP-INTAKE-0014` | 409 | info | The deadline cannot be paused or resumed in the complaint's current state. | शिकायत की वर्तमान स्थिति में समय-सीमा रोकी या फिर से शुरू नहीं की जा सकती। |
| `NP-INTAKE-0015` | 403 | info | The citizen has withdrawn consent to be contacted by offices. | नागरिक ने कार्यालयों द्वारा संपर्क की सहमति वापस ले ली है। |
| `NP-INTAKE-0016` | 400 | info | That locality is not in the chosen area. | यह मोहल्ला/कॉलोनी चुने गए क्षेत्र में नहीं है। |
| `NP-INTAKE-0017` | 400 | info | The security check did not complete. Please submit again. | सुरक्षा जाँच पूरी नहीं हुई। कृपया फिर से जमा करें। |

## Case engine

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CASE-0001` | 404 | info | Case not found. | मामला नहीं मिला। |
| `NP-CASE-0002` | 400 | info | That person cannot be assigned: no such active staff account. | उस व्यक्ति को सौंपा नहीं जा सकता: ऐसा कोई सक्रिय कर्मचारी खाता नहीं है। |
| `NP-CASE-0003` | 409 | info | This grievance is not awaiting closure confirmation. | यह शिकायत समापन पुष्टि की प्रतीक्षा में नहीं है। |
| `NP-CASE-0004` | 403 | info | Only the citizen who filed this grievance may confirm or dispute its closure. | इस शिकायत को दर्ज करने वाला नागरिक ही इसके समापन की पुष्टि या विवाद कर सकता है। |
| `NP-CASE-0005` | 410 | info | The window to confirm or dispute this closure has already passed. | इस समापन की पुष्टि या विवाद करने की समय-सीमा समाप्त हो चुकी है। |
| `NP-CASE-0006` | 409 | info | These complaints cannot be merged: one is already merged, closed, or they are the same complaint. | इन शिकायतों का विलय नहीं हो सकता: एक पहले से विलय या बंद है, या दोनों एक ही हैं। |
| `NP-CASE-0007` | 400 | info | Only complaints from the same area can be merged. | केवल एक ही क्षेत्र की शिकायतों का विलय हो सकता है। |
| `NP-CASE-0008` | 409 | info | This case cannot be transferred in its current state. | वर्तमान स्थिति में इस मामले को स्थानांतरित नहीं किया जा सकता। |
| `NP-CASE-0009` | 400 | info | Target area must differ from the current area. | लक्ष्य क्षेत्र वर्तमान क्षेत्र से भिन्न होना चाहिए। |
| `NP-CASE-0010` | 409 | info | This partner department is already attached to the case. | यह सहयोगी विभाग पहले से इस मामले से जुड़ा है। |

## Official accountability & leadership reporting

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-ACC-0001` | 404 | info | Notice not found. | नोटिस नहीं मिला। |
| `NP-ACC-0002` | 400 | info | That person cannot be given a notice: no such active staff account. | उस व्यक्ति को नोटिस नहीं दिया जा सकता: ऐसा कोई सक्रिय कर्मचारी खाता नहीं है। |
| `NP-ACC-0003` | 409 | info | This notice is not in a state that allows that action. | यह नोटिस इस कार्रवाई की अनुमति देने वाली स्थिति में नहीं है। |
| `NP-ACC-0004` | 403 | info | Only the officer this notice concerns may reply to or appeal it. | इस नोटिस से संबंधित अधिकारी ही इसका उत्तर या अपील दे सकता है। |
| `NP-ACC-0005` | 410 | info | The window to reply to this notice has already passed. | इस नोटिस का उत्तर देने की समय-सीमा समाप्त हो चुकी है। |
| `NP-ACC-0006` | 400 | info | Unknown or inactive pull reason code. | अज्ञात या निष्क्रिय पुल कारण कोड। |

## Citizen identity

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CIT-0001` | 403 | info | Citizen self-service is not switched on here yet. | नागरिक स्व-सेवा अभी यहाँ सक्रिय नहीं है। |
| `NP-CIT-0002` | 400 | info | Enter a valid 10-digit mobile number. | एक मान्य 10 अंकों का मोबाइल नंबर दर्ज करें। |
| `NP-CIT-0003` | 401 | warn | The code is incorrect or has expired. Request a new one. | कोड गलत है या समाप्त हो गया है। नया कोड माँगें। |
| `NP-CIT-0004` | 429 | warn | Too many attempts for this code. Request a new one. | इस कोड के लिए बहुत अधिक प्रयास। नया कोड माँगें। |
| `NP-CIT-0005` | 403 | warn | This citizen account is disabled. | यह नागरिक खाता निष्क्रिय है। |
| `NP-CIT-0006` | 401 | info | Your session has expired. Please verify your mobile number again. | आपका सत्र समाप्त हो गया है। कृपया अपना मोबाइल नंबर फिर से सत्यापित करें। |
| `NP-CIT-0007` | 401 | warn | This session was signed out. | यह सत्र साइन आउट कर दिया गया था। |
| `NP-CIT-0008` | 401 | info | Please verify your mobile number to continue. | जारी रखने के लिए कृपया अपना मोबाइल नंबर सत्यापित करें। |
| `NP-CIT-0009` | 503 | error | Could not send the verification code right now. Please try again shortly. | अभी सत्यापन कोड नहीं भेजा जा सका। कृपया थोड़ी देर बाद प्रयास करें। |

## Audit ledger

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-AUDIT-0001` | 500 | fatal | The audit log failed an integrity check. | ऑडिट लॉग अखंडता जाँच में विफल रहा। |
| `NP-AUDIT-0002` | 500 | error | The action could not be recorded in the audit log, so it was not performed. | कार्य ऑडिट लॉग में दर्ज नहीं हो सका, इसलिए नहीं किया गया। |
| `NP-AUDIT-0003` | 500 | error | Audit checkpoint signature is invalid. | ऑडिट चेकपॉइंट हस्ताक्षर अमान्य है। |

## Background worker

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-WORK-0001` | 500 | error | Background job failed. | पृष्ठभूमि कार्य विफल रहा। |
| `NP-WORK-0002` | 500 | error | Audit relay failed. | ऑडिट रिले विफल रहा। |
| `NP-WORK-0003` | 500 | error | Audit checkpoint signing failed. | ऑडिट चेकपॉइंट हस्ताक्षर विफल रहा। |

## Evidence and media

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-MEDIA-0001` | 404 | info | File not found. | फ़ाइल नहीं मिली। |
| `NP-MEDIA-0002` | 400 | info | This file type is not allowed. Use a photo (JPEG, PNG), a PDF, an MP4 video or an M4A/Opus audio clip. | यह फ़ाइल प्रकार स्वीकार्य नहीं है। फ़ोटो (JPEG, PNG), PDF, MP4 वीडियो या M4A/Opus ऑडियो का उपयोग करें। |
| `NP-MEDIA-0003` | 413 | info | The file is too large. | फ़ाइल बहुत बड़ी है। |
| `NP-MEDIA-0004` | 422 | warn | The file content does not match its type. | फ़ाइल की सामग्री उसके प्रकार से मेल नहीं खाती। |
| `NP-MEDIA-0005` | 422 | warn | This file failed the safety check and was not accepted. | यह फ़ाइल सुरक्षा जाँच में विफल रही और स्वीकार नहीं की गई। |
| `NP-MEDIA-0006` | 403 | info | This link has expired. Open the file again from the complaint. | यह लिंक समाप्त हो गया है। शिकायत से फ़ाइल दोबारा खोलें। |
| `NP-MEDIA-0007` | 409 | info | This file is not in a state that allows that action. | इस फ़ाइल की वर्तमान स्थिति में यह कार्य संभव नहीं है। |
| `NP-MEDIA-0008` | 403 | info | You cannot attach files to this complaint. | आप इस शिकायत में फ़ाइल नहीं जोड़ सकते। |
| `NP-MEDIA-0009` | 400 | info | Without your name you can attach photos only (JPEG or PNG), so that no hidden details identify you. | बिना नाम के आप केवल फ़ोटो (JPEG या PNG) जोड़ सकते हैं, ताकि कोई छिपी जानकारी आपकी पहचान न बताए। |
| `NP-MEDIA-0010` | 503 | error | Files cannot be checked right now. Please try again shortly. | अभी फ़ाइलों की जाँच नहीं हो पा रही है। कृपया थोड़ी देर बाद प्रयास करें। |
| `NP-MEDIA-0011` | 409 | info | This complaint already has the maximum number of files. | इस शिकायत में पहले से अधिकतम फ़ाइलें हैं। |

## Notifications

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-NOTIFY-0001` | 400 | info | Those notification settings are not valid. | ये सूचना सेटिंग मान्य नहीं हैं। |
| `NP-NOTIFY-0002` | 500 | warn | No message template exists for this event; it was not sent. | इस घटना के लिए संदेश टेम्पलेट नहीं है; संदेश नहीं भेजा गया। |

## Consent and data rights

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CONSENT-0001` | 404 | info | No privacy notice is published yet. | अभी कोई गोपनीयता सूचना प्रकाशित नहीं है। |
| `NP-CONSENT-0002` | 400 | info | Unknown consent purpose. | अज्ञात सहमति उद्देश्य। |
| `NP-CONSENT-0003` | 404 | info | Request not found. | अनुरोध नहीं मिला। |
| `NP-CONSENT-0004` | 409 | info | This request has already been decided. | इस अनुरोध पर पहले ही निर्णय हो चुका है। |
| `NP-CONSENT-0005` | 409 | info | You already have an open request of this kind. | इस प्रकार का आपका एक अनुरोध पहले से खुला है। |
| `NP-CONSENT-0007` | 404 | info | Complaint about the platform not found. | प्लेटफ़ॉर्म संबंधी शिकायत नहीं मिली। |
| `NP-CONSENT-0008` | 404 | info | Legal order not found. | कानूनी आदेश नहीं मिला। |
| `NP-CONSENT-0009` | 409 | info | This legal order already has a recorded outcome. | इस कानूनी आदेश का परिणाम पहले ही दर्ज है। |
| `NP-CONSENT-0006` | 400 | info | That notice version is not the current one. Reload the page and read the latest notice. | यह सूचना संस्करण वर्तमान नहीं है। पृष्ठ दोबारा खोलें और नवीनतम सूचना पढ़ें। |

## Statutory appeals

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-APPEAL-0001` | 404 | info | Appeal not found. | अपील नहीं मिली। |
| `NP-APPEAL-0002` | 400 | info | Only complaints about a notified service can be appealed under the service guarantee Act. | सेवा गारंटी अधिनियम के तहत केवल अधिसूचित सेवा से जुड़ी शिकायत पर अपील हो सकती है। |
| `NP-APPEAL-0003` | 400 | info | An appeal can be filed only after the legal time limit has passed or the application was rejected, and within the appeal window. | अपील केवल कानूनी समय-सीमा बीतने या आवेदन अस्वीकार होने के बाद, और अपील अवधि के भीतर ही की जा सकती है। |
| `NP-APPEAL-0004` | 409 | info | An appeal at this level already exists for this complaint. | इस शिकायत पर इस स्तर की अपील पहले से है। |
| `NP-APPEAL-0005` | 403 | info | Only the person who filed the complaint can appeal it. | केवल शिकायतकर्ता ही अपील कर सकता है। |
| `NP-APPEAL-0006` | 409 | warn | The appellate post is vacant; the appeal has been sent to the district for assignment. | अपीलीय पद रिक्त है; अपील नियुक्ति के लिए ज़िले को भेजी गई है। |
| `NP-APPEAL-0007` | 409 | info | An order has already been recorded for this appeal. Orders cannot be changed. | इस अपील पर आदेश पहले ही दर्ज हो चुका है। आदेश बदले नहीं जा सकते। |
| `NP-APPEAL-0008` | 400 | info | A second appeal needs a decided or overdue first appeal. | दूसरी अपील के लिए पहली अपील का निर्णय या उसकी समय-सीमा बीतना आवश्यक है। |
| `NP-APPEAL-0009` | 400 | info | No appeal rules are loaded for this service. The district must load them before appeals can be filed. | इस सेवा के लिए अपील नियम लोड नहीं हैं। अपील से पहले ज़िले को नियम लोड करने होंगे। |

## AI gateway

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-AI-0001` | 409 | info | This AI feature is switched off for this area. | यह एआई सुविधा इस क्षेत्र में बंद है। |
| `NP-AI-0002` | 502 | warn | The AI model did not answer. Please carry on without it. | एआई मॉडल ने उत्तर नहीं दिया। कृपया इसके बिना आगे बढ़ें। |
| `NP-AI-0003` | 500 | error | The AI model is not set up correctly on the server (address not allowed or key missing). | सर्वर पर एआई मॉडल सही ढंग से सेट नहीं है (पता अनुमत नहीं या कुंजी नहीं)। |
| `NP-AI-0004` | 400 | info | This AI feature needs different input. | इस एआई सुविधा को अलग इनपुट चाहिए। |

## Data sources and integrations

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-INTEG-0001` | 404 | info | No such connector. | ऐसा कोई कनेक्टर नहीं है। |
| `NP-INTEG-0002` | 500 | warn | The data source address is not allowed on this server. | इस सर्वर पर डेटा स्रोत का पता अनुमत नहीं है। |
| `NP-INTEG-0003` | 502 | warn | The data source could not be read. The run is logged. | डेटा स्रोत पढ़ा नहीं जा सका। यह दर्ज है। |
| `NP-INTEG-0004` | 409 | info | This connector is switched off. Switch it on by a change request first. | यह कनेक्टर बंद है। पहले परिवर्तन अनुरोध से इसे चालू करें। |

## Privacy-preserving aggregation

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-AGG-0001` | 403 | info | Counts below the privacy threshold (20 distinct cases) are suppressed. | गोपनीयता सीमा (20 अलग मामलों) से कम आँकड़े प्रदर्शित नहीं किए जाते। |
| `NP-AGG-0002` | 422 | warn | Aggregate batch signature or Merkle root verification failed. | समेकित बैच हस्ताक्षर या मर्कल रूट सत्यापन विफल रहा। |

## Data Mover and federation

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-MOVER-0001` | 404 | info | Movement envelope not found. | डेटा मूवर लिफाफा नहीं मिला। |
| `NP-MOVER-0002` | 403 | warn | Envelope signature is invalid, expired, or from an untrusted sender. | लिफाफे का हस्ताक्षर अमान्य, समाप्त या अविश्वसनीय प्रेषक से है। |
| `NP-MOVER-0003` | 403 | warn | Replaying a dead-letter movement requires approval from a second operator. | डेड-लेटर मूवमेंट को दोबारा चलाने के लिए दूसरे ऑपरेटर की स्वीकृति आवश्यक है। |
| `NP-MOVER-0004` | 502 | warn | Destination peer host is not allowed or unreachable. | गंतव्य सहकर्मी पता अनुमत नहीं है या उस तक पहुँच नहीं हो सकी। |

## State and national hub

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-HUB-0001` | 403 | warn | Sender pod is not active on the hub roster. | प्रेषक पॉड हब रोस्टर में सक्रिय नहीं है। |
| `NP-HUB-0002` | 422 | warn | Hub ingestion failed cryptographic verification. | हब इनजेशन क्रिप्टोग्राफ़िक सत्यापन में विफल रहा। |
| `NP-HUB-0003` | 409 | info | This batch or checkpoint sequence has already been anchored. | यह बैच या चेकपॉइंट क्रम पहले से दर्ज है। |
| `NP-HUB-0004` | 404 | info | Drill-down request not found. | ड्रिल-डाउन अनुरोध नहीं मिला। |

## Civic bridge and unanswered ledger

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-BRIDGE-0001` | 404 | info | Official bridge channel not found. | आधिकारिक ब्रिज चैनल नहीं मिला। |
| `NP-BRIDGE-0002` | 404 | info | Bridge submission pack not found. | ब्रिज सबमिशन पैक नहीं मिला। |
| `NP-BRIDGE-0003` | 409 | info | An official reference is already recorded for this pack. | इस पैक के लिए आधिकारिक संदर्भ पहले से दर्ज है। |
| `NP-BRIDGE-0004` | 400 | info | Explicit citizen consent is required to record a bridge pack. | ब्रिज पैक दर्ज करने के लिए नागरिक की स्पष्ट सहमति आवश्यक है। |

## Constituency and geography overlay

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-GEO-0001` | 404 | info | Election area or representative not found. | निर्वाचन क्षेत्र या जनप्रतिनिधि नहीं मिला। |
| `NP-GEO-0002` | 400 | info | Overlap share sum across nodes is out of valid range. | नोड्स पर क्षेत्र का अनुपात मान्य सीमा से बाहर है। |

## Party realm and representative desk

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-PARTY-0001` | 404 | info | Party unit, worker assignment, or contact request not found. | दल इकाई, कार्यकर्ता असाइनमेंट या संपर्क अनुरोध नहीं मिला। |
| `NP-PARTY-0002` | 403 | warn | Action forbidden: assisted agents and representatives cannot view unconsented citizen contact details. | कार्रवाई वर्जित: बिना सहमति के नागरिक का संपर्क विवरण देखना अनुमत नहीं है। |
| `NP-PARTY-0003` | 409 | info | A contact request or worker record already exists. | संपर्क अनुरोध या कार्यकर्ता अभिलेख पहले से मौजूद है। |

## Election Model Code of Conduct overlay

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-MCC-0001` | 422 | warn | Election order bundle failed threshold cryptographic verification. | निर्वाचन आदेश बंडल थ्रेशोल्ड क्रिप्टोग्राफ़िक सत्यापन में विफल रहा। |
| `NP-MCC-0002` | 403 | warn | Action temporarily blocked or held under an active election Model Code of Conduct order. | सक्रिय आदर्श आचार संहिता आदेश के कारण यह कार्रवाई अस्थायी रूप से रोकी गई है। |
| `NP-MCC-0003` | 400 | info | Invariant civic features (intake, emergency, whistleblower, data rights, case handling) cannot be restricted. | आवश्यक नागरिक सुविधाएँ (शिकायत, आपात, व्हिसलब्लोअर, डेटा अधिकार, निस्तारण) प्रतिबंधित नहीं की जा सकतीं। |

## Civic Oversight Councils

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-GOV-0001` | 404 | info | Council, seat, member, meeting, decision, or appeal not found. | परिषद, सीट, सदस्य, बैठक, निर्णय या अपील नहीं मिली। |
| `NP-GOV-0002` | 400 | info | Citizen seats on every oversight council must be at least equal to party seats combined. | प्रत्येक निगरानी परिषद में नागरिक सीटें सभी दल सीटों के योग के कम से कम बराबर होनी चाहिए। |
| `NP-GOV-0003` | 409 | info | Council decision has not met cross-group quorum across all active seat groups. | परिषद निर्णय को सभी सक्रिय समूहों में अंतर-समूह कोरम प्राप्त नहीं हुआ है। |
| `NP-GOV-0004` | 403 | warn | Conflict of interest or separation-of-roles rule prevents this council action or appointment. | हितों के टकराव या भूमिका-पृथक्करण नियम के कारण यह परिषद कार्रवाई अनुमत नहीं है। |

## Public forum, Jan Sunwai and moderation

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-FORUM-0001` | 404 | info | Forum thread, post, formal question, hearing, or community need not found. | मंच सूत्र, पोस्ट, औपचारिक प्रश्न, जन सुनवाई या सामुदायिक आवश्यकता नहीं मिली। |
| `NP-FORUM-0002` | 403 | warn | Moderation appeals must be decided by a different moderator than the original decider. | मॉडरेशन अपील पर निर्णय मूल निर्णयकर्ता से भिन्न मध्यस्थ द्वारा ही लिया जाना चाहिए। |
| `NP-FORUM-0003` | 409 | info | Question already answered, duplicate vote/slot, or hearing capacity reached. | प्रश्न का उत्तर पहले ही दिया जा चुका है, या जन सुनवाई की क्षमता पूर्ण हो चुकी है। |
| `NP-FORUM-0004` | 403 | warn | Party-tagged forum posts are paused during an active election MCC order. | सक्रिय निर्वाचन आचार संहिता के दौरान दल-टैग पोस्ट अस्थायी रूप से रोके गए हैं। |

## Bilingual training and certification

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-LEARN-0001` | 404 | info | Training course not found. | प्रशिक्षण पाठ्यक्रम नहीं मिला। |

## Public works and contractors

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-WORKS-0001` | 404 | info | Contractor, work contract, inspection, or penalty not found. | ठेकेदार, कार्य अनुबंध, निरीक्षण या जुर्माना नहीं मिला। |
| `NP-WORKS-0002` | 409 | warn | Contractor is currently debarred and cannot be awarded new work. | यह ठेकेदार प्रतिबंधित (डीबार) है और इसे नया कार्य नहीं दिया जा सकता। |
| `NP-WORKS-0003` | 403 | warn | Penalty or debarment order requires approval from a second independent officer. | जुर्माने या प्रतिबंध आदेश के लिए दूसरे स्वतंत्र अधिकारी की स्वीकृति आवश्यक है। |

## Ground-truthing and social audits

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-GROUND-0001` | 404 | info | Ground audit task, report, or social audit record not found. | ग्राउंड ऑडिट कार्य, रिपोर्ट या सामाजिक अंकेक्षण अभिलेख नहीं मिला। |
| `NP-GROUND-0002` | 409 | info | An active ground verification verdict has already been submitted for this task. | इस कार्य के लिए सक्रिय सत्यापन निर्णय पहले ही दर्ज किया जा चुका है। |
| `NP-GROUND-0003` | 400 | info | Ground audit submission window is closed or reporter self-reporting is barred. | सत्यापन अवधि समाप्त हो चुकी है या स्व-रिपोर्टिंग वर्जित है। |

## Integrity, quarantine and anti-retaliation

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-INTG-0001` | 404 | info | Integrity cluster, label, quarantine record, or report not found. | सत्यनिष्ठा क्लस्टर, लेबल, क्वारंटीन या रिपोर्ट नहीं मिली। |
| `NP-INTG-0002` | 400 | info | A FALSE label requires an evidence reference and a closed citizen reply window. | FALSE लेबल के लिए साक्ष्य संदर्भ और उत्तर अवधि की समाप्ति आवश्यक है। |
| `NP-INTG-0003` | 403 | warn | Integrity label appeals must be decided by an independent reviewer. | लेबल अपील पर निर्णय किसी स्वतंत्र समीक्षक द्वारा ही लिया जा सकता है। |

## Emergency fast lane

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-EMERG-0001` | 404 | info | Emergency dispatch event not found. | आपातकालीन प्रेषण घटना नहीं मिली। |

## Whistleblower encrypted dropbox

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-DROP-0001` | 404 | info | Whistleblower dropbox report or receipt secret not found. | व्हिसलब्लोअर ड्रॉपबॉक्स रिपोर्ट या रसीद गुप्त कुंजी नहीं मिली। |

## Citizen application file tracker

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-FILES-0001` | 404 | info | Tracked application file not found. | ट्रैक किया गया आवेदन नहीं मिला। |

## Official Vault and HRMS feed

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-VAULT-0001` | 404 | info | Officer vault record or transfer package not found. | अधिकारी वॉल्ट अभिलेख या स्थानांतरण पैकेज नहीं मिला। |
| `NP-VAULT-0002` | 422 | warn | Vault hash-chain or transfer package Merkle verification failed. | वॉल्ट हैश-शृंखला या मर्कल सत्यापन विफल रहा। |

## Civic polls and surveys

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-POLL-0001` | 404 | info | Poll not found. | सर्वेक्षण नहीं मिला। |
| `NP-POLL-0002` | 403 | warn | Poll cannot be published without neutrality review or while still open. | तटस्थता समीक्षा के बिना या खुला रहते सर्वेक्षण परिणाम प्रकाशित नहीं हो सकते। |
| `NP-POLL-0003` | 409 | info | Duplicate response nullifier or privacy threshold (k=20) not met. | दोहराया गया उत्तर नलीफायर या गोपनीयता सीमा (k=20) पूरी नहीं हुई। |

## Public action records and snapshots

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-PUB-0001` | 403 | warn | Public action record publishing is paused during active MCC silence periods. | सक्रिय आचार संहिता शांति अवधि के दौरान सार्वजनिक प्रकाशन अस्थायी रूप से रोका गया है। |

## Omnichannel messaging and IVR

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CHAN-0001` | 404 | info | Channel session not found. | चैनल सत्र नहीं मिला। |

## Crisis mode and relief resources

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CRISIS-0001` | 404 | info | Crisis activation or relief transfer not found. | आपदा सक्रियण या राहत अंतरण नहीं मिला। |

## BIZ

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-BIZ-0001` | 404 | info | Business or MSME case not found. | व्यापार या MSME मामला नहीं मिला। |
| `NP-BIZ-0002` | 409 | info | This status change is not allowed for the current business case state. | वर्तमान व्यापार मामले की स्थिति में यह परिवर्तन अनुमत नहीं है। |
| `NP-BIZ-0003` | 502 | warn | India Post PIN code lookup failed or returned no post offices. | इंडिया पोस्ट पिन कोड खोज विफल रही या कोई डाकघर नहीं मिला। |
| `NP-BIZ-0004` | 403 | info | Only the business filer may submit clarification or confirm closure. | केवल दर्ज करने वाला व्यवसाय ही स्पष्टीकरण दे या समापन की पुष्टि कर सकता है। |

## CRIME

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CRIME-0001` | 404 | info | Crime or suspicious activity report not found. | अपराध या संदिग्ध गतिविधि रिपोर्ट नहीं मिली। |
| `NP-CRIME-0002` | 409 | info | This status change is not allowed for the current crime report state. | वर्तमान रिपोर्ट स्थिति में यह परिवर्तन अनुमत नहीं है। |

## JUD

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-JUD-0001` | 404 | info | Court or legal aid request not found. | न्यायालय या विधिक सहायता अनुरोध नहीं मिला। |

## SIM

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-SIM-0001` | 400 | info | Simulation payload or target configuration is invalid. | सिमुलेशन पेलोड या लक्ष्य कॉन्फ़िगरेशन अमान्य है। |
| `NP-SIM-0002` | 404 | info | Simulation scenario not found. | सिमुलेशन परिदृश्य नहीं मिला। |
| `NP-SIM-0003` | 409 | warn | Simulation or configuration change conflicts with parent mandate or module dependencies. | सिमुलेशन या कॉन्फ़िगरेशन परिवर्तन अभिभावक आदेश या मॉड्यूल निर्भरताओं से टकराता है। |

## RET

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-RET-0001` | 409 | warn | Legal hold or active preservation order blocks disposal of this record. | विधिक होल्ड या संरक्षण आदेश के कारण इस अभिलेख का निपटान अवरुद्ध है। |
| `NP-RET-0002` | 403 | warn | Disposal requires an independent approver (separation of duties). | निपटान के लिए एक स्वतंत्र अनुमोदक आवश्यक है (कर्तव्यों का पृथक्करण)। |
| `NP-RET-0003` | 404 | info | Retention item or disposal request not found. | धारण अभिलेख या निपटान अनुरोध नहीं मिला। |

## OFF

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-OFF-0001` | 404 | info | Officer profile or posting record not found. | अधिकारी प्रोफ़ाइल या पदस्थापन अभिलेख नहीं मिला। |
| `NP-OFF-0002` | 409 | info | Duplicate employee code or cyclic reporting officer hierarchy detected. | डुप्लिकेट कर्मचारी कोड या चक्रीय रिपोर्टिंग अधिकारी पदानुक्रम पाया गया। |

## VAC

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-VAC-0001` | 404 | info | Vacancy notification record not found. | रिक्ति अधिसूचना अभिलेख नहीं मिला। |
| `NP-VAC-0002` | 400 | info | Advertised vacancies cannot exceed sanctioned strength, or closing date is invalid. | विज्ञापित रिक्तियाँ स्वीकृत पदों से अधिक नहीं हो सकतीं, या अंतिम तिथि अमान्य है। |

## COC

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-COC-0001` | 409 | warn | Council decisions cannot be marked valid until mandatory quorum is achieved. | अनिवार्य कोरम पूरा होने तक परिषद के निर्णय वैध नहीं माने जा सकते। |
| `NP-COC-0002` | 404 | info | Council member, meeting, attendance, or decision action record not found. | परिषद सदस्य, बैठक, उपस्थिति या निर्णय कार्यवाही अभिलेख नहीं मिला। |
| `NP-COC-0003` | 403 | warn | Vote records are immutable and can only be amended through an authorised correction record. | मतदान अभिलेख अपरिवर्तनीय हैं और केवल अधिकृत सुधार प्रविष्टि द्वारा संशोधित किए जा सकते हैं। |

## JAN

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-JAN-0001` | 400 | info | Selected hearing date or time slot is in the past or invalid. | चयनित जनसुनवाई तिथि या समय स्लॉट अतीत में है या अमान्य है। |
| `NP-JAN-0002` | 409 | info | Selected hearing slot or presiding officer is already booked at that time. | चयनित जनसुनवाई स्लॉट या पीठासीन अधिकारी उस समय पहले से आरक्षित हैं। |

## JIT

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-JIT-0001` | 400 | info | Reason, business justification, scope, and expiry duration are mandatory for JIT access. | JIT पहुँच के लिए कारण, व्यावसायिक औचित्य, क्षेत्र और अवधि अनिवार्य हैं। |
| `NP-JIT-0002` | 403 | warn | Requesters cannot approve their own elevated or break-glass access request. | अनुरोधकर्ता स्वयं के उच्चाधिकार या ब्रेक-ग्लास अनुरोध को स्वीकृत नहीं कर सकते। |
| `NP-JIT-0003` | 404 | info | JIT access request not found or already expired. | JIT पहुँच अनुरोध नहीं मिला या पहले ही समाप्त हो चुका है। |

## MDM

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-MDM-0001` | 409 | info | Duplicate master data record detected; reference or merge the canonical record instead. | डुप्लिकेट मास्टर डेटा अभिलेख पाया गया; कृपया मानक अभिलेख संदर्भित या विलय करें। |
| `NP-MDM-0002` | 404 | info | Master data record not found. | मास्टर डेटा अभिलेख नहीं मिला। |

## WFE

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-WFE-0001` | 400 | info | Workflow validation failed (cycles, unreachable states, or missing approvals/completions). | वर्कफ़्लो सत्यापन विफल रहा (चक्र, अप्राप्य स्थितियाँ, या अनुपस्थित अनुमोदन/पूर्णता)। |
| `NP-WFE-0002` | 404 | info | Workflow definition or instance not found. | वर्कफ़्लो परिभाषा या उदाहरण नहीं मिला। |

## FRM

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-FRM-0001` | 400 | info | Dynamic form definition or field validation rules are invalid. | डायनामिक फ़ॉर्म परिभाषा या फ़ील्ड सत्यापन नियम अमान्य हैं। |
| `NP-FRM-0002` | 404 | info | Form definition or version not found. | फ़ॉर्म परिभाषा या संस्करण नहीं मिला। |

## ARCH

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-ARCH-0001` | 404 | info | Architecture diagram or change plan not found. | आर्किटेक्चर आरेख या परिवर्तन योजना नहीं मिली। |
| `NP-ARCH-0002` | 409 | warn | Architecture change plan requires technical, business, and security approvals before deployment. | तैनाती से पहले तकनीकी, व्यावसायिक और सुरक्षा अनुमोदन आवश्यक हैं। |

## ANA

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-ANA-0001` | 400 | info | Analytics filter window or export format is invalid. | विश्लेषण फ़िल्टर अवधि या निर्यात प्रारूप अमान्य है। |

## Web console (client side)

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CLIENT-0001` | — | warn | The server could not be reached. Check your connection. | सर्वर से संपर्क नहीं हो सका। कनेक्शन जाँचें। |
| `NP-CLIENT-0002` | — | error | A UI rendering failure occurred on this view. Share the Diagnostic ID with support. | इस दृश्य में एक UI रेंडरिंग त्रुटि हुई। कृपया डायग्नोस्टिक आईडी सहायता टीम के साथ साझा करें। |

## VAC

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-VAC-0003` | 409 | info | This recruitment stage transition is not permitted or mandatory prerequisites are missing. | यह भर्ती चरण परिवर्तन अनुमत नहीं है या अनिवार्य पूर्वापेक्षाएँ अधूरी हैं। |

## JIT

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-JIT-0004` | 403 | warn | Selected or acting approver does not hold an authorized approver role for this JIT request. | चयनित या कार्यवाहक अनुमोदक के पास इस JIT अनुरोध के लिए अधिकृत भूमिका नहीं है। |

## Organization directory

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-ORG-0004` | 409 | warn | Active dependent offices, services, vacancies, officers, or grievances block archival without reassignment. | सक्रिय आश्रित कार्यालय, सेवाएँ, रिक्तियाँ, अधिकारी या शिकायतें बिना पुनः आवंटन के अभिलेखन रोकती हैं। |

## Office & service registry

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-REG-0007` | 409 | info | Closure location is outside the configured service geofence radius; supervisor exception approval is required. | समापन स्थान निर्धारित सेवा जियोफ़ेंस त्रिज्या से बाहर है; पर्यवेक्षक अपवाद स्वीकृति आवश्यक है। |
| `NP-REG-0008` | 400 | info | Invalid Indian PIN code or jurisdiction hierarchy mismatch. | अमान्य भारतीय पिन कोड या क्षेत्राधिकार पदानुक्रम असंगति। |

## Case engine

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CASE-0011` | 409 | info | This responder task action or transition is invalid from the current workflow state. | वर्तमान कार्यप्रवाह स्थिति से यह उत्तरदायी कार्रवाई या परिवर्तन अमान्य है। |
| `NP-CASE-0012` | 400 | info | Invalid escalation ladder configuration or circular routing detected. | अमान्य वृद्धि सीढ़ी कॉन्फ़िगरेशन या चक्रीय रूटिंग पाई गई। |

## HIER

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-HIER-0001` | 400 | info | Invalid hierarchy parent-child relationship or tier boundary. | अमान्य पदानुक्रम माता-पिता/संतान संबंध या स्तर सीमा। |

## Notifications

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-NOTIFY-0003` | 503 | warn | Notification channel provider is not configured or awaiting verified external credentials. | सूचना चैनल प्रदाता कॉन्फ़िगर नहीं है या बाह्य सत्यापित क्रेडेंशियल की प्रतीक्षा में है। |

## AI gateway

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-AI-0005` | 403 | warn | AI guardrail or classification policy blocked external model egress for this request. | AI गार्डरेल या वर्गीकरण नीति ने इस अनुरोध के लिए बाह्य मॉडल प्रेषण को रोक दिया। |

## Data sources and integrations

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-INTEG-0005` | 502 | warn | Integration health probe or external sync verification failed. | एकीकरण स्वास्थ्य जाँच या बाह्य सिंक सत्यापन विफल रहा। |

## State and national hub

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-HUB-0005` | 400 | warn | POD onboarding certificate or mTLS trust configuration failed validation. | POD ऑनबोर्डिंग प्रमाणपत्र या mTLS विश्वास विन्यास सत्यापन विफल रहा। |

## Citizen identity

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-CIT-0010` | 409 | warn | Civil death registration not found, duplicate certificate, or approval separation violated. | मृत्यु पंजीकरण नहीं मिला, डुप्लिकेट प्रमाणपत्र है, या अनुमोदन पृथक्करण नियम का उल्लंघन हुआ। |

## Workflow end states

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-FLOW-0001` | 409 | info | This case is already at the highest escalation level; it cannot be escalated further. | यह मामला पहले से उच्चतम वृद्धि स्तर पर है; इसे और आगे नहीं बढ़ाया जा सकता। |
| `NP-FLOW-0002` | 409 | info | The permitted number of deadline extensions for this case has been used up. | इस मामले के लिए अनुमत समय-सीमा विस्तार की संख्या समाप्त हो चुकी है। |
| `NP-FLOW-0003` | 403 | warn | A deadline extension cannot be approved by the officer who requested it. | समय-सीमा विस्तार को वही अधिकारी स्वीकृत नहीं कर सकता जिसने इसका अनुरोध किया था। |
| `NP-FLOW-0004` | 409 | info | This case must be resolved or rejected before it can be closed. | इस मामले को बंद करने से पहले इसका निस्तारण या अस्वीकरण आवश्यक है। |
| `NP-FLOW-0005` | 403 | warn | Only a supervisory officer may close a case. | केवल पर्यवेक्षी अधिकारी ही किसी मामले को बंद कर सकता है। |
| `NP-FLOW-0006` | 500 | error | A background lifecycle sweep could not complete. | पृष्ठभूमि जीवनचक्र सफ़ाई पूरी नहीं हो सकी। |

## Demo and sample data

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-DEMO-0001` | 404 | info | Demo sign-in identities are not available on this server. | इस सर्वर पर डेमो साइन-इन पहचान उपलब्ध नहीं है। |
| `NP-DEMO-0002` | 409 | warn | This record is demonstration data and must not be published or cited as an official figure. | यह रिकॉर्ड प्रदर्शन (डेमो) डेटा है और इसे आधिकारिक आँकड़े के रूप में प्रकाशित या उद्धृत नहीं किया जा सकता। |

## Security hardening

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-SEC-0001` | 403 | warn | This record belongs to an area outside your jurisdiction. | यह अभिलेख आपके क्षेत्राधिकार से बाहर के क्षेत्र का है। |
| `NP-SEC-0002` | 403 | info | Open this report with the tracking receipt you were given, not the reference number alone. | इस रिपोर्ट को केवल संदर्भ संख्या से नहीं, आपको दी गई ट्रैकिंग रसीद से खोलें। |
| `NP-SEC-0003` | 502 | warn | That address is not an approved outbound destination. | यह पता स्वीकृत बाह्य गंतव्य नहीं है। |
| `NP-SEC-0004` | 403 | warn | You cannot change your own clearance or access attributes; an independent approver must. | आप अपनी स्वयं की अनुमति-श्रेणी या पहुँच विशेषताएँ नहीं बदल सकते; स्वतंत्र अनुमोदक आवश्यक है। |
| `NP-SEC-0005` | 415 | info | Hidden location and device data cannot be removed from this file type, so it cannot be attached anonymously. Send a JPEG, PNG or WebP image instead. | इस फ़ाइल प्रकार से छिपा हुआ स्थान व उपकरण डेटा नहीं हटाया जा सकता, इसलिए इसे गुमनाम रूप से नहीं जोड़ा जा सकता। कृपया JPEG, PNG या WebP चित्र भेजें। |
| `NP-SEC-0006` | 400 | warn | A remote endpoint cannot be registered as a local in-pod model; raise a quorum change request instead. | दूरस्थ एंडपॉइंट को स्थानीय इन-पॉड मॉडल के रूप में पंजीकृत नहीं किया जा सकता; इसके लिए कोरम परिवर्तन अनुरोध करें। |

## Unexpected

| Code | HTTP | Log level | English | Hindi |
| --- | --- | --- | --- | --- |
| `NP-INT-0001` | 500 | error | Something went wrong. The incident has been logged. | कुछ गड़बड़ हुई। घटना दर्ज कर ली गई है। |
