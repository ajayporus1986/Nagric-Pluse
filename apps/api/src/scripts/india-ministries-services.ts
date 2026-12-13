/**
 * Comprehensive directory of Indian Ministries, Tax/Revenue Departments,
 * Regulators, Municipal Bodies, Panchayati Raj Bodies, Judiciary Courts,
 * and Statutory Citizen & Business Services across ALL administrative levels:
 *   National -> State/UT -> District -> Tehsil/Taluka -> Block -> Gram Panchayat -> Municipal Ward / Village.
 */

export interface EntitySeed {
  nodeId: string;
  kind: string;
  entityLevel: 'CENTRAL' | 'STATE' | 'DISTRICT' | 'LOCAL';
  canonicalCode: string;
  nameEn: string;
  nameHi: string;
  contactEn: string;
  contactHi: string;
}

export interface ServiceSeed {
  nodeId: string;
  code: string;
  canonicalCode: string;
  nameEn: string;
  nameHi: string;
  departmentEn: string;
  departmentHi: string;
  slaDays: number;
}

export interface CourtSeed {
  nodeId: string;
  courtTier:
    | 'SUPREME_COURT' | 'HIGH_COURT' | 'DISTRICT_SESSIONS' | 'CIVIL_JMFC'
    | 'FAMILY_COURT' | 'CONSUMER_COMMISSION' | 'COMMERCIAL_COURT'
    | 'GRAM_NYAYALAYA' | 'LOK_ADALAT' | 'TRIBUNAL_RERA_NGT_CAT' | 'LEGAL_SERVICES_AUTHORITY';
  code: string;
  nameEn: string;
  nameHi: string;
  complexAddress: string;
  helpline: string;
  ecourtsUrl: string;
  pendingCivil: number;
  pendingCriminal: number;
  disposedLast12m: number;
  oldestPendingYears: number;
  nextLokAdalat: string;
}

export const ALL_ENTITIES: readonly EntitySeed[] = [
  // ---- Central Ministries & National Regulators (IN) -----------------------
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MOHUA', nameEn: 'Ministry of Housing & Urban Affairs (MoHUA)', nameHi: 'आवासन और शहरी कार्य मंत्रालय', contactEn: 'Nirman Bhawan, New Delhi', contactHi: 'निर्माण भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_JAL', nameEn: 'Ministry of Jal Shakti (Drinking Water & Sanitation)', nameHi: 'जल शक्ति मंत्रालय', contactEn: 'Shram Shakti Bhawan, New Delhi', contactHi: 'श्रम शक्ति भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MORTH', nameEn: 'Ministry of Road Transport & Highways (MoRTH / NHAI)', nameHi: 'सड़क परिवहन और राजमार्ग मंत्रालय (NHAI)', contactEn: 'Transport Bhawan, New Delhi', contactHi: 'परिवहन भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_RAILWAYS', nameEn: 'Ministry of Railways (Indian Railways / IRCTC / RPF)', nameHi: 'रेल मंत्रालय (भारतीय रेल / IRCTC / RPF)', contactEn: 'Rail Bhawan, New Delhi · Helpline 139', contactHi: 'रेल भवन, नई दिल्ली · हेल्पलाइन 139' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_POWER', nameEn: 'Ministry of Power & New/Renewable Energy (MNRE)', nameHi: 'विद्युत एवं नवीन/नवीकरणीय ऊर्जा मंत्रालय', contactEn: 'Shram Shakti Bhawan, New Delhi', contactHi: 'श्रम शक्ति भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MEITY', nameEn: 'Ministry of Electronics & IT (MeitY / CERT-In / CSC)', nameHi: 'इलेक्ट्रॉनिकी और सूचना प्रौद्योगिकी मंत्रालय', contactEn: 'Electronics Niketan, New Delhi', contactHi: 'इलेक्ट्रॉनिक्स निकेतन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_TELECOM_POST', nameEn: 'Ministry of Communications (DoT & India Post)', nameHi: 'संचार मंत्रालय (दूरसंचार एवं भारतीय डाक)', contactEn: 'Sanchar Bhawan & Dak Bhawan, New Delhi', contactHi: 'संचार भवन एवं डाक भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_LABOUR', nameEn: 'Ministry of Labour & Employment (EPFO / ESIC / CLC)', nameHi: 'श्रम और रोजगार मंत्रालय (EPFO / ESIC)', contactEn: 'Shram Shakti Bhawan, New Delhi', contactHi: 'श्रम शक्ति भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_CONSUMER', nameEn: 'Ministry of Consumer Affairs, Food & Public Distribution', nameHi: 'उपभोक्ता मामले, खाद्य एवं सार्वजनिक वितरण मंत्रालय', contactEn: 'Krishi Bhawan, New Delhi · 1915', contactHi: 'कृषि भवन, नई दिल्ली · 1915' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_HEALTH', nameEn: 'Ministry of Health & Family Welfare (NHA / CGHS / FSSAI)', nameHi: 'स्वास्थ्य और परिवार कल्याण मंत्रालय', contactEn: 'Nirman Bhawan, New Delhi', contactHi: 'निर्माण भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_HOME', nameEn: 'Ministry of Home Affairs (MHA / I4C Cyber 1930 / NDMA)', nameHi: 'गृह मंत्रालय (पुलिस / साइबर 1930 / आपदा)', contactEn: 'North Block, New Delhi · 112 / 1930', contactHi: 'नॉर्थ ब्लॉक, नई दिल्ली · 112 / 1930' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MEA', nameEn: 'Ministry of External Affairs (Passport Seva / Consular)', nameHi: 'विदेश मंत्रालय (पासपोर्ट सेवा)', contactEn: 'Jawaharlal Nehru Bhawan · 1800-258-1800', contactHi: 'जवाहरलाल नेहरू भवन · 1800-258-1800' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_AGRI', nameEn: 'Ministry of Agriculture & Farmers Welfare (PM-KISAN)', nameHi: 'कृषि एवं किसान कल्याण मंत्रालय', contactEn: 'Krishi Bhawan, New Delhi', contactHi: 'कृषि भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_RURAL', nameEn: 'Ministry of Rural Development & Panchayati Raj (MoRD / MoPR)', nameHi: 'ग्रामीण विकास एवं पंचायती राज मंत्रालय', contactEn: 'Krishi Bhawan, New Delhi', contactHi: 'कृषि भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_EDU', nameEn: 'Ministry of Education (School / UGC / AICTE / Scholarships)', nameHi: 'शिक्षा मंत्रालय (स्कूल / उच्च शिक्षा)', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_ENV', nameEn: 'Ministry of Environment, Forest & Climate Change (CPCB)', nameHi: 'पर्यावरण, वन एवं जलवायु परिवर्तन मंत्रालय', contactEn: 'Indira Paryavaran Bhawan, New Delhi', contactHi: 'इंदिरा पर्यावरण भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MSME', nameEn: 'Ministry of MSME & DC-MSME / MSEFC Samadhaan', nameHi: 'सूक्ष्म, लघु और मध्यम उद्यम (MSME) मंत्रालय', contactEn: 'Udyog Bhawan, New Delhi', contactHi: 'उद्योग भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_COMMERCE_DPIIT', nameEn: 'Ministry of Commerce & Industry (DPIIT / DGFT / Startup India)', nameHi: 'वाणिज्य एवं उद्योग मंत्रालय (DPIIT / DGFT)', contactEn: 'Vanijya Bhawan, New Delhi', contactHi: 'वाणिज्य भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MCA', nameEn: 'Ministry of Corporate Affairs (MCA21 / RoC / IEPF)', nameHi: 'कॉर्पोरेट कार्य मंत्रालय (MCA / कंपनी पंजीयक)', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_LAW_JUSTICE', nameEn: 'Ministry of Law & Justice (e-Courts / NALSA / Legal Aid)', nameHi: 'विधि और न्याय मंत्रालय (ई-कोर्ट / NALSA)', contactEn: 'Shastri Bhawan, New Delhi · 15100', contactHi: 'शास्त्री भवन, नई दिल्ली · 15100' },

  // ---- Central Tax, Revenue & Financial Departments (IN) -------------------
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'CENTRAL', canonicalCode: 'TAX_CBDT', nameEn: 'Central Board of Direct Taxes (Income Tax / TDS / PAN)', nameHi: 'केंद्रीय प्रत्यक्ष कर बोर्ड (आयकर विभाग / PAN)', contactEn: 'North Block, New Delhi · Aayakar 1800-180-1961', contactHi: 'नॉर्थ ब्लॉक, नई दिल्ली · आयकर संपर्क 1961' },
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'CENTRAL', canonicalCode: 'TAX_CBIC', nameEn: 'Central Board of Indirect Taxes & Customs (CGST / Customs / DRI)', nameHi: 'केंद्रीय अप्रत्यक्ष कर एवं सीमा शुल्क बोर्ड (CGST / Customs)', contactEn: 'GST Mitra 1800-1200-232', contactHi: 'जीएसटी मित्र 1800-1200-232' },
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'CENTRAL', canonicalCode: 'TAX_DOR_REVENUE', nameEn: 'Department of Revenue & Financial Intelligence (DOR / FIU / PMLA)', nameHi: 'राजस्व विभाग एवं वित्तीय आसूचना (DOR)', contactEn: 'Ministry of Finance, North Block, New Delhi', contactHi: 'वित्त मंत्रालय, नई दिल्ली' },
  { nodeId: 'IN', kind: 'STATUTORY_AUTHORITY', entityLevel: 'CENTRAL', canonicalCode: 'FIN_RBI_SEBI', nameEn: 'Banking & Markets Ombudsman (RBI Integrated Ombudsman / SEBI SCORES)', nameHi: 'बैंकिंग एवं प्रतिभूति लोकपाल (RBI / SEBI)', contactEn: 'RBI Helpline 14448 / SEBI SCORES', contactHi: 'RBI हेल्पलाइन 14448 / SEBI SCORES' },

  // ---- Pan-India State, Municipal, Tehsil, Block & Gram Panchayat Desks ----
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'STATE', canonicalCode: 'NAT_SGST_COMTAX', nameEn: 'State GST & Commercial Taxes Department (SGST / VAT / Entry Tax)', nameHi: 'राज्य जीएसटी एवं वाणिज्यिक कर विभाग (SGST)', contactEn: 'State Tax Commissionerate & Circle Offices', contactHi: 'राज्य कर आयुक्तालय एवं सर्कल कार्यालय' },
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'STATE', canonicalCode: 'NAT_STAMP_REG', nameEn: 'Inspectorate General of Registration & Stamps (Sub-Registrar Deeds)', nameHi: 'निबंधन एवं स्टाम्प विभाग (उप-निबंधक / बैनामा)', contactEn: 'District & Tehsil Sub-Registrar Offices', contactHi: 'ज़िला एवं तहसील उप-निबंधक कार्यालय' },
  { nodeId: 'IN', kind: 'TAX_REVENUE', entityLevel: 'STATE', canonicalCode: 'NAT_EXCISE', nameEn: 'State Excise Department (Licenses & Illicit Liquor Control)', nameHi: 'राज्य आबकारी विभाग (लाइसेंस एवं प्रवर्तन)', contactEn: 'District Excise Officer / Control Room', contactHi: 'ज़िला आबकारी अधिकारी कार्यालय' },
  { nodeId: 'IN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'State Board of Revenue / Collectorate / SDM / Tehsildar / Patwari', nameHi: 'राजस्व परिषद / कलेक्ट्रेट / SDM / तहसीलदार / लेखपाल', contactEn: 'Collectorate & Tehsil Revenue Wing', contactHi: 'कलेक्ट्रेट एवं तहसील राजस्व प्रभाग' },
  { nodeId: 'IN', kind: 'MUNICIPAL_BODY', entityLevel: 'LOCAL', canonicalCode: 'NAT_ULB_CORP', nameEn: 'Municipal Corporation / Nagar Palika / Nagar Panchayat / Cantonment', nameHi: 'नगर निगम / नगर पालिका परिषद / नगर पंचायत / छावनी', contactEn: 'Municipal Commissioner / EO Civic Desk', contactHi: 'नगर आयुक्त / अधिशासी अधिकारी कार्यालय' },
  { nodeId: 'IN', kind: 'MUNICIPAL_BODY', entityLevel: 'LOCAL', canonicalCode: 'NAT_ULB_TAX_PROP', nameEn: 'Municipal Property Tax, House Tax, Mutation & Water/Sewer Tax Wing', nameHi: 'नगर संपत्ति कर / गृह कर / नामांतरण एवं जल-सीवर कर प्रभाग', contactEn: 'Municipal Tax Assessment Superintendent', contactHi: 'नगर कर निर्धारण अधीक्षक' },
  { nodeId: 'IN', kind: 'MUNICIPAL_BODY', entityLevel: 'LOCAL', canonicalCode: 'NAT_FIRE_BUILDING', nameEn: 'Municipal Town Planning, Building Plan Sanction & Fire Safety NOC', nameHi: 'नगर नियोजन, भवन मानचित्र स्वीकृति एवं अग्निशमन NOC', contactEn: 'Chief Town Planner & CFO Office', contactHi: 'मुख्य नगर नियोजक एवं अग्निशमन कार्यालय' },
  { nodeId: 'IN', kind: 'PANCHAYAT_BODY', entityLevel: 'LOCAL', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'Panchayati Raj — Zilla Parishad / Block Samiti (BDO) / Gram Panchayat', nameHi: 'पंचायती राज — ज़िला पंचायत / क्षेत्र समिति (BDO) / ग्राम पंचायत', contactEn: 'DPRO / BDO / Gram Sachivalaya', contactHi: 'डीपीआरओ / बीडीओ / ग्राम सचिवालय' },
  { nodeId: 'IN', kind: 'LAW_ENFORCEMENT', entityLevel: 'STATE', canonicalCode: 'NAT_POLICE_BNS', nameEn: 'State Police, Cyber Cell (1930) & Anti-Corruption Vigilance', nameHi: 'राज्य पुलिस, साइबर सेल (1930) एवं भ्रष्टाचार निरोधक ब्यूरो', contactEn: 'Emergency 112 · Cyber 1930 · ACB 1064', contactHi: 'आपात 112 · साइबर 1930 · ACB 1064' },
  { nodeId: 'IN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'NAT_COURTS_LEGAL_AID', nameEn: 'e-Courts Administrative Desk & State/District Legal Services (SLSA/DLSA)', nameHi: 'ई-कोर्ट प्रशासनिक डेस्क एवं विधिक सेवा प्राधिकरण (DLSA 15100)', contactEn: 'NALSA Legal Aid Helpline 15100', contactHi: 'NALSA निःशुल्क विधिक सहायता 15100' },

  // ---- Uttar Pradesh State & District 144 specific entities (preserved) ----
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_REVENUE', nameEn: 'Board of Revenue, Uttar Pradesh', nameHi: 'राजस्व परिषद, उत्तर प्रदेश', contactEn: 'Lucknow / Collectorate', contactHi: 'लखनऊ / कलेक्ट्रेट' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_POLLUTION', nameEn: 'UP Pollution Control Board (UPPCB)', nameHi: 'उ.प्र. प्रदूषण नियंत्रण बोर्ड', contactEn: 'TC-12V, Vibhuti Khand, Lucknow', contactHi: 'विभूति खंड, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_FOOD', nameEn: 'Food & Civil Supplies Department (UP)', nameHi: 'खाद्य एवं रसद विभाग (उ.प्र.)', contactEn: 'Jawahar Bhawan, Lucknow', contactHi: 'जवाहर भवन, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_TRANSPORT', nameEn: 'Uttar Pradesh Transport Department (RTO)', nameHi: 'परिवहन विभाग, उत्तर प्रदेश (RTO)', contactEn: 'Tehri Kothi, Lucknow', contactHi: 'टेढ़ी कोठी, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_INVEST_UDYOG', nameEn: 'Nivesh Mitra & Directorate of Industries / MSME (UP)', nameHi: 'निवेश मित्र एवं उद्योग / MSME निदेशालय (उ.प्र.)', contactEn: 'Udyog Bandhu, Lucknow', contactHi: 'उद्योग बंधु, लखनऊ' },

  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_COLLECTORATE', nameEn: 'District Collectorate & Revenue Department', nameHi: 'जिलाधिकारी एवं राजस्व विभाग', contactEn: 'Surajpur Collectorate, Gautam Buddha Nagar', contactHi: 'सूरजपुर कलेक्ट्रेट, गौतम बुद्ध नगर' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_PWD', nameEn: 'Public Works Department (PWD)', nameHi: 'लोक निर्माण विभाग (PWD)', contactEn: 'PWD Executive Engineer Office, GBN', contactHi: 'अधिशासी अभियंता कार्यालय, गौतम बुद्ध नगर' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_WATER', nameEn: 'Jal Nigam & Water Supply Department', nameHi: 'जल निगम एवं पेयजल आपूर्ति विभाग', contactEn: 'Jal Nigam Division, Sector 19 Noida', contactHi: 'जल निगम प्रभाग, सेक्टर 19 नोएडा' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_POWER', nameEn: 'Electricity Distribution (PVVNL / UPPCL)', nameHi: 'विद्युत वितरण निगम (PVVNL)', contactEn: 'Sector 18 / Consumer Grievance Cell', contactHi: 'सेक्टर 18 / विद्युत शिकायत प्रकोष्ठ' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_MUNICIPAL', nameEn: 'Municipal Sanitation & Streetlights', nameHi: 'नगर स्वच्छता एवं स्ट्रीट लाइट विभाग', contactEn: 'Sanitation Control Room, D144', contactHi: 'स्वच्छता नियंत्रण कक्ष, गौतम बुद्ध नगर' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_HEALTH', nameEn: 'District Health & CMO Office', nameHi: 'मुख्य चिकित्सा अधिकारी एवं स्वास्थ्य विभाग', contactEn: 'District Hospital Campus, Sector 39', contactHi: 'जिला अस्पताल परिसर, सेक्टर 39' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_EDUCATION', nameEn: 'Basic & Secondary Education Department', nameHi: 'बेसिक एवं माध्यमिक शिक्षा विभाग', contactEn: 'BSA Office, Surajpur', contactHi: 'बीएसए कार्यालय, सूरजपुर' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_POLICE', nameEn: 'Police Commissionerate (Law & Order / Traffic)', nameHi: 'पुलिस आयुक्तालय (कानून-व्यवस्था / यातायात)', contactEn: 'Commissionerate HQ, Sector 108', contactHi: 'आयुक्तालय मुख्यालय, सेक्टर 108' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_WELFARE', nameEn: 'Social Welfare & Pensions Department', nameHi: 'समाज कल्याण एवं पेंशन विभाग', contactEn: 'Vikas Bhawan, Surajpur', contactHi: 'विकास भवन, सूरजपुर' },
  { nodeId: 'D144', kind: 'DEPARTMENT', entityLevel: 'DISTRICT', canonicalCode: 'D144_LABOUR', nameEn: 'District Labour Office', nameHi: 'जिला श्रम कार्यालय', contactEn: 'Labour Commissioner Complex, Sector 3', contactHi: 'श्रम आयुक्त परिसर, सेक्टर 3' },
  { nodeId: 'AUTH_NOIDA', kind: 'STATUTORY_AUTHORITY', entityLevel: 'LOCAL', canonicalCode: 'AUTH_NOIDA_ORG', nameEn: 'NOIDA Industrial Development Authority', nameHi: 'नोएडा औद्योगिक विकास प्राधिकरण', contactEn: 'Sector 6, Noida', contactHi: 'सेक्टर 6, नोएडा' },
  { nodeId: 'AUTH_GNIDA', kind: 'STATUTORY_AUTHORITY', entityLevel: 'LOCAL', canonicalCode: 'AUTH_GNIDA_ORG', nameEn: 'Greater Noida Industrial Development Authority (GNIDA)', nameHi: 'ग्रेटर नोएडा औद्योगिक विकास प्राधिकरण', contactEn: 'Knowledge Park IV, Greater Noida', contactHi: 'नॉलेज पार्क IV, ग्रेटर नोएडा' },
  { nodeId: 'AUTH_YEIDA', kind: 'STATUTORY_AUTHORITY', entityLevel: 'LOCAL', canonicalCode: 'AUTH_YEIDA_ORG', nameEn: 'Yamuna Expressway Authority (YEIDA)', nameHi: 'यमुना एक्सप्रेसवे औद्योगिक विकास प्राधिकरण', contactEn: 'Sector Omega-1, Greater Noida', contactHi: 'सेक्टर ओमेगा-1, ग्रेटर नोएडा' }
];

export const ALL_SERVICES: readonly ServiceSeed[] = [
  // ---- Tax & Revenue Services (CBDT, CBIC, SGST, Stamps, Collectorate, Municipal Tax) ----
  { nodeId: 'IN', code: 'tax_pan_allotment', canonicalCode: 'TAX_CBDT', nameEn: 'PAN Card New Allotment / Correction & Aadhaar Linking', nameHi: 'पैन कार्ड नया आवेदन / सुधार एवं आधार लिंकिंग', departmentEn: 'CBDT — Income Tax Department', departmentHi: 'आयकर विभाग (CBDT)', slaDays: 15 },
  { nodeId: 'IN', code: 'tax_itr_refund', canonicalCode: 'TAX_CBDT', nameEn: 'Income Tax Return (ITR) Refund & e-Nivaran Demand Rectification', nameHi: 'आयकर रिफंड (ITR) एवं त्रुटि सुधार (e-Nivaran)', departmentEn: 'CBDT — Income Tax Department', departmentHi: 'आयकर विभाग (CBDT)', slaDays: 30 },
  { nodeId: 'IN', code: 'tax_tds_26as', canonicalCode: 'TAX_CBDT', nameEn: 'TDS Credit Mismatch / Form 26AS & AIS Correction', nameHi: 'TDS क्रेडिट विसंगति एवं फॉर्म 26AS/AIS सुधार', departmentEn: 'CBDT — Income Tax Department', departmentHi: 'आयकर विभाग (CBDT)', slaDays: 21 },
  { nodeId: 'IN', code: 'tax_gst_reg', canonicalCode: 'TAX_CBIC', nameEn: 'GST New Registration / Amendment / Revocation of Cancellation', nameHi: 'जीएसटी नया पंजीकरण, संशोधन एवं निरस्तीकरण बहाली', departmentEn: 'CBIC / SGST — GST Council Desk', departmentHi: 'CGST / SGST जीएसटी प्रभाग', slaDays: 7 },
  { nodeId: 'IN', code: 'tax_gst_refund', canonicalCode: 'TAX_CBIC', nameEn: 'GST Input Tax Credit (ITC) Unblock & Export/Excess Refund', nameHi: 'जीएसटी ITC अनब्लॉक एवं निर्यात/अतिरिक्त कर रिफंड', departmentEn: 'CBIC / SGST — GST Council Desk', departmentHi: 'CGST / SGST जीएसटी प्रभाग', slaDays: 30 },
  { nodeId: 'IN', code: 'tax_customs_dgft', canonicalCode: 'MIN_COMMERCE_DPIIT', nameEn: 'Import Export Code (IEC), Customs EDI Clearance & RoDTEP Credit', nameHi: 'आयात-निर्यात कोड (IEC), सीमा शुल्क निकासी एवं निर्यात लाभ', departmentEn: 'CBIC Customs & DGFT', departmentHi: 'सीमा शुल्क एवं डीजीएफटी', slaDays: 10 },
  { nodeId: 'IN', code: 'rev_property_reg', canonicalCode: 'NAT_STAMP_REG', nameEn: 'Sale Deed / Lease Registration, Stamp Refund & Encumbrance Certificate', nameHi: 'संपत्ति रजिस्ट्री/बैनामा, स्टाम्प रिफंड एवं भारमुक्त प्रमाण पत्र', departmentEn: 'Stamps & Registration (Sub-Registrar)', departmentHi: 'स्टाम्प एवं निबंधन विभाग', slaDays: 7 },
  { nodeId: 'IN', code: 'rev_excise_license', canonicalCode: 'NAT_EXCISE', nameEn: 'State Excise Commercial Permit & Illicit Liquor Enforcement', nameHi: 'राज्य आबकारी परमिट एवं अवैध मदिरा शिकायत', departmentEn: 'State Excise Department', departmentHi: 'राज्य आबकारी विभाग', slaDays: 7 },
  { nodeId: 'IN', code: 'ulb_property_tax', canonicalCode: 'NAT_ULB_TAX_PROP', nameEn: 'Municipal House / Property Tax Assessment, Bill Correction & Name Mutation', nameHi: 'नगर गृह / संपत्ति कर निर्धारण, बिल सुधार एवं नामांतरण', departmentEn: 'Municipal Property Tax Wing (ULB)', departmentHi: 'नगर संपत्ति कर प्रभाग', slaDays: 15 },
  { nodeId: 'IN', code: 'ulb_water_sewer_tax', canonicalCode: 'NAT_ULB_TAX_PROP', nameEn: 'Municipal Water & Sewerage Tax Assessment & Disconnection Appeal', nameHi: 'नगर जल एवं सीवर कर निर्धारण व बिल विवाद', departmentEn: 'Municipal Water & Sewer Tax Wing', departmentHi: 'नगर जल एवं सीवर कर प्रभाग', slaDays: 10 },

  // ---- Central Ministries & National Public Services (IN) ------------------
  { nodeId: 'IN', code: 'nat_passport_pcc', canonicalCode: 'MIN_MEA', nameEn: 'Passport Issuance, Tatkaal Delay & Police Verification Sync', nameHi: 'पासपोर्ट जारी करना, तत्काल विलंब एवं पुलिस सत्यापन', departmentEn: 'Ministry of External Affairs (Passport Seva)', departmentHi: 'विदेश मंत्रालय (पासपोर्ट सेवा)', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_rail_complaint', canonicalCode: 'MIN_RAILWAYS', nameEn: 'Railways Station/Coach Hygiene, Ticket Refund & Passenger Safety', nameHi: 'रेलवे स्टेशन/कोच स्वच्छता, रिफंड एवं यात्री सुरक्षा', departmentEn: 'Ministry of Railways (Indian Railways / 139)', departmentHi: 'रेल मंत्रालय (भारतीय रेल)', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_nhai_fastag', canonicalCode: 'MIN_MORTH', nameEn: 'National Highway Damage, Toll Plaza Overcharge & FASTag Double-Debit', nameHi: 'राष्ट्रीय राजमार्ग मरम्मत, टोल प्लाजा एवं FASTag विवाद', departmentEn: 'MoRTH / NHAI Highway Authority', departmentHi: 'राजमार्ग मंत्रालय / NHAI', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_telecom_post', canonicalCode: 'MIN_TELECOM_POST', nameEn: 'India Post Speed Post / Parcel Missing & Telecom Tower / Spam Issue', nameHi: 'भारतीय डाक पार्सल खोना एवं दूरसंचार नेटवर्क/स्पैम शिकायत', departmentEn: 'Department of Posts & Telecom (DoT)', departmentHi: 'डाक एवं दूरसंचार विभाग', slaDays: 10 },
  { nodeId: 'IN', code: 'nat_rbi_bank_fraud', canonicalCode: 'FIN_RBI_SEBI', nameEn: 'Bank Account Hold / UPI Failed Transaction / Unfair Loan Recovery', nameHi: 'बैंक खाता होल्ड, असफल UPI लेनदेन एवं ऋण उत्पीड़न', departmentEn: 'RBI Banking Ombudsman / SEBI', departmentHi: 'RBI बैंकिंग लोकपाल / SEBI', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_solar_rooftop', canonicalCode: 'MIN_POWER', nameEn: 'PM Surya Ghar Rooftop Solar Subsidy & Net Metering Installation', nameHi: 'पीएम सूर्य घर रूफटॉप सोलर सब्सिडी एवं नेट मीटरिंग', departmentEn: 'Ministry of New & Renewable Energy / DISCOM', departmentHi: 'नवीन एवं नवीकरणीय ऊर्जा / विद्युत', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_epfo_pf_claim', canonicalCode: 'MIN_LABOUR', nameEn: 'EPFO PF Withdrawal, UAN KYC Approval & Pension (EPS-95) Grievance', nameHi: 'EPFO पीएफ निकासी, UAN KYC एवं पेंशन शिकायत', departmentEn: 'EPFO / Ministry of Labour & Employment', departmentHi: 'कर्मचारी भविष्य निधि संगठन (EPFO)', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_esic_medical', canonicalCode: 'MIN_LABOUR', nameEn: 'ESIC Dispensary Treatment, Cashless Referral & Employer Contribution', nameHi: 'ESIC अस्पताल उपचार, कैशलेस रेफरल एवं नियोक्ता अंशदान', departmentEn: 'ESIC / Labour Welfare', departmentHi: 'कर्मचारी राज्य बीमा निगम (ESIC)', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_pmjay_health', canonicalCode: 'MIN_HEALTH', nameEn: 'Ayushman Bharat PM-JAY Card Empanelled Hospital Denial & CGHS Claim', nameHi: 'आयुष्मान भारत कार्ड उपचार इनकार एवं CGHS प्रतिपूर्ति', departmentEn: 'Ministry of Health / NHA', departmentHi: 'स्वास्थ्य एवं परिवार कल्याण मंत्रालय', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_pmkisan_crop', canonicalCode: 'MIN_AGRI', nameEn: 'PM-KISAN Installment, Crop Insurance (PMFBY) & Fertiliser Black-Market', nameHi: 'पीएम-किसान किस्त, फसल बीमा (PMFBY) एवं खाद कालाबाजारी', departmentEn: 'Ministry of Agriculture & Farmers Welfare', departmentHi: 'कृषि एवं किसान कल्याण मंत्रालय', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_edu_scholarship', canonicalCode: 'MIN_EDU', nameEn: 'NSP / State Scholarship Disbursal, College Fee & Certificate Delay', nameHi: 'छात्रवृत्ति वितरण, कॉलेज शुल्क व डिग्री प्रमाणपत्र विलंब', departmentEn: 'Ministry of Education / Higher Ed', departmentHi: 'शिक्षा मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_consumer_1915', canonicalCode: 'MIN_CONSUMER', nameEn: 'E-Commerce Fraud, Overcharging (MRP Violation) & Adulterated Food', nameHi: 'ई-कॉमर्स धोखाधड़ी, अधिक मूल्य वसूली एवं खाद्य मिलावट', departmentEn: 'Consumer Affairs & FSSAI', departmentHi: 'उपभोक्ता मामले एवं FSSAI', slaDays: 15 },

  // ---- Business, MSME, Corporate & Licensing Services ----------------------
  { nodeId: 'IN', code: 'biz_udyam_msme', canonicalCode: 'MIN_MSME', nameEn: 'Udyam MSME Registration, Capital Subsidy & CGTMSE Credit Guarantee', nameHi: 'उद्यम MSME पंजीकरण, पूंजी सब्सिडी एवं ऋण गारंटी', departmentEn: 'Ministry of MSME / DIC', departmentHi: 'MSME मंत्रालय / ज़िला उद्योग केंद्र', slaDays: 15 },
  { nodeId: 'IN', code: 'biz_msefc_payment', canonicalCode: 'MIN_MSME', nameEn: 'MSEFC Samadhaan — Micro/Small Enterprise Delayed Payment Recovery', nameHi: 'MSEFC समाधान — MSME बकाया भुगतान वसूली', departmentEn: 'MSME Facilitation Council (MSEFC)', departmentHi: 'MSME सुविधा परिषद', slaDays: 45 },
  { nodeId: 'IN', code: 'biz_mca_roc', canonicalCode: 'MIN_MCA', nameEn: 'Company / LLP Incorporation (SPICe+), DIN KYC & RoC Strike-off Appeal', nameHi: 'कंपनी / LLP पंजीकरण, DIN KYC एवं RoC फाइलिंग', departmentEn: 'MCA / Registrar of Companies', departmentHi: 'कॉर्पोरेट कार्य मंत्रालय (RoC)', slaDays: 15 },
  { nodeId: 'IN', code: 'biz_fssai_license', canonicalCode: 'MIN_HEALTH', nameEn: 'FSSAI Food Business Registration & State License Issuance/Renewal', nameHi: 'FSSAI खाद्य व्यवसाय लाइसेंस एवं नवीनीकरण', departmentEn: 'FSSAI / Food Safety Dept', departmentHi: 'खाद्य सुरक्षा एवं मानक प्राधिकरण (FSSAI)', slaDays: 15 },
  { nodeId: 'IN', code: 'biz_spcb_noc', canonicalCode: 'MIN_ENV', nameEn: 'Consent to Establish (CTE) & Consent to Operate (CTO) Pollution NOC', nameHi: 'प्रदूषण बोर्ड स्थापना (CTE) व संचालन (CTO) सहमति NOC', departmentEn: 'CPCB / State Pollution Control Board', departmentHi: 'केंद्रीय/राज्य प्रदूषण नियंत्रण बोर्ड', slaDays: 30 },
  { nodeId: 'IN', code: 'biz_fire_noc', canonicalCode: 'NAT_FIRE_BUILDING', nameEn: 'Commercial / Factory Fire Safety Inspection & Provisional/Final Fire NOC', nameHi: 'वाणिज्यिक / औद्योगिक अग्निशमन सुरक्षा NOC', departmentEn: 'State Fire & Emergency Services', departmentHi: 'अग्निशमन एवं आपात सेवा', slaDays: 15 },

  // ---- State & District Level Services (Revenue, RTO, Power, Police) -------
  { nodeId: 'IN', code: 'st_rto_dl_rc', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'Driving Licence, Vehicle Registration (RC), Permit & Road Tax (Vahan/Sarathi)', nameHi: 'ड्राइविंग लाइसेंस, वाहन पंजीकरण (RC), परमिट एवं रोड टैक्स (RTO)', departmentEn: 'State Transport Department (RTO)', departmentHi: 'राज्य परिवहन विभाग (RTO)', slaDays: 15 },
  { nodeId: 'IN', code: 'st_power_connection', canonicalCode: 'MIN_POWER', nameEn: 'New Domestic/Commercial Electricity Connection, Billing & Transformer Repair', nameHi: 'नया बिजली कनेक्शन, बिल सुधार एवं ट्रांसफार्मर मरम्मत', departmentEn: 'State DISCOM / Electricity Dept', departmentHi: 'राज्य विद्युत वितरण निगम', slaDays: 7 },
  { nodeId: 'IN', code: 'st_police_pcc_fir', canonicalCode: 'NAT_POLICE_BNS', nameEn: 'Police Clearance Certificate (PCC), Tenant Verification & e-FIR Follow-up', nameHi: 'पुलिस चरित्र सत्यापन (PCC), किरायेदार सत्यापन एवं e-FIR', departmentEn: 'State Police Citizen Portal', departmentHi: 'राज्य पुलिस नागरिक पोर्टल', slaDays: 10 },
  { nodeId: 'IN', code: 'st_disaster_relief', canonicalCode: 'MIN_HOME', nameEn: 'Flood / Drought / Fire Calamity Ex-Gratia & Crop Loss Compensation', nameHi: 'बाढ़ / सूखा / अग्निकांड आपदा राहत एवं मुआवजा', departmentEn: 'District Disaster Management Authority (DDMA)', departmentHi: 'ज़िला आपदा प्रबंधन प्राधिकरण', slaDays: 7 },

  // ---- Municipal Corporation / Nagar Palika / Nagar Panchayat (Urban Local Body) ----
  { nodeId: 'IN', code: 'ulb_birth_death', canonicalCode: 'NAT_ULB_CORP', nameEn: 'Municipal Birth / Death Certificate Registration & Name/Date Correction', nameHi: 'नगर जन्म / मृत्यु प्रमाण पत्र पंजीकरण एवं सुधार', departmentEn: 'Municipal Corporation / Nagar Palika (Vital Records)', departmentHi: 'नगर निगम / नगर पालिका', slaDays: 7 },
  { nodeId: 'IN', code: 'ulb_trade_license', canonicalCode: 'NAT_ULB_CORP', nameEn: 'Shop, Establishment & Municipal Trade License Issuance / Renewal', nameHi: 'दुकान एवं व्यापार लाइसेंस पंजीकरण / नवीनीकरण', departmentEn: 'Municipal Licensing & Shop Act Wing', departmentHi: 'नगर लाइसेंस प्रभाग', slaDays: 15 },
  { nodeId: 'IN', code: 'ulb_building_plan', canonicalCode: 'NAT_FIRE_BUILDING', nameEn: 'Residential/Commercial Building Plan Approval, Map Sanction & Completion NOC', nameHi: 'भवन मानचित्र (नक्शा) स्वीकृति एवं पूर्णता प्रमाण पत्र', departmentEn: 'Municipal Town Planning / Authority Building Cell', departmentHi: 'नगर नियोजन एवं भवन मानचित्र प्रभाग', slaDays: 30 },
  { nodeId: 'IN', code: 'ulb_solid_waste', canonicalCode: 'NAT_ULB_CORP', nameEn: 'Door-to-Door Garbage Collection, Open Dump Removal & Public Toilet Upkeep', nameHi: 'डोर-टू-डोर कचरा संग्रहण, कूड़ा निस्तारण एवं सार्वजनिक शौचालय', departmentEn: 'Municipal Sanitation & Public Health', departmentHi: 'नगर स्वच्छता एवं जन स्वास्थ्य', slaDays: 3 },
  { nodeId: 'IN', code: 'ulb_sewer_drain', canonicalCode: 'NAT_ULB_CORP', nameEn: 'Sewer Blockage, Stormwater Drain Desilting & Waterlogging Clearance', nameHi: 'सीवर जाम, नाला सफ़ाई एवं जलभराव निकासी', departmentEn: 'Municipal Waterworks & Drainage', departmentHi: 'नगर जलकल एवं नाली प्रभाग', slaDays: 3 },
  { nodeId: 'IN', code: 'ulb_streetlights_park', canonicalCode: 'NAT_ULB_CORP', nameEn: 'LED Streetlight Repair, Ward Road Patching & Neighbourhood Park Maintenance', nameHi: 'स्ट्रीट लाइट मरम्मत, वार्ड सड़क एवं पार्क रखरखाव', departmentEn: 'Municipal Engineering & Streetlights', departmentHi: 'नगर अभियंत्रण एवं पथ प्रकाश', slaDays: 5 },
  { nodeId: 'IN', code: 'ulb_vending_cert', canonicalCode: 'NAT_ULB_CORP', nameEn: 'PM SVANidhi & Town Vending Committee Street Vendor Certificate', nameHi: 'पीएम स्वनिधि एवं पथ विक्रेता प्रमाण पत्र', departmentEn: 'Municipal Town Vending Committee (TVC)', departmentHi: 'नगर पथ विक्रय समिति', slaDays: 15 },

  // ---- Tehsil / Taluka / Revenue Sub-Division Level ----------------------
  { nodeId: 'IN', code: 'teh_caste_income_dom', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'Tehsil Caste / Income / Domicile / EWS / Disability Certificate', nameHi: 'तहसील जाति / आय / निवास / EWS प्रमाण पत्र सेवा', departmentEn: 'Tehsil / Taluka Office (SDM / Tehsildar)', departmentHi: 'तहसील / तालुका कार्यालय (SDM / तहसीलदार)', slaDays: 7 },
  { nodeId: 'IN', code: 'teh_land_mutation', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'Land Mutation (Dakhil-Kharij), Khatauni / Jamabandi / RoR & Inheritance', nameHi: 'भूमि दाखिल-खारिज (नामांतरण), खतौनी / जमाबंदी एवं वरासत', departmentEn: 'Tehsil Revenue Court (Tehsildar / Naib)', departmentHi: 'तहसील राजस्व न्यायालय', slaDays: 35 },
  { nodeId: 'IN', code: 'teh_land_demarcation', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'Boundary Demarcation (Medbandi / Paimaish) & Gram Sabha Land Encroachment', nameHi: 'भूमि सीमांकन (पैमाइश/मेड़बंदी) एवं चकबंदी/अतिक्रमण निस्तारण', departmentEn: 'Revenue Inspector / Lekhpal / Patwari', departmentHi: 'राजस्व निरीक्षक / लेखपाल / पटवारी', slaDays: 30 },
  { nodeId: 'IN', code: 'teh_land_clu', canonicalCode: 'NAT_BOARD_REVENUE', nameEn: 'Agricultural to Non-Agricultural Land Use Conversion (CLU / Sec 80)', nameHi: 'कृषि से गैर-कृषि भूमि उपयोग परिवर्तन (CLU)', departmentEn: 'SDM / Sub-Divisional Revenue Office', departmentHi: 'उपजिलाधिकारी (SDM) कार्यालय', slaDays: 45 },

  // ---- Block Samiti & Gram Panchayat / Village Level -----------------------
  { nodeId: 'IN', code: 'blk_mgnrega_work', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'MGNREGA Job Card, 15-Day Work Demand & Delayed Wage Payment', nameHi: 'मनरेगा जॉब कार्ड, कार्य माँग एवं लंबित मजदूरी भुगतान', departmentEn: 'Block Development Office (BDO / Panchayat Samiti)', departmentHi: 'विकास खंड (BDO) / पंचायत समिति', slaDays: 15 },
  { nodeId: 'IN', code: 'blk_pmay_pension', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'PMAY-Gramin Housing Allotment, Old-Age / Widow / Divyang Rural Pension', nameHi: 'पीएम आवास (ग्रामीण), वृद्धावस्था / विधवा / दिव्यांग पेंशन', departmentEn: 'Block Social Welfare & Rural Housing', departmentHi: 'ब्लॉक समाज कल्याण एवं ग्रामीण आवास', slaDays: 21 },
  { nodeId: 'IN', code: 'gp_water_handpump', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'Gram Panchayat Drinking Water, Jal Jeevan Mission Tap & Handpump Repair', nameHi: 'ग्राम पंचायत पेयजल, हर घर नल व इंडिया मार्का हैंडपंप मरम्मत', departmentEn: 'Gram Panchayat / Village Water Committee', departmentHi: 'ग्राम पंचायत / ग्राम पेयजल समिति', slaDays: 5 },
  { nodeId: 'IN', code: 'gp_village_road_san', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'Village Kharanja / Interlocking Road, Drain Cleaning & SBM Toilet Grant', nameHi: 'गाँव खड़ंजा/सड़क, नाली सफाई एवं स्वच्छ भारत शौचालय अनुदान', departmentEn: 'Gram Pradhan & Panchayat Secretary (Sachiv)', departmentHi: 'ग्राम प्रधान एवं पंचायत सचिव', slaDays: 10 },
  { nodeId: 'IN', code: 'gp_parivar_register', canonicalCode: 'NAT_PANCHAYATI_RAJ', nameEn: 'Gram Panchayat Parivar Register Nakal, Birth/Death & Gram Sabha Records', nameHi: 'परिवार रजिस्टर नकल, ग्रामीण जन्म-मृत्यु व ग्राम सभा अभिलेख', departmentEn: 'Gram Sachivalaya / Panchayat Sahayak', departmentHi: 'ग्राम सचिवालय / पंचायत सहायक', slaDays: 7 },

  // ---- Judiciary, Consumer & Free Legal Aid Services -----------------------
  { nodeId: 'IN', code: 'jud_free_legal_aid', canonicalCode: 'NAT_COURTS_LEGAL_AID', nameEn: 'Free Legal Aid Panel Advocate & Legal Counselling (NALSA / DLSA 15100)', nameHi: 'निःशुल्क विधिक सहायता व पैनल अधिवक्ता (NALSA / DLSA 15100)', departmentEn: 'District Legal Services Authority (DLSA)', departmentHi: 'ज़िला विधिक सेवा प्राधिकरण (DLSA)', slaDays: 7 },
  { nodeId: 'IN', code: 'jud_certified_copy', canonicalCode: 'NAT_COURTS_LEGAL_AID', nameEn: 'Court Certified Copy Issue / e-Courts CNR Record & Lok Adalat Listing', nameHi: 'न्यायालय प्रमाणित प्रतिलिपि, e-Courts अभिलेख एवं लोक अदालत पंजीकरण', departmentEn: 'District & Sessions Court Admin / e-Courts', departmentHi: 'ज़िला न्यायालय प्रशासन / ई-कोर्ट', slaDays: 10 },

  // ---- Original D144 & Authorities Services (codes preserved for compatibility) ----
  { nodeId: 'D144', code: 'water_supply_repair', canonicalCode: 'D144_WATER', nameEn: 'Drinking water supply / pipeline leakage repair', nameHi: 'पेयजल आपूर्ति एवं पाइपलाइन रिसाव मरम्मत', departmentEn: 'Jal Nigam & Water Supply Department', departmentHi: 'जल निगम एवं पेयजल आपूर्ति विभाग', slaDays: 3 },
  { nodeId: 'D144', code: 'power_fault_meter', canonicalCode: 'D144_POWER', nameEn: 'Electricity fault, transformer or meter issue', nameHi: 'विद्युत दोष, ट्रांसफार्मर या मीटर समस्या', departmentEn: 'Electricity Distribution (PVVNL / UPPCL)', departmentHi: 'विद्युत वितरण निगम (PVVNL)', slaDays: 3 },
  { nodeId: 'D144', code: 'sanitation_streetlight', canonicalCode: 'D144_MUNICIPAL', nameEn: 'Waste collection, drainage cleaning & streetlight', nameHi: 'कचरा संग्रहण, नाली सफ़ाई एवं स्ट्रीट लाइट', departmentEn: 'Municipal Sanitation & Streetlights', departmentHi: 'नगर स्वच्छता एवं स्ट्रीट लाइट विभाग', slaDays: 5 },
  { nodeId: 'D144', code: 'road_pothole_repair', canonicalCode: 'D144_PWD', nameEn: 'Public road, pothole & culvert repair', nameHi: 'सड़क, गड्ढे एवं पुलिया मरम्मत', departmentEn: 'Public Works Department (PWD)', departmentHi: 'लोक निर्माण विभाग (PWD)', slaDays: 15 },
  { nodeId: 'D144', code: 'income_caste_domicile', canonicalCode: 'D144_COLLECTORATE', nameEn: 'Income / Caste / Domicile certificate issue', nameHi: 'आय / जाति / निवास प्रमाण पत्र सेवा', departmentEn: 'District Collectorate & Revenue Department', departmentHi: 'जिलाधिकारी एवं राजस्व विभाग', slaDays: 7 },
  { nodeId: 'D144', code: 'pds_ration_card', canonicalCode: 'UP_FOOD', nameEn: 'Ration card & PDS food distribution complaint', nameHi: 'राशन कार्ड एवं सस्ते गल्ले की दुकान संबंधी शिकायत', departmentEn: 'Food & Civil Supplies Department (UP)', departmentHi: 'खाद्य एवं रसद विभाग (उ.प्र.)', slaDays: 15 },
  { nodeId: 'D144', code: 'birth_death_cert', canonicalCode: 'D144_HEALTH', nameEn: 'Birth / Death registration & health facility grievance', nameHi: 'जन्म / मृत्यु पंजीकरण एवं स्वास्थ्य सेवा शिकायत', departmentEn: 'District Health & CMO Office', departmentHi: 'मुख्य चिकित्सा अधिकारी एवं स्वास्थ्य विभाग', slaDays: 7 },
  { nodeId: 'AUTH_NOIDA', code: 'noida_civic_amenities', canonicalCode: 'AUTH_NOIDA_ORG', nameEn: 'Sector civic amenities, parks & building compliance', nameHi: 'सेक्टर नागरिक सुविधाएँ, पार्क एवं भवन अनुपालन', departmentEn: 'NOIDA Industrial Development Authority', departmentHi: 'नोएडा औद्योगिक विकास प्राधिकरण', slaDays: 10 },
  { nodeId: 'AUTH_GNIDA', code: 'gnida_civic_amenities', canonicalCode: 'AUTH_GNIDA_ORG', nameEn: 'Greater Noida civic utilities & plot grievances', nameHi: 'ग्रेटर नोएडा नागरिक सेवाएँ एवं भूखंड शिकायत', departmentEn: 'Greater Noida Industrial Development Authority (GNIDA)', departmentHi: 'ग्रेटर नोएडा औद्योगिक विकास प्राधिकरण', slaDays: 10 }
];

export const ALL_COURTS: readonly CourtSeed[] = [
  {
    nodeId: 'IN', courtTier: 'SUPREME_COURT', code: 'SCI_DELHI',
    nameEn: 'Supreme Court of India', nameHi: 'भारत का सर्वोच्च न्यायालय',
    complexAddress: 'Tilak Marg, New Delhi 110001', helpline: '011-23388922', ecourtsUrl: 'https://sci.gov.in',
    pendingCivil: 64200, pendingCriminal: 18600, disposedLast12m: 51400, oldestPendingYears: 34, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'IN', courtTier: 'LEGAL_SERVICES_AUTHORITY', code: 'NALSA_HQ',
    nameEn: 'National Legal Services Authority (NALSA Free Legal Aid)', nameHi: 'राष्ट्रीय विधिक सेवा प्राधिकरण (NALSA निःशुल्क सहायता)',
    complexAddress: 'Jaisalmer House, New Delhi', helpline: '15100', ecourtsUrl: 'https://nalsa.gov.in',
    pendingCivil: 1200, pendingCriminal: 850, disposedLast12m: 185000, oldestPendingYears: 1, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'IN', courtTier: 'LOK_ADALAT', code: 'NAT_LOK_ADALAT',
    nameEn: 'National Lok Adalat Desk (Pre-Litigation & Compoundable Matters)', nameHi: 'राष्ट्रीय लोक अदालत (सुलह-समझौता एवं पूर्व-वाद)',
    complexAddress: 'Pan-India District & High Court Complexes', helpline: '15100', ecourtsUrl: 'https://nalsa.gov.in',
    pendingCivil: 42000, pendingCriminal: 28000, disposedLast12m: 980000, oldestPendingYears: 1, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'UP', courtTier: 'HIGH_COURT', code: 'HC_ALLAHABAD',
    nameEn: 'High Court of Judicature at Allahabad (Prayagraj & Lucknow Bench)', nameHi: 'इलाहाबाद उच्च न्यायालय (प्रयागराज एवं लखनऊ पीठ)',
    complexAddress: 'Nyaya Marg, Prayagraj 211001', helpline: '0532-2422335', ecourtsUrl: 'https://allahabadhighcourt.in',
    pendingCivil: 615000, pendingCriminal: 512000, disposedLast12m: 142000, oldestPendingYears: 31, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_MH', courtTier: 'HIGH_COURT', code: 'HC_BOMBAY',
    nameEn: 'Bombay High Court (Mumbai, Nagpur, Aurangabad & Goa)', nameHi: 'बॉम्बे उच्च न्यायालय',
    complexAddress: 'Fort, Mumbai 400032', helpline: '022-22673466', ecourtsUrl: 'https://bombayhighcourt.nic.in',
    pendingCivil: 428000, pendingCriminal: 182000, disposedLast12m: 96500, oldestPendingYears: 28, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'UT_DL', courtTier: 'HIGH_COURT', code: 'HC_DELHI',
    nameEn: 'High Court of Delhi', nameHi: 'दिल्ली उच्च न्यायालय',
    complexAddress: 'Sher Shah Road, New Delhi 110003', helpline: '011-43010101', ecourtsUrl: 'https://delhihighcourt.nic.in',
    pendingCivil: 86500, pendingCriminal: 32100, disposedLast12m: 44800, oldestPendingYears: 22, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_KA', courtTier: 'HIGH_COURT', code: 'HC_KARNATAKA',
    nameEn: 'High Court of Karnataka (Bengaluru, Dharwad, Kalaburagi)', nameHi: 'कर्नाटक उच्च न्यायालय',
    complexAddress: 'Attara Kacheri, Bengaluru 560001', helpline: '080-22954600', ecourtsUrl: 'https://karnatakajudiciary.kar.nic.in',
    pendingCivil: 224000, pendingCriminal: 58900, disposedLast12m: 78400, oldestPendingYears: 24, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_TN', courtTier: 'HIGH_COURT', code: 'HC_MADRAS',
    nameEn: 'Madras High Court (Chennai & Madurai Bench)', nameHi: 'मद्रास उच्च न्यायालय',
    complexAddress: 'High Court Buildings, Chennai 600104', helpline: '044-25301000', ecourtsUrl: 'https://hcmadras.tn.gov.in',
    pendingCivil: 408000, pendingCriminal: 121000, disposedLast12m: 112000, oldestPendingYears: 26, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_GJ', courtTier: 'HIGH_COURT', code: 'HC_GUJARAT',
    nameEn: 'High Court of Gujarat', nameHi: 'गुजरात उच्च न्यायालय',
    complexAddress: 'Sola, S.G. Highway, Ahmedabad 380060', helpline: '079-27664601', ecourtsUrl: 'https://gujarathighcourt.nic.in',
    pendingCivil: 109000, pendingCriminal: 56200, disposedLast12m: 64100, oldestPendingYears: 25, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_WB', courtTier: 'HIGH_COURT', code: 'HC_CALCUTTA',
    nameEn: 'Calcutta High Court', nameHi: 'कलकत्ता उच्च न्यायालय',
    complexAddress: 'Esplanade Row West, Kolkata 700001', helpline: '033-22486090', ecourtsUrl: 'https://calcuttahighcourt.gov.in',
    pendingCivil: 158000, pendingCriminal: 48500, disposedLast12m: 51200, oldestPendingYears: 29, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'ST_RJ', courtTier: 'HIGH_COURT', code: 'HC_RAJASTHAN',
    nameEn: 'Rajasthan High Court (Jodhpur & Jaipur Bench)', nameHi: 'राजस्थान उच्च न्यायालय',
    complexAddress: 'Jodhpur / Jaipur Bench', helpline: '0291-2888100', ecourtsUrl: 'https://hcraj.nic.in',
    pendingCivil: 421000, pendingCriminal: 245000, disposedLast12m: 89000, oldestPendingYears: 27, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'D144', courtTier: 'DISTRICT_SESSIONS', code: 'DIST_COURT_D144',
    nameEn: 'District & Sessions Court, Gautam Buddha Nagar (Surajpur)', nameHi: 'ज़िला एवं सत्र न्यायालय, गौतम बुद्ध नगर (सूरजपुर)',
    complexAddress: 'Surajpur Court Complex, Greater Noida 201306', helpline: '0120-2569700', ecourtsUrl: 'https://districts.ecourts.gov.in/gautambuddhnagar',
    pendingCivil: 34200, pendingCriminal: 98400, disposedLast12m: 28900, oldestPendingYears: 14, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'D144', courtTier: 'CONSUMER_COMMISSION', code: 'DCDRC_D144',
    nameEn: 'District Consumer Disputes Redressal Commission (DCDRC GBN)', nameHi: 'ज़िला उपभोक्ता विवाद प्रतितोष आयोग, गौतम बुद्ध नगर',
    complexAddress: 'Surajpur Complex, Greater Noida', helpline: '1915', ecourtsUrl: 'https://e-jagriti.gov.in',
    pendingCivil: 3480, pendingCriminal: 0, disposedLast12m: 1420, oldestPendingYears: 5, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'D144', courtTier: 'FAMILY_COURT', code: 'FAM_COURT_D144',
    nameEn: 'Principal Family Court, Gautam Buddha Nagar', nameHi: 'प्रधान पारिवारिक न्यायालय, गौतम बुद्ध नगर',
    complexAddress: 'District Court Campus, Surajpur', helpline: '0120-2569712', ecourtsUrl: 'https://districts.ecourts.gov.in/gautambuddhnagar',
    pendingCivil: 6150, pendingCriminal: 0, disposedLast12m: 2340, oldestPendingYears: 6, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'D144', courtTier: 'COMMERCIAL_COURT', code: 'COMM_COURT_D144',
    nameEn: 'Commercial Court (MSME & Commercial Disputes), GBN', nameHi: 'वाणिज्यिक न्यायालय (MSME एवं व्यापार विवाद), गौतम बुद्ध नगर',
    complexAddress: 'Surajpur Judicial Complex', helpline: '0120-2569740', ecourtsUrl: 'https://districts.ecourts.gov.in/gautambuddhnagar',
    pendingCivil: 1840, pendingCriminal: 0, disposedLast12m: 910, oldestPendingYears: 4, nextLokAdalat: '2026-12-12'
  },
  {
    nodeId: 'D144', courtTier: 'LEGAL_SERVICES_AUTHORITY', code: 'DLSA_D144',
    nameEn: 'District Legal Services Authority (DLSA GBN — Free Legal Aid)', nameHi: 'ज़िला विधिक सेवा प्राधिकरण (DLSA — निःशुल्क विधिक सहायता)',
    complexAddress: 'ADR Bhawan, Surajpur Court Complex', helpline: '15100', ecourtsUrl: 'https://nalsa.gov.in',
    pendingCivil: 410, pendingCriminal: 220, disposedLast12m: 6800, oldestPendingYears: 1, nextLokAdalat: '2026-12-12'
  }
];
