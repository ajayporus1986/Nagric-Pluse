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

  // ---- Remaining Central Ministries (Allocation of Business Rules, Cabinet Secretariat) ----
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_AYUSH', nameEn: 'Ministry of AYUSH (Ayurveda, Yoga, Unani, Siddha, Homoeopathy)', nameHi: 'आयुष मंत्रालय', contactEn: 'Ayush Bhawan, GPO Complex, INA, New Delhi', contactHi: 'आयुष भवन, आईएनए, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_CHEMICALS', nameEn: 'Ministry of Chemicals & Fertilisers (Petro-Chemicals / Pharmaceuticals)', nameHi: 'रसायन एवं उर्वरक मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_CIVIL_AVIATION', nameEn: 'Ministry of Civil Aviation (DGCA / AAI / BCAS)', nameHi: 'नागर विमानन मंत्रालय', contactEn: 'Rajiv Gandhi Bhawan, New Delhi', contactHi: 'राजीव गांधी भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_COAL', nameEn: 'Ministry of Coal (Coal India Ltd / Mine Safety)', nameHi: 'कोयला मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_COOPERATION', nameEn: 'Ministry of Cooperation (Sahakar Bharati / Multi-State Cooperatives)', nameHi: 'सहकारिता मंत्रालय', contactEn: 'NDCC-II Building, New Delhi', contactHi: 'एनडीसीसी-II भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_CULTURE', nameEn: 'Ministry of Culture (ASI / National Museum / Archives)', nameHi: 'संस्कृति मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_DEFENCE', nameEn: 'Ministry of Defence (Army / Navy / Air Force / DRDO / Ex-Servicemen)', nameHi: 'रक्षा मंत्रालय', contactEn: 'South Block, New Delhi', contactHi: 'साउथ ब्लॉक, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_DONER', nameEn: 'Ministry of Development of North Eastern Region (DoNER / NEC)', nameHi: 'पूर्वोत्तर क्षेत्र विकास मंत्रालय', contactEn: 'Vigyan Bhawan Annexe, New Delhi', contactHi: 'विज्ञान भवन एनेक्सी, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_EARTH_SCIENCES', nameEn: 'Ministry of Earth Sciences (IMD / INCOIS Tsunami Warning)', nameHi: 'पृथ्वी विज्ञान मंत्रालय', contactEn: 'Prithvi Bhawan, New Delhi', contactHi: 'पृथ्वी भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_FINANCE', nameEn: 'Ministry of Finance (Economic Affairs / Expenditure / Revenue / DIPAM / Financial Services)', nameHi: 'वित्त मंत्रालय (आर्थिक कार्य / व्यय / राजस्व / वित्तीय सेवाएं)', contactEn: 'North Block, New Delhi', contactHi: 'नॉर्थ ब्लॉक, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_FISHERIES', nameEn: 'Ministry of Fisheries, Animal Husbandry & Dairying', nameHi: 'मत्स्य पालन, पशुपालन एवं डेयरी मंत्रालय', contactEn: 'Krishi Bhawan, New Delhi', contactHi: 'कृषि भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_FOOD_PROCESSING', nameEn: 'Ministry of Food Processing Industries (PMFME / Mega Food Parks)', nameHi: 'खाद्य प्रसंस्करण उद्योग मंत्रालय', contactEn: 'Panchsheel Bhawan, New Delhi', contactHi: 'पंचशील भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_HEAVY_INDUSTRIES', nameEn: 'Ministry of Heavy Industries (FAME / PLI Auto-Components)', nameHi: 'भारी उद्योग मंत्रालय', contactEn: 'Udyog Bhawan, New Delhi', contactHi: 'उद्योग भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_INFO_BROADCASTING', nameEn: 'Ministry of Information & Broadcasting (PIB / Doordarshan / All India Radio)', nameHi: 'सूचना और प्रसारण मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MINES', nameEn: 'Ministry of Mines (IBM / Mineral Royalty & Licensing)', nameHi: 'खान मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MINORITY', nameEn: 'Ministry of Minority Affairs (Scholarships / Waqf / Maulana Azad Foundation)', nameHi: 'अल्पसंख्यक कार्य मंत्रालय', contactEn: '11th Floor, Paryavaran Bhawan, New Delhi', contactHi: 'पर्यावरण भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_NRE', nameEn: 'Ministry of New & Renewable Energy (Solar / Wind / Green Hydrogen)', nameHi: 'नवीन और नवीकरणीय ऊर्जा मंत्रालय', contactEn: 'Block-14, CGO Complex, New Delhi', contactHi: 'ब्लॉक-14, सीजीओ कॉम्प्लेक्स, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_PANCHAYATI_RAJ', nameEn: 'Ministry of Panchayati Raj (e-Gram Swaraj / RGSA)', nameHi: 'पंचायती राज मंत्रालय', contactEn: 'Krishi Bhawan, New Delhi', contactHi: 'कृषि भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_PARLIAMENTARY', nameEn: 'Ministry of Parliamentary Affairs', nameHi: 'संसदीय कार्य मंत्रालय', contactEn: 'Parliament House Annexe, New Delhi', contactHi: 'संसद भवन एनेक्सी, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_DOPT', nameEn: 'Ministry of Personnel, Public Grievances & Pensions (DoPT / CPGRAMS / UPSC Coord.)', nameHi: 'कार्मिक, लोक शिकायत एवं पेंशन मंत्रालय', contactEn: 'North Block, New Delhi', contactHi: 'नॉर्थ ब्लॉक, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_PETROLEUM', nameEn: 'Ministry of Petroleum & Natural Gas (PESO / LPG / PNG)', nameHi: 'पेट्रोलियम और प्राकृतिक गैस मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_PORTS_SHIPPING', nameEn: 'Ministry of Ports, Shipping & Waterways (Sagarmala / IWAI)', nameHi: 'पत्तन, पोत परिवहन और जलमार्ग मंत्रालय', contactEn: 'Transport Bhawan, New Delhi', contactHi: 'परिवहन भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_SCIENCE_TECH', nameEn: 'Ministry of Science & Technology (DST / DBT / CSIR)', nameHi: 'विज्ञान और प्रौद्योगिकी मंत्रालय', contactEn: 'Technology Bhawan, New Delhi', contactHi: 'टेक्नोलॉजी भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_SKILL_DEV', nameEn: 'Ministry of Skill Development & Entrepreneurship (PMKVY / NCVET)', nameHi: 'कौशल विकास और उद्यमिता मंत्रालय', contactEn: 'Kaushal Bhawan, New Delhi', contactHi: 'कौशल भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_SOCIAL_JUSTICE', nameEn: 'Ministry of Social Justice & Empowerment (SC/OBC Welfare / Disability)', nameHi: 'सामाजिक न्याय और अधिकारिता मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_MOSPI', nameEn: 'Ministry of Statistics & Programme Implementation (NSSO / CSO)', nameHi: 'सांख्यिकी और कार्यक्रम कार्यान्वयन मंत्रालय', contactEn: 'Sardar Patel Bhawan, New Delhi', contactHi: 'सरदार पटेल भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_STEEL', nameEn: 'Ministry of Steel (SAIL / Steel Quality Control)', nameHi: 'इस्पात मंत्रालय', contactEn: 'Udyog Bhawan, New Delhi', contactHi: 'उद्योग भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_TEXTILES', nameEn: 'Ministry of Textiles (Handloom / Handicrafts / PM MITRA Parks)', nameHi: 'वस्त्र मंत्रालय', contactEn: 'Udyog Bhawan, New Delhi', contactHi: 'उद्योग भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_TOURISM', nameEn: 'Ministry of Tourism (Incredible India / Tourist Facilitation)', nameHi: 'पर्यटन मंत्रालय', contactEn: 'Transport Bhawan, New Delhi', contactHi: 'परिवहन भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_TRIBAL', nameEn: 'Ministry of Tribal Affairs (TRIFED / Eklavya Schools / Van Dhan)', nameHi: 'जनजातीय कार्य मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_WCD', nameEn: 'Ministry of Women & Child Development (POSHAN / Anganwadi / One Stop Centre)', nameHi: 'महिला और बाल विकास मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },
  { nodeId: 'IN', kind: 'MINISTRY', entityLevel: 'CENTRAL', canonicalCode: 'MIN_YOUTH_SPORTS', nameEn: 'Ministry of Youth Affairs & Sports (Khelo India / SAI)', nameHi: 'युवा कार्यक्रम और खेल मंत्रालय', contactEn: 'Shastri Bhawan, New Delhi', contactHi: 'शास्त्री भवन, नई दिल्ली' },

  // ---- Apex / Cabinet-level bodies and standalone central departments ------
  { nodeId: 'IN', kind: 'DEPARTMENT', entityLevel: 'CENTRAL', canonicalCode: 'DEPT_ATOMIC_ENERGY', nameEn: 'Department of Atomic Energy (DAE / BARC / NPCIL)', nameHi: 'परमाणु ऊर्जा विभाग', contactEn: 'Anushakti Bhawan, Mumbai', contactHi: 'अणुशक्ति भवन, मुंबई' },
  { nodeId: 'IN', kind: 'DEPARTMENT', entityLevel: 'CENTRAL', canonicalCode: 'DEPT_SPACE', nameEn: 'Department of Space (ISRO / IN-SPACe)', nameHi: 'अंतरिक्ष विभाग', contactEn: 'Antariksh Bhawan, Bengaluru', contactHi: 'अंतरिक्ष भवन, बेंगलुरु' },
  { nodeId: 'IN', kind: 'STATUTORY_AUTHORITY', entityLevel: 'CENTRAL', canonicalCode: 'CABINET_SECRETARIAT', nameEn: 'Cabinet Secretariat (Coordination of Union Govt Business)', nameHi: 'मंत्रिमंडल सचिवालय', contactEn: 'Rashtrapati Bhawan Annexe, New Delhi', contactHi: 'राष्ट्रपति भवन एनेक्सी, नई दिल्ली' },
  { nodeId: 'IN', kind: 'STATUTORY_AUTHORITY', entityLevel: 'CENTRAL', canonicalCode: 'PMO', nameEn: "Prime Minister's Office (PMO / PG Portal Escalation)", nameHi: 'प्रधानमंत्री कार्यालय', contactEn: 'South Block, New Delhi', contactHi: 'साउथ ब्लॉक, नई दिल्ली' },
  { nodeId: 'IN', kind: 'STATUTORY_AUTHORITY', entityLevel: 'CENTRAL', canonicalCode: 'NITI_AAYOG', nameEn: 'NITI Aayog (Policy Planning & SDG Monitoring)', nameHi: 'नीति आयोग', contactEn: 'Sansad Marg, New Delhi', contactHi: 'संसद मार्ग, नई दिल्ली' },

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

  // ---- Union Territory Administrations (8 UTs — directly Centre-administered) ----
  { nodeId: 'UT_DL', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_DL_GNCTD', nameEn: 'Govt. of NCT of Delhi — Revenue, PWD & Power (DERC) Secretariat', nameHi: 'दिल्ली राष्ट्रीय राजधानी क्षेत्र सरकार — राजस्व, लोक निर्माण एवं विद्युत सचिवालय', contactEn: 'Delhi Secretariat, I.P. Estate, New Delhi', contactHi: 'दिल्ली सचिवालय, आईपी एस्टेट, नई दिल्ली' },
  { nodeId: 'UT_DL', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'UT_DL_LG', nameEn: "Lieutenant Governor's Secretariat, Delhi (L-G Raj Niwas)", nameHi: 'उपराज्यपाल सचिवालय, दिल्ली (राज निवास)', contactEn: 'Raj Niwas, Delhi', contactHi: 'राज निवास, दिल्ली' },
  { nodeId: 'UT_JK', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_JK_GAD', nameEn: 'Govt. of J&K — General Administration, Revenue & Relief (Migrants) Dept.', nameHi: 'जम्मू-कश्मीर सरकार — सामान्य प्रशासन, राजस्व एवं राहत (प्रवासी) विभाग', contactEn: 'Civil Secretariat, Srinagar/Jammu (Darbar Move)', contactHi: 'सिविल सचिवालय, श्रीनगर/जम्मू' },
  { nodeId: 'UT_JK', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'UT_JK_LG', nameEn: "Lieutenant Governor's Secretariat, Jammu & Kashmir", nameHi: 'उपराज्यपाल सचिवालय, जम्मू और कश्मीर', contactEn: 'Raj Bhawan, Srinagar/Jammu', contactHi: 'राज भवन, श्रीनगर/जम्मू' },
  { nodeId: 'UT_LA', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_LA_HILL_COUNCIL', nameEn: 'Ladakh Autonomous Hill Development Council (LAHDC Leh/Kargil) & UT Secretariat', nameHi: 'लद्दाख स्वायत्त पर्वतीय विकास परिषद एवं केंद्रशासित प्रदेश सचिवालय', contactEn: 'UT Secretariat, Leh', contactHi: 'केंद्रशासित प्रदेश सचिवालय, लेह' },
  { nodeId: 'UT_PY', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_PY_SECRETARIAT', nameEn: 'Govt. of Puducherry — Revenue, Civil Supplies & PWD Secretariat', nameHi: 'पुदुचेरी सरकार — राजस्व, नागरिक आपूर्ति एवं लोक निर्माण सचिवालय', contactEn: 'Chief Secretariat, Puducherry', contactHi: 'मुख्य सचिवालय, पुदुचेरी' },
  { nodeId: 'UT_CH', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_CH_ADMINISTRATION', nameEn: 'Chandigarh Administration — Estate Office, Transport & Electricity Dept.', nameHi: 'चंडीगढ़ प्रशासन — संपदा कार्यालय, परिवहन एवं विद्युत विभाग', contactEn: 'UT Secretariat, Sector 9, Chandigarh', contactHi: 'केंद्रशासित प्रदेश सचिवालय, सेक्टर 9, चंडीगढ़' },
  { nodeId: 'UT_AN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_AN_SECRETARIAT', nameEn: 'Andaman & Nicobar Administration — Revenue, Shipping & Tribal Welfare Secretariat', nameHi: 'अंडमान एवं निकोबार प्रशासन — राजस्व, नौवहन एवं जनजातीय कल्याण सचिवालय', contactEn: 'Secretariat, Port Blair', contactHi: 'सचिवालय, पोर्ट ब्लेयर' },
  { nodeId: 'UT_LD', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_LD_SECRETARIAT', nameEn: 'Lakshadweep Administration — Revenue, Shipping & Fisheries Secretariat', nameHi: 'लक्षद्वीप प्रशासन — राजस्व, नौवहन एवं मत्स्य सचिवालय', contactEn: 'Secretariat, Kavaratti', contactHi: 'सचिवालय, कवरत्ती' },
  { nodeId: 'UT_DD', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UT_DD_SECRETARIAT', nameEn: 'Dadra & Nagar Haveli and Daman & Diu Administration Secretariat', nameHi: 'दादरा और नगर हवेली और दमन और दीव प्रशासन सचिवालय', contactEn: 'Secretariat, Daman', contactHi: 'सचिवालय, दमन' },

  // ---- Uttar Pradesh State & District 144 specific entities (preserved) ----
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_REVENUE', nameEn: 'Board of Revenue, Uttar Pradesh', nameHi: 'राजस्व परिषद, उत्तर प्रदेश', contactEn: 'Lucknow / Collectorate', contactHi: 'लखनऊ / कलेक्ट्रेट' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_POLLUTION', nameEn: 'UP Pollution Control Board (UPPCB)', nameHi: 'उ.प्र. प्रदूषण नियंत्रण बोर्ड', contactEn: 'TC-12V, Vibhuti Khand, Lucknow', contactHi: 'विभूति खंड, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_FOOD', nameEn: 'Food & Civil Supplies Department (UP)', nameHi: 'खाद्य एवं रसद विभाग (उ.प्र.)', contactEn: 'Jawahar Bhawan, Lucknow', contactHi: 'जवाहर भवन, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_TRANSPORT', nameEn: 'Uttar Pradesh Transport Department (RTO)', nameHi: 'परिवहन विभाग, उत्तर प्रदेश (RTO)', contactEn: 'Tehri Kothi, Lucknow', contactHi: 'टेढ़ी कोठी, लखनऊ' },
  { nodeId: 'UP', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'UP_INVEST_UDYOG', nameEn: 'Nivesh Mitra & Directorate of Industries / MSME (UP)', nameHi: 'निवेश मित्र एवं उद्योग / MSME निदेशालय (उ.प्र.)', contactEn: 'Udyog Bandhu, Lucknow', contactHi: 'उद्योग बंधु, लखनऊ' },

  // ---- Maharashtra State Departments (ST_MH) --------------------------------
  { nodeId: 'ST_MH', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'MH_REVENUE', nameEn: 'Revenue & Forest Department, Maharashtra (Mahsul Vibhag)', nameHi: 'महसूल व वन विभाग, महाराष्ट्र', contactEn: 'Mantralaya, Mumbai', contactHi: 'मंत्रालय, मुंबई' },
  { nodeId: 'ST_MH', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'MH_POLLUTION', nameEn: 'Maharashtra Pollution Control Board (MPCB)', nameHi: 'महाराष्ट्र प्रदूषण नियंत्रण मंडळ', contactEn: 'Kalpataru Point, Sion, Mumbai', contactHi: 'कल्पतरू पॉइंट, सायन, मुंबई' },
  { nodeId: 'ST_MH', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'MH_FOOD', nameEn: 'Food, Civil Supplies & Consumer Protection Dept. (Maharashtra)', nameHi: 'अन्न, नागरी पुरवठा व ग्राहक संरक्षण विभाग (महाराष्ट्र)', contactEn: 'Mantralaya, Mumbai', contactHi: 'मंत्रालय, मुंबई' },
  { nodeId: 'ST_MH', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'MH_TRANSPORT', nameEn: 'Maharashtra Motor Vehicle Department (RTO)', nameHi: 'महाराष्ट्र परिवहन विभाग (RTO)', contactEn: 'Transport Commissionerate, Mumbai', contactHi: 'परिवहन आयुक्तालय, मुंबई' },
  { nodeId: 'ST_MH', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'MH_MIDC', nameEn: 'Maharashtra Industrial Development Corporation (MIDC)', nameHi: 'महाराष्ट्र औद्योगिक विकास महामंडळ', contactEn: 'MIDC Bhavan, Andheri, Mumbai', contactHi: 'MIDC भवन, अंधेरी, मुंबई' },

  // ---- Karnataka State Departments (ST_KA) ----------------------------------
  { nodeId: 'ST_KA', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'KA_REVENUE', nameEn: 'Revenue Department, Karnataka (Bhoomi Land Records)', nameHi: 'राजस्व विभाग, कर्नाटक (भूमि भू-अभिलेख)', contactEn: 'Vidhana Soudha, Bengaluru', contactHi: 'विधान सौध, बेंगलुरु' },
  { nodeId: 'ST_KA', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'KA_POLLUTION', nameEn: 'Karnataka State Pollution Control Board (KSPCB)', nameHi: 'कर्नाटक राज्य प्रदूषण नियंत्रण मंडळ', contactEn: 'Parisara Bhavan, Bengaluru', contactHi: 'परिसर भवन, बेंगलुरु' },
  { nodeId: 'ST_KA', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'KA_FOOD', nameEn: 'Food, Civil Supplies & Consumer Affairs Dept. (Karnataka)', nameHi: 'खाद्य, नागरिक आपूर्ति एवं उपभोक्ता मामले विभाग (कर्नाटक)', contactEn: 'Vikasa Soudha, Bengaluru', contactHi: 'विकास सौध, बेंगलुरु' },
  { nodeId: 'ST_KA', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'KA_TRANSPORT', nameEn: 'Karnataka Transport Department (RTO)', nameHi: 'कर्नाटक परिवहन विभाग (RTO)', contactEn: 'Transport Commissionerate, Bengaluru', contactHi: 'परिवहन आयुक्तालय, बेंगलुरु' },
  { nodeId: 'ST_KA', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'KA_KIADB', nameEn: 'Karnataka Industrial Area Development Board (KIADB)', nameHi: 'कर्नाटक औद्योगिक क्षेत्र विकास मंडळ', contactEn: 'Khanija Bhavan, Bengaluru', contactHi: 'खनिज भवन, बेंगलुरु' },

  // ---- Tamil Nadu State Departments (ST_TN) ---------------------------------
  { nodeId: 'ST_TN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'TN_REVENUE', nameEn: 'Revenue & Disaster Management Dept., Tamil Nadu', nameHi: 'राजस्व एवं आपदा प्रबंधन विभाग, तमिल नाडु', contactEn: 'Secretariat, Fort St. George, Chennai', contactHi: 'सचिवालय, फोर्ट सेंट जॉर्ज, चेन्नई' },
  { nodeId: 'ST_TN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'TN_POLLUTION', nameEn: 'Tamil Nadu Pollution Control Board (TNPCB)', nameHi: 'तमिल नाडु प्रदूषण नियंत्रण बोर्ड', contactEn: '76 Mount Salai, Guindy, Chennai', contactHi: '76 माउंट सलाई, गिंडी, चेन्नई' },
  { nodeId: 'ST_TN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'TN_FOOD', nameEn: 'Civil Supplies & Consumer Protection Dept. (Tamil Nadu — TNCSC)', nameHi: 'नागरिक आपूर्ति एवं उपभोक्ता संरक्षण विभाग (तमिल नाडु)', contactEn: 'Ezhilagam, Chennai', contactHi: 'एझिलगम, चेन्नई' },
  { nodeId: 'ST_TN', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'TN_TRANSPORT', nameEn: 'Tamil Nadu Transport Department (RTO)', nameHi: 'तमिल नाडु परिवहन विभाग (RTO)', contactEn: 'Transport Commissionerate, Chennai', contactHi: 'परिवहन आयुक्तालय, चेन्नई' },
  { nodeId: 'ST_TN', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'TN_SIPCOT', nameEn: 'State Industries Promotion Corporation of Tamil Nadu (SIPCOT)', nameHi: 'तमिल नाडु राज्य उद्योग संवर्धन निगम (SIPCOT)', contactEn: 'Thiru Vi Ka Industrial Estate, Chennai', contactHi: 'तिरु वि का औद्योगिक एस्टेट, चेन्नई' },

  // ---- Gujarat State Departments (ST_GJ) ------------------------------------
  { nodeId: 'ST_GJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'GJ_REVENUE', nameEn: 'Revenue Department, Gujarat (Mahesul Vibhag)', nameHi: 'महसूल विभाग, गुजरात', contactEn: 'Sachivalaya, Gandhinagar', contactHi: 'सचिवालय, गांधीनगर' },
  { nodeId: 'ST_GJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'GJ_POLLUTION', nameEn: 'Gujarat Pollution Control Board (GPCB)', nameHi: 'गुजरात प्रदूषण नियंत्रण बोर्ड', contactEn: 'Paryavaran Bhavan, Gandhinagar', contactHi: 'पर्यावरण भवन, गांधीनगर' },
  { nodeId: 'ST_GJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'GJ_FOOD', nameEn: 'Food & Civil Supplies Dept., Gujarat', nameHi: 'खाद्य, नागरिक पुरवठा विभाग, गुजरात', contactEn: 'Sachivalaya, Gandhinagar', contactHi: 'सचिवालय, गांधीनगर' },
  { nodeId: 'ST_GJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'GJ_TRANSPORT', nameEn: 'Gujarat Transport Department (RTO)', nameHi: 'गुजरात परिवहन विभाग (RTO)', contactEn: 'Transport Commissionerate, Gandhinagar', contactHi: 'परिवहन आयुक्तालय, गांधीनगर' },
  { nodeId: 'ST_GJ', kind: 'STATUTORY_AUTHORITY', entityLevel: 'STATE', canonicalCode: 'GJ_GIDC', nameEn: 'Gujarat Industrial Development Corporation (GIDC)', nameHi: 'गुजरात औद्योगिक विकास निगम', contactEn: 'GIDC Bhavan, Gandhinagar', contactHi: 'GIDC भवन, गांधीनगर' },

  // ---- West Bengal State Departments (ST_WB) --------------------------------
  { nodeId: 'ST_WB', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'WB_REVENUE', nameEn: 'Land & Land Reforms Department, West Bengal', nameHi: 'भूमि एवं भूमि सुधार विभाग, पश्चिम बंगाल', contactEn: 'Nabanna, Howrah', contactHi: 'नबान्न, हावड़ा' },
  { nodeId: 'ST_WB', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'WB_POLLUTION', nameEn: 'West Bengal Pollution Control Board (WBPCB)', nameHi: 'पश्चिम बंगाल प्रदूषण नियंत्रण बोर्ड', contactEn: 'Paribesh Bhavan, Kolkata', contactHi: 'परिबेश भवन, कोलकाता' },
  { nodeId: 'ST_WB', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'WB_FOOD', nameEn: 'Food & Supplies Department, West Bengal', nameHi: 'खाद्य एवं आपूर्ति विभाग, पश्चिम बंगाल', contactEn: 'Khadya Bhavan, Kolkata', contactHi: 'खाद्य भवन, कोलकाता' },
  { nodeId: 'ST_WB', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'WB_TRANSPORT', nameEn: 'West Bengal Transport Department (RTO)', nameHi: 'पश्चिम बंगाल परिवहन विभाग (RTO)', contactEn: 'Transport Bhavan, Kolkata', contactHi: 'परिवहन भवन, कोलकाता' },

  // ---- Rajasthan State Departments (ST_RJ) ----------------------------------
  { nodeId: 'ST_RJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'RJ_REVENUE', nameEn: 'Revenue Department, Rajasthan (Board of Revenue, Ajmer)', nameHi: 'राजस्व विभाग, राजस्थान (राजस्व मंडल, अजमेर)', contactEn: 'Secretariat, Jaipur', contactHi: 'सचिवालय, जयपुर' },
  { nodeId: 'ST_RJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'RJ_POLLUTION', nameEn: 'Rajasthan State Pollution Control Board (RSPCB)', nameHi: 'राजस्थान राज्य प्रदूषण नियंत्रण मंडल', contactEn: 'Paryavaran Bhawan, Jhalana, Jaipur', contactHi: 'पर्यावरण भवन, झालाना, जयपुर' },
  { nodeId: 'ST_RJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'RJ_FOOD', nameEn: 'Food & Civil Supplies Dept., Rajasthan', nameHi: 'खाद्य एवं नागरिक आपूर्ति विभाग, राजस्थान', contactEn: 'Secretariat, Jaipur', contactHi: 'सचिवालय, जयपुर' },
  { nodeId: 'ST_RJ', kind: 'DEPARTMENT', entityLevel: 'STATE', canonicalCode: 'RJ_TRANSPORT', nameEn: 'Rajasthan Transport Department (RTO)', nameHi: 'राजस्थान परिवहन विभाग (RTO)', contactEn: 'Transport Commissionerate, Jaipur', contactHi: 'परिवहन आयुक्तालय, जयपुर' },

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

  // ---- Services for the Remaining 32 Central Ministries & Apex Bodies -------
  { nodeId: 'IN', code: 'nat_ayush_facility', canonicalCode: 'MIN_AYUSH', nameEn: 'AYUSH Hospital/Dispensary Treatment Denial & Practitioner Registration (NCISM)', nameHi: 'आयुष अस्पताल उपचार इनकार एवं चिकित्सक पंजीकरण', departmentEn: 'Ministry of AYUSH', departmentHi: 'आयुष मंत्रालय', slaDays: 10 },
  { nodeId: 'IN', code: 'nat_fertiliser_blackmarket', canonicalCode: 'MIN_CHEMICALS', nameEn: 'Subsidised Fertiliser Black-Marketing & Pharma Drug Price (NPPA) Overcharge', nameHi: 'उर्वरक कालाबाजारी एवं दवा मूल्य (NPPA) अधिक वसूली', departmentEn: 'Dept. of Fertilisers & Dept. of Pharmaceuticals', departmentHi: 'उर्वरक विभाग एवं औषधि विभाग', slaDays: 10 },
  { nodeId: 'IN', code: 'nat_air_passenger_rights', canonicalCode: 'MIN_CIVIL_AVIATION', nameEn: 'Flight Delay/Cancellation Refund, Baggage Loss & Airport Facility (AirSewa)', nameHi: 'उड़ान विलंब/रद्द रिफंड, सामान हानि एवं हवाई अड्डा सुविधा (AirSewa)', departmentEn: 'DGCA / Airports Authority of India', departmentHi: 'नागर विमानन महानिदेशालय / भारतीय विमानपत्तन प्राधिकरण', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_coal_mine_safety', canonicalCode: 'MIN_COAL', nameEn: 'Illegal Coal Mining, Mine Safety Violation & Rehabilitation Compensation', nameHi: 'अवैध कोयला खनन, खनन सुरक्षा उल्लंघन एवं पुनर्वास मुआवजा', departmentEn: 'Ministry of Coal / Coal India Ltd', departmentHi: 'कोयला मंत्रालय / कोल इंडिया लिमिटेड', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_cooperative_society', canonicalCode: 'MIN_COOPERATION', nameEn: 'Multi-State Cooperative Society Registration, Election & Member Grievance', nameHi: 'बहु-राज्य सहकारी समिति पंजीकरण, चुनाव एवं सदस्य शिकायत', departmentEn: 'Ministry of Cooperation', departmentHi: 'सहकारिता मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_heritage_monument', canonicalCode: 'MIN_CULTURE', nameEn: 'Protected Monument Encroachment/Damage & ASI Site Maintenance Complaint', nameHi: 'संरक्षित स्मारक अतिक्रमण/क्षति एवं ASI रखरखाव शिकायत', departmentEn: 'Archaeological Survey of India (ASI)', departmentHi: 'भारतीय पुरातत्व सर्वेक्षण', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_exservicemen_pension', canonicalCode: 'MIN_DEFENCE', nameEn: 'Ex-Servicemen Pension (ECHS/OROP) Grievance & Cantonment Civic Services', nameHi: 'भूतपूर्व सैनिक पेंशन (ECHS/OROP) शिकायत एवं छावनी नागरिक सेवा', departmentEn: 'Dept. of Ex-Servicemen Welfare / Cantonment Board', departmentHi: 'भूतपूर्व सैनिक कल्याण विभाग / छावनी बोर्ड', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_doner_ne_scheme', canonicalCode: 'MIN_DONER', nameEn: 'North-East Special Infrastructure Scheme (NESIDS) Project Delay/Diversion', nameHi: 'पूर्वोत्तर विशेष अवसंरचना योजना परियोजना विलंब/डायवर्जन', departmentEn: 'Ministry of DoNER', departmentHi: 'पूर्वोत्तर क्षेत्र विकास मंत्रालय', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_imd_weather_alert', canonicalCode: 'MIN_EARTH_SCIENCES', nameEn: 'IMD Weather/Cyclone Alert Failure & Seismic/Tsunami Warning System Complaint', nameHi: 'मौसम विभाग चेतावनी विफलता एवं भूकंप/सुनामी चेतावनी तंत्र शिकायत', departmentEn: 'India Meteorological Department (IMD)', departmentHi: 'भारत मौसम विज्ञान विभाग', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_pension_grievance', canonicalCode: 'MIN_FINANCE', nameEn: 'Government Pension Disbursal Delay, DIPAM Disinvestment & Public Sector Bank Service', nameHi: 'सरकारी पेंशन वितरण विलंब, विनिवेश एवं सरकारी बैंक सेवा शिकायत', departmentEn: 'Dept. of Expenditure / DIPAM / Financial Services', departmentHi: 'व्यय विभाग / विनिवेश विभाग / वित्तीय सेवा विभाग', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_fishery_license', canonicalCode: 'MIN_FISHERIES', nameEn: 'Fishing License, Boat Subsidy (PMMSY) & Livestock/Dairy Insurance Claim', nameHi: 'मत्स्य लाइसेंस, नाव सब्सिडी (PMMSY) एवं पशुधन/डेयरी बीमा दावा', departmentEn: 'Dept. of Fisheries / Animal Husbandry & Dairying', departmentHi: 'मत्स्य विभाग / पशुपालन एवं डेयरी विभाग', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_food_processing_unit', canonicalCode: 'MIN_FOOD_PROCESSING', nameEn: 'PMFME Food Processing Unit Subsidy & Mega Food Park Grievance', nameHi: 'पीएमएफएमई खाद्य प्रसंस्करण इकाई सब्सिडी एवं मेगा फूड पार्क शिकायत', departmentEn: 'Ministry of Food Processing Industries', departmentHi: 'खाद्य प्रसंस्करण उद्योग मंत्रालय', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_fame_ev_subsidy', canonicalCode: 'MIN_HEAVY_INDUSTRIES', nameEn: 'FAME EV Subsidy Delay & Auto Component PLI Scheme Grievance', nameHi: 'FAME इलेक्ट्रिक वाहन सब्सिडी विलंब एवं पीएलआई योजना शिकायत', departmentEn: 'Ministry of Heavy Industries', departmentHi: 'भारी उद्योग मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_broadcast_content', canonicalCode: 'MIN_INFO_BROADCASTING', nameEn: 'Cable TV/DTH Service Complaint, Objectionable Content & Community Radio Licensing', nameHi: 'केबल टीवी/डीटीएच शिकायत, आपत्तिजनक सामग्री एवं सामुदायिक रेडियो लाइसेंस', departmentEn: 'Ministry of Information & Broadcasting', departmentHi: 'सूचना और प्रसारण मंत्रालय', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_illegal_mining', canonicalCode: 'MIN_MINES', nameEn: 'Illegal Sand/Mineral Mining, Royalty Evasion & Quarry Safety Complaint', nameHi: 'अवैध बालू/खनिज खनन, रॉयल्टी चोरी एवं खदान सुरक्षा शिकायत', departmentEn: 'Indian Bureau of Mines (IBM)', departmentHi: 'भारतीय खान ब्यूरो', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_minority_scholarship', canonicalCode: 'MIN_MINORITY', nameEn: 'Pre/Post-Matric Minority Scholarship Delay & Waqf Property Encroachment', nameHi: 'अल्पसंख्यक छात्रवृत्ति विलंब एवं वक्फ संपत्ति अतिक्रमण', departmentEn: 'Ministry of Minority Affairs', departmentHi: 'अल्पसंख्यक कार्य मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_renewable_subsidy', canonicalCode: 'MIN_NRE', nameEn: 'Solar/Wind Project Approval Delay & Renewable Energy Subsidy Disbursal', nameHi: 'सौर/पवन परियोजना स्वीकृति विलंब एवं नवीकरणीय ऊर्जा सब्सिडी वितरण', departmentEn: 'Ministry of New & Renewable Energy', departmentHi: 'नवीन और नवीकरणीय ऊर्जा मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'gp_egramswaraj_audit', canonicalCode: 'MIN_PANCHAYATI_RAJ', nameEn: 'e-GramSwaraj Fund Misuse, Panchayat Audit Objection & RGSA Grant Delay', nameHi: 'ई-ग्रामस्वराज निधि दुरुपयोग, पंचायत लेखा आपत्ति एवं RGSA अनुदान विलंब', departmentEn: 'Ministry of Panchayati Raj', departmentHi: 'पंचायती राज मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_mp_grievance_escalation', canonicalCode: 'MIN_PARLIAMENTARY', nameEn: 'MP/MLA Constituency Grievance Escalation & Parliamentary Question Follow-up', nameHi: 'सांसद/विधायक निर्वाचन क्षेत्र शिकायत एवं संसदीय प्रश्न अनुवर्ती', departmentEn: 'Ministry of Parliamentary Affairs', departmentHi: 'संसदीय कार्य मंत्रालय', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_cpgrams_escalation', canonicalCode: 'MIN_DOPT', nameEn: 'CPGRAMS Central Grievance Escalation, RTI First Appeal & Pension (PPO) Delay', nameHi: 'CPGRAMS केंद्रीय शिकायत अनुवर्ती, RTI प्रथम अपील एवं पेंशन (PPO) विलंब', departmentEn: 'DoPT / Dept. of Administrative Reforms & Public Grievances', departmentHi: 'कार्मिक विभाग / प्रशासनिक सुधार एवं लोक शिकायत विभाग', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_lpg_png_connection', canonicalCode: 'MIN_PETROLEUM', nameEn: 'LPG Cylinder Short Delivery, PNG Connection Delay & Ujjwala Refill Subsidy', nameHi: 'एलपीजी सिलेंडर कम आपूर्ति, पीएनजी कनेक्शन विलंब एवं उज्ज्वला रिफिल सब्सिडी', departmentEn: 'Ministry of Petroleum & Natural Gas / OMC', departmentHi: 'पेट्रोलियम और प्राकृतिक गैस मंत्रालय', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_port_shipping_cargo', canonicalCode: 'MIN_PORTS_SHIPPING', nameEn: 'Major Port Cargo Delay, Inland Waterway Navigation Hazard & Sagarmala Project Grievance', nameHi: 'प्रमुख बंदरगाह माल विलंब, अंतर्देशीय जलमार्ग नौवहन खतरा एवं सागरमाला शिकायत', departmentEn: 'Ministry of Ports, Shipping & Waterways', departmentHi: 'पत्तन, पोत परिवहन और जलमार्ग मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_research_grant_delay', canonicalCode: 'MIN_SCIENCE_TECH', nameEn: 'DST/DBT Research Grant Disbursal Delay & CSIR Lab Technology Transfer Dispute', nameHi: 'डीएसटी/डीबीटी अनुसंधान अनुदान विलंब एवं सीएसआईआर प्रौद्योगिकी हस्तांतरण विवाद', departmentEn: 'Dept. of Science & Technology / Dept. of Biotechnology', departmentHi: 'विज्ञान और प्रौद्योगिकी विभाग / जैव प्रौद्योगिकी विभाग', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_pmkvy_certification', canonicalCode: 'MIN_SKILL_DEV', nameEn: 'PMKVY Training Centre Fraud, Certificate Delay & NCVET Accreditation Complaint', nameHi: 'पीएमकेवीवाई प्रशिक्षण केंद्र धोखाधड़ी, प्रमाणपत्र विलंब एवं NCVET शिकायत', departmentEn: 'Ministry of Skill Development & Entrepreneurship', departmentHi: 'कौशल विकास और उद्यमिता मंत्रालय', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_sc_obc_scholarship', canonicalCode: 'MIN_SOCIAL_JUSTICE', nameEn: 'SC/OBC Post-Matric Scholarship Delay & Disability (UDID) Certificate/Aid Grievance', nameHi: 'एससी/ओबीसी छात्रवृत्ति विलंब एवं दिव्यांगता (UDID) प्रमाणपत्र/सहायता शिकायत', departmentEn: 'Dept. of Social Justice / Dept. of Empowerment of Persons with Disabilities', departmentHi: 'सामाजिक न्याय विभाग / दिव्यांगजन सशक्तिकरण विभाग', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_census_survey_data', canonicalCode: 'MIN_MOSPI', nameEn: 'NSSO Survey Enumerator Misconduct & Economic Census Data Correction Request', nameHi: 'एनएसएसओ सर्वेक्षण गणनाकार दुर्व्यवहार एवं आर्थिक जनगणना डेटा सुधार अनुरोध', departmentEn: 'National Sample Survey Office (NSSO)', departmentHi: 'राष्ट्रीय प्रतिदर्श सर्वेक्षण कार्यालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_steel_quality_bis', canonicalCode: 'MIN_STEEL', nameEn: 'Sub-Standard Steel Supply (BIS Violation) & SAIL Plant Township Civic Issue', nameHi: 'घटिया इस्पात आपूर्ति (BIS उल्लंघन) एवं सेल टाउनशिप नागरिक समस्या', departmentEn: 'Ministry of Steel / SAIL', departmentHi: 'इस्पात मंत्रालय / सेल', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_handloom_weaver_id', canonicalCode: 'MIN_TEXTILES', nameEn: 'Handloom Weaver ID Card, MITRA Park Allotment & Raw Material Subsidy', nameHi: 'हथकरघा बुनकर पहचान पत्र, मित्र पार्क आवंटन एवं कच्चा माल सब्सिडी', departmentEn: 'Ministry of Textiles', departmentHi: 'वस्त्र मंत्रालय', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_tourist_facilitation', canonicalCode: 'MIN_TOURISM', nameEn: 'Tourist Harassment/Overcharging, Heritage Site Facility & Incredible India Helpline', nameHi: 'पर्यटक उत्पीड़न/अधिक वसूली, धरोहर स्थल सुविधा एवं पर्यटन हेल्पलाइन', departmentEn: 'Ministry of Tourism', departmentHi: 'पर्यटन मंत्रालय', slaDays: 10 },
  { nodeId: 'IN', code: 'nat_tribal_land_rights', canonicalCode: 'MIN_TRIBAL', nameEn: 'Forest Rights Act (FRA) Pattas Delay, Eklavya School & TRIFED MSP Procurement', nameHi: 'वन अधिकार अधिनियम पट्टा विलंब, एकलव्य विद्यालय एवं ट्राइफेड MSP खरीद', departmentEn: 'Ministry of Tribal Affairs', departmentHi: 'जनजातीय कार्य मंत्रालय', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_anganwadi_poshan', canonicalCode: 'MIN_WCD', nameEn: 'Anganwadi Nutrition (POSHAN) Supply Gap, One Stop Centre & Child Helpline (1098)', nameHi: 'आंगनवाड़ी पोषण आपूर्ति अंतराल, वन स्टॉप सेंटर एवं चाइल्ड हेल्पलाइन (1098)', departmentEn: 'Ministry of Women & Child Development', departmentHi: 'महिला और बाल विकास मंत्रालय', slaDays: 7 },
  { nodeId: 'IN', code: 'nat_khelo_india_sai', canonicalCode: 'MIN_YOUTH_SPORTS', nameEn: 'Khelo India Scheme Delay & SAI Sports Academy Admission/Facility Grievance', nameHi: 'खेलो इंडिया योजना विलंब एवं साई खेल अकादमी प्रवेश/सुविधा शिकायत', departmentEn: 'Ministry of Youth Affairs & Sports', departmentHi: 'युवा कार्यक्रम और खेल मंत्रालय', slaDays: 15 },
  { nodeId: 'IN', code: 'nat_pmo_escalation', canonicalCode: 'PMO', nameEn: "PMO Public Grievance (PG) Portal Final Escalation for Unresolved Central Cases", nameHi: 'पीएमओ लोक शिकायत पोर्टल अंतिम अनुवर्ती — अनसुलझे केंद्रीय मामले', departmentEn: "Prime Minister's Office", departmentHi: 'प्रधानमंत्री कार्यालय', slaDays: 45 },
  { nodeId: 'IN', code: 'nat_pmay_urban_housing', canonicalCode: 'MIN_MOHUA', nameEn: 'PMAY-Urban Housing Allotment, AMRUT Civic Project Delay & Metro Rail Connectivity Complaint', nameHi: 'पीएमएवाई-शहरी आवास आवंटन, अमृत परियोजना विलंब एवं मेट्रो संपर्क शिकायत', departmentEn: 'Ministry of Housing & Urban Affairs', departmentHi: 'आवासन और शहरी कार्य मंत्रालय', slaDays: 30 },
  { nodeId: 'IN', code: 'nat_jal_jeevan_mission', canonicalCode: 'MIN_JAL', nameEn: 'Jal Jeevan Mission Tap Connection Delay & River Pollution / Namami Gange Complaint', nameHi: 'जल जीवन मिशन नल कनेक्शन विलंब एवं नदी प्रदूषण / नमामि गंगे शिकायत', departmentEn: 'Dept. of Drinking Water & Sanitation / Dept. of Water Resources', departmentHi: 'पेयजल एवं स्वच्छता विभाग / जल संसाधन विभाग', slaDays: 21 },
  { nodeId: 'IN', code: 'nat_csc_digital_service', canonicalCode: 'MIN_MEITY', nameEn: 'Common Service Centre (CSC) Overcharging, CERT-In Cybercrime Advisory & Aadhaar-UIDAI Correction', nameHi: 'सीएससी अधिक शुल्क, CERT-In साइबर सलाह एवं आधार सुधार शिकायत', departmentEn: 'Ministry of Electronics & IT (MeitY)', departmentHi: 'इलेक्ट्रॉनिकी और सूचना प्रौद्योगिकी मंत्रालय', slaDays: 10 },
  { nodeId: 'IN', code: 'blk_rural_road_pmgsy', canonicalCode: 'MIN_RURAL', nameEn: 'PMGSY Rural Road Construction Delay & DAY-NRLM Livelihood Mission Grievance', nameHi: 'पीएमजीएसवाई ग्रामीण सड़क निर्माण विलंब एवं आजीविका मिशन शिकायत', departmentEn: 'Dept. of Rural Development / Dept. of Land Resources', departmentHi: 'ग्रामीण विकास विभाग / भूमि संसाधन विभाग', slaDays: 30 },
  { nodeId: 'IN', code: 'jud_tribunal_rera_ngt', canonicalCode: 'MIN_LAW_JUSTICE', nameEn: 'RERA Builder Delay Complaint, NGT Environmental Violation & CAT Service Tribunal Filing', nameHi: 'रेरा बिल्डर विलंब शिकायत, NGT पर्यावरण उल्लंघन एवं कैट सेवा अपील', departmentEn: 'Dept. of Justice — Tribunals (RERA/NGT/CAT)', departmentHi: 'न्याय विभाग — अधिकरण (RERA/NGT/CAT)', slaDays: 30 },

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

  // ---- Union Territory Administration Services (8 UTs) ---------------------
  { nodeId: 'UT_DL', code: 'ut_dl_power_discom', canonicalCode: 'UT_DL_GNCTD', nameEn: 'Delhi DISCOM Billing Dispute, Water Tanker Request & PWD Road Repair', nameHi: 'दिल्ली डिस्कॉम बिल विवाद, पानी टैंकर अनुरोध एवं पीडब्ल्यूडी सड़क मरम्मत', departmentEn: 'GNCTD — Power, Water & PWD', departmentHi: 'दिल्ली सरकार — विद्युत, जल एवं लोक निर्माण', slaDays: 7 },
  { nodeId: 'UT_DL', code: 'ut_dl_lg_escalation', canonicalCode: 'UT_DL_LG', nameEn: "L-G Secretariat Escalation for Law & Order / Land / Police Subject Matters", nameHi: 'उपराज्यपाल सचिवालय अनुवर्ती — कानून-व्यवस्था / भूमि / पुलिस विषय', departmentEn: "Lieutenant Governor's Secretariat", departmentHi: 'उपराज्यपाल सचिवालय', slaDays: 21 },
  { nodeId: 'UT_JK', code: 'ut_jk_relief_migrant', canonicalCode: 'UT_JK_GAD', nameEn: 'Migrant Relief Disbursal Delay, Domicile Certificate & Revenue Land Record Dispute', nameHi: 'प्रवासी राहत वितरण विलंब, अधिवास प्रमाणपत्र एवं राजस्व भूमि अभिलेख विवाद', departmentEn: 'J&K General Administration & Revenue Dept.', departmentHi: 'जम्मू-कश्मीर सामान्य प्रशासन एवं राजस्व विभाग', slaDays: 21 },
  { nodeId: 'UT_JK', code: 'ut_jk_lg_escalation', canonicalCode: 'UT_JK_LG', nameEn: 'L-G Secretariat Escalation for Security, Land & Public Order Subject Matters', nameHi: 'उपराज्यपाल सचिवालय अनुवर्ती — सुरक्षा, भूमि एवं लोक व्यवस्था विषय', departmentEn: "Lieutenant Governor's Secretariat, J&K", departmentHi: 'उपराज्यपाल सचिवालय, जम्मू-कश्मीर', slaDays: 21 },
  { nodeId: 'UT_LA', code: 'ut_la_hill_council_grant', canonicalCode: 'UT_LA_HILL_COUNCIL', nameEn: 'LAHDC Development Grant Utilisation & High-Altitude Road/Power Infrastructure Delay', nameHi: 'LAHDC विकास अनुदान उपयोग एवं उच्च-तुंगता सड़क/विद्युत अवसंरचना विलंब', departmentEn: 'Ladakh Autonomous Hill Development Council', departmentHi: 'लद्दाख स्वायत्त पर्वतीय विकास परिषद', slaDays: 30 },
  { nodeId: 'UT_PY', code: 'ut_py_civil_supplies', canonicalCode: 'UT_PY_SECRETARIAT', nameEn: 'Puducherry PDS Ration Supply Gap & Coastal Erosion / PWD Road Grievance', nameHi: 'पुदुचेरी राशन आपूर्ति अंतराल एवं तटीय कटाव / पीडब्ल्यूडी शिकायत', departmentEn: 'Govt. of Puducherry — Civil Supplies & PWD', departmentHi: 'पुदुचेरी सरकार — नागरिक आपूर्ति एवं लोक निर्माण', slaDays: 15 },
  { nodeId: 'UT_CH', code: 'ut_ch_estate_allotment', canonicalCode: 'UT_CH_ADMINISTRATION', nameEn: 'Chandigarh Housing/Estate Allotment Dispute & Transport (CTU) Service Complaint', nameHi: 'चंडीगढ़ आवास/संपदा आवंटन विवाद एवं परिवहन (सीटीयू) सेवा शिकायत', departmentEn: 'Chandigarh Administration — Estate Office & CTU', departmentHi: 'चंडीगढ़ प्रशासन — संपदा कार्यालय एवं सीटीयू', slaDays: 15 },
  { nodeId: 'UT_AN', code: 'ut_an_shipping_tribal', canonicalCode: 'UT_AN_SECRETARIAT', nameEn: 'Inter-Island Shipping Schedule Delay & Tribal Reserve (PVTG) Welfare Grievance', nameHi: 'अंतर-द्वीप नौवहन कार्यक्रम विलंब एवं जनजातीय आरक्षित क्षेत्र कल्याण शिकायत', departmentEn: 'A&N Administration — Shipping & Tribal Welfare', departmentHi: 'अंडमान-निकोबार प्रशासन — नौवहन एवं जनजातीय कल्याण', slaDays: 21 },
  { nodeId: 'UT_LD', code: 'ut_ld_fisheries_shipping', canonicalCode: 'UT_LD_SECRETARIAT', nameEn: 'Lakshadweep Inter-Island Ferry Delay & Fisheries Cooperative Subsidy Grievance', nameHi: 'लक्षद्वीप अंतर-द्वीप नौका विलंब एवं मत्स्य सहकारी सब्सिडी शिकायत', departmentEn: 'Lakshadweep Administration — Shipping & Fisheries', departmentHi: 'लक्षद्वीप प्रशासन — नौवहन एवं मत्स्य विभाग', slaDays: 21 },
  { nodeId: 'UT_DD', code: 'ut_dd_industrial_estate', canonicalCode: 'UT_DD_SECRETARIAT', nameEn: 'DNH & DD Industrial Estate Allotment Dispute & Tourist Beach Facility Complaint', nameHi: 'दादरा-नगर हवेली एवं दमन-दीव औद्योगिक संपदा विवाद एवं पर्यटन सुविधा शिकायत', departmentEn: 'DNH & DD Administration Secretariat', departmentHi: 'दादरा-नगर हवेली एवं दमन-दीव प्रशासन सचिवालय', slaDays: 15 },

  // ---- State Department Services: Maharashtra, Karnataka, Tamil Nadu, Gujarat, West Bengal, Rajasthan ----
  { nodeId: 'ST_MH', code: 'mh_land_record_712', canonicalCode: 'MH_REVENUE', nameEn: '7/12 Extract Correction, Land Mutation (Ferfar) & Crop Loss Compensation', nameHi: '7/12 उतारा सुधार, भूमि फेरफार एवं फसल नुकसान मुआवजा', departmentEn: 'Revenue & Forest Dept., Maharashtra', departmentHi: 'महसूल व वन विभाग, महाराष्ट्र', slaDays: 21 },
  { nodeId: 'ST_MH', code: 'mh_pollution_noc', canonicalCode: 'MH_POLLUTION', nameEn: 'Industrial Effluent Discharge Violation & Consent to Operate (CTO) Renewal', nameHi: 'औद्योगिक प्रदूषण उल्लंघन एवं संचालन सहमति नवीनीकरण', departmentEn: 'MPCB', departmentHi: 'महाराष्ट्र प्रदूषण नियंत्रण मंडळ', slaDays: 30 },
  { nodeId: 'ST_MH', code: 'mh_ration_pds', canonicalCode: 'MH_FOOD', nameEn: 'Ration Card Correction & Fair Price Shop (PDS) Supply Grievance', nameHi: 'रेशन कार्ड सुधार एवं सस्ता धान्य दुकान आपूर्ति शिकायत', departmentEn: 'Food, Civil Supplies & Consumer Protection Dept.', departmentHi: 'अन्न, नागरी पुरवठा विभाग', slaDays: 15 },
  { nodeId: 'ST_MH', code: 'mh_rto_license', canonicalCode: 'MH_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (Parivahan Sewa Maharashtra)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब', departmentEn: 'Maharashtra Motor Vehicle Dept. (RTO)', departmentHi: 'महाराष्ट्र परिवहन विभाग', slaDays: 15 },
  { nodeId: 'ST_MH', code: 'mh_midc_plot', canonicalCode: 'MH_MIDC', nameEn: 'MIDC Industrial Plot Allotment Delay & Infrastructure Maintenance Complaint', nameHi: 'MIDC औद्योगिक भूखंड आवंटन विलंब एवं अवसंरचना रखरखाव शिकायत', departmentEn: 'MIDC', departmentHi: 'महाराष्ट्र औद्योगिक विकास महामंडळ', slaDays: 21 },

  { nodeId: 'ST_KA', code: 'ka_bhoomi_land', canonicalCode: 'KA_REVENUE', nameEn: 'Bhoomi RTC Mutation Delay, Pahani Correction & Land Dispute Resolution', nameHi: 'भूमि RTC नामांतरण विलंब, पहाणी सुधार एवं भूमि विवाद समाधान', departmentEn: 'Revenue Department, Karnataka', departmentHi: 'राजस्व विभाग, कर्नाटक', slaDays: 21 },
  { nodeId: 'ST_KA', code: 'ka_pollution_noc', canonicalCode: 'KA_POLLUTION', nameEn: 'Industrial/Construction Pollution Violation & KSPCB Consent Renewal', nameHi: 'औद्योगिक/निर्माण प्रदूषण उल्लंघन एवं KSPCB सहमति नवीनीकरण', departmentEn: 'KSPCB', departmentHi: 'कर्नाटक राज्य प्रदूषण नियंत्रण मंडळ', slaDays: 30 },
  { nodeId: 'ST_KA', code: 'ka_ration_pds', canonicalCode: 'KA_FOOD', nameEn: 'Ration Card (Ahara Grievance) & Anna Bhagya Scheme Supply Shortfall', nameHi: 'रेशन कार्ड (अहार शिकायत) एवं अन्न भाग्य योजना आपूर्ति कमी', departmentEn: 'Food, Civil Supplies & Consumer Affairs Dept.', departmentHi: 'खाद्य, नागरिक आपूर्ति विभाग', slaDays: 15 },
  { nodeId: 'ST_KA', code: 'ka_rto_license', canonicalCode: 'KA_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (Karnataka RTO)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब (कर्नाटक RTO)', departmentEn: 'Karnataka Transport Dept.', departmentHi: 'कर्नाटक परिवहन विभाग', slaDays: 15 },
  { nodeId: 'ST_KA', code: 'ka_kiadb_plot', canonicalCode: 'KA_KIADB', nameEn: 'KIADB Industrial Land Allotment Dispute & Compensation Delay', nameHi: 'KIADB औद्योगिक भूमि आवंटन विवाद एवं मुआवजा विलंब', departmentEn: 'KIADB', departmentHi: 'कर्नाटक औद्योगिक क्षेत्र विकास मंडळ', slaDays: 30 },

  { nodeId: 'ST_TN', code: 'tn_patta_land', canonicalCode: 'TN_REVENUE', nameEn: 'Patta Transfer, Land Record (Adangal) Correction & Disaster Relief Ex-Gratia', nameHi: 'पट्टा हस्तांतरण, भूमि अभिलेख सुधार एवं आपदा राहत मुआवजा', departmentEn: 'Revenue & Disaster Management Dept.', departmentHi: 'राजस्व एवं आपदा प्रबंधन विभाग', slaDays: 21 },
  { nodeId: 'ST_TN', code: 'tn_pollution_noc', canonicalCode: 'TN_POLLUTION', nameEn: 'Industrial Pollution Violation & TNPCB Consent to Establish/Operate', nameHi: 'औद्योगिक प्रदूषण उल्लंघन एवं TNPCB स्थापना/संचालन सहमति', departmentEn: 'TNPCB', departmentHi: 'तमिल नाडु प्रदूषण नियंत्रण बोर्ड', slaDays: 30 },
  { nodeId: 'ST_TN', code: 'tn_ration_pds', canonicalCode: 'TN_FOOD', nameEn: 'Ration Card Smart Card Issue & TNCSC Fair Price Shop Supply Complaint', nameHi: 'रेशन स्मार्ट कार्ड एवं TNCSC उचित मूल्य दुकान आपूर्ति शिकायत', departmentEn: 'Civil Supplies & Consumer Protection Dept.', departmentHi: 'नागरिक आपूर्ति एवं उपभोक्ता संरक्षण विभाग', slaDays: 15 },
  { nodeId: 'ST_TN', code: 'tn_rto_license', canonicalCode: 'TN_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (Tamil Nadu RTO)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब (तमिल नाडु RTO)', departmentEn: 'Tamil Nadu Transport Dept.', departmentHi: 'तमिल नाडु परिवहन विभाग', slaDays: 15 },
  { nodeId: 'ST_TN', code: 'tn_sipcot_plot', canonicalCode: 'TN_SIPCOT', nameEn: 'SIPCOT Industrial Estate Plot Allotment & Infrastructure Grievance', nameHi: 'SIPCOT औद्योगिक एस्टेट भूखंड आवंटन एवं अवसंरचना शिकायत', departmentEn: 'SIPCOT', departmentHi: 'तमिल नाडु राज्य उद्योग संवर्धन निगम', slaDays: 21 },

  { nodeId: 'ST_GJ', code: 'gj_land_record_712', canonicalCode: 'GJ_REVENUE', nameEn: '7/12 Utara Correction, Land Mutation & Revenue Case (Mamlatdar) Delay', nameHi: '7/12 उतारा सुधार, भूमि फेरफार एवं महसूल मामला विलंब', departmentEn: 'Revenue Department, Gujarat', departmentHi: 'महसूल विभाग, गुजरात', slaDays: 21 },
  { nodeId: 'ST_GJ', code: 'gj_pollution_noc', canonicalCode: 'GJ_POLLUTION', nameEn: 'Industrial Effluent Violation & GPCB Consent to Establish/Operate', nameHi: 'औद्योगिक प्रदूषण उल्लंघन एवं GPCB सहमति स्थापना/संचालन', departmentEn: 'GPCB', departmentHi: 'गुजरात प्रदूषण नियंत्रण बोर्ड', slaDays: 30 },
  { nodeId: 'ST_GJ', code: 'gj_ration_pds', canonicalCode: 'GJ_FOOD', nameEn: 'Ration Card Correction & Fair Price Shop Supply Shortfall', nameHi: 'राशन कार्ड सुधार एवं उचित भाव दुकान आपूर्ति कमी', departmentEn: 'Food & Civil Supplies Dept.', departmentHi: 'खाद्य, नागरिक पुरवठा विभाग', slaDays: 15 },
  { nodeId: 'ST_GJ', code: 'gj_rto_license', canonicalCode: 'GJ_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (Gujarat RTO)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब (गुजरात RTO)', departmentEn: 'Gujarat Transport Dept.', departmentHi: 'गुजरात परिवहन विभाग', slaDays: 15 },
  { nodeId: 'ST_GJ', code: 'gj_gidc_plot', canonicalCode: 'GJ_GIDC', nameEn: 'GIDC Industrial Plot Allotment Delay & Estate Infrastructure Complaint', nameHi: 'GIDC औद्योगिक भूखंड आवंटन विलंब एवं संपदा अवसंरचना शिकायत', departmentEn: 'GIDC', departmentHi: 'गुजरात औद्योगिक विकास निगम', slaDays: 21 },

  { nodeId: 'ST_WB', code: 'wb_land_mutation', canonicalCode: 'WB_REVENUE', nameEn: 'Land Mutation (Banglarbhumi), Khatian Correction & Record of Rights Dispute', nameHi: 'भूमि नामांतरण (बांग्लारभूमि), खतियान सुधार एवं भूमि अधिकार विवाद', departmentEn: 'Land & Land Reforms Dept.', departmentHi: 'भूमि एवं भूमि सुधार विभाग', slaDays: 21 },
  { nodeId: 'ST_WB', code: 'wb_pollution_noc', canonicalCode: 'WB_POLLUTION', nameEn: 'Industrial Pollution Violation & WBPCB Consent to Establish/Operate', nameHi: 'औद्योगिक प्रदूषण उल्लंघन एवं WBPCB सहमति स्थापना/संचालन', departmentEn: 'WBPCB', departmentHi: 'पश्चिम बंगाल प्रदूषण नियंत्रण बोर्ड', slaDays: 30 },
  { nodeId: 'ST_WB', code: 'wb_ration_pds', canonicalCode: 'WB_FOOD', nameEn: 'Digital Ration Card Correction & Fair Price Shop Supply Grievance', nameHi: 'डिजिटल राशन कार्ड सुधार एवं उचित मूल्य दुकान आपूर्ति शिकायत', departmentEn: 'Food & Supplies Dept.', departmentHi: 'खाद्य एवं आपूर्ति विभाग', slaDays: 15 },
  { nodeId: 'ST_WB', code: 'wb_rto_license', canonicalCode: 'WB_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (West Bengal RTO)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब (पश्चिम बंगाल RTO)', departmentEn: 'West Bengal Transport Dept.', departmentHi: 'पश्चिम बंगाल परिवहन विभाग', slaDays: 15 },

  { nodeId: 'ST_RJ', code: 'rj_land_record_jamabandi', canonicalCode: 'RJ_REVENUE', nameEn: 'Jamabandi/Khatauni Correction, Land Mutation & Tehsil Revenue Case Delay', nameHi: 'जमाबंदी/खतौनी सुधार, भूमि नामांतरण एवं तहसील राजस्व मामला विलंब', departmentEn: 'Revenue Department, Rajasthan', departmentHi: 'राजस्व विभाग, राजस्थान', slaDays: 21 },
  { nodeId: 'ST_RJ', code: 'rj_pollution_noc', canonicalCode: 'RJ_POLLUTION', nameEn: 'Stone-Crusher/Industrial Pollution Violation & RSPCB Consent Renewal', nameHi: 'पत्थर-क्रशर/औद्योगिक प्रदूषण उल्लंघन एवं RSPCB सहमति नवीनीकरण', departmentEn: 'RSPCB', departmentHi: 'राजस्थान राज्य प्रदूषण नियंत्रण मंडल', slaDays: 30 },
  { nodeId: 'ST_RJ', code: 'rj_ration_pds', canonicalCode: 'RJ_FOOD', nameEn: 'Ration Card Correction & Fair Price Shop (PDS) Supply Shortfall', nameHi: 'राशन कार्ड सुधार एवं उचित मूल्य दुकान आपूर्ति कमी', departmentEn: 'Food & Civil Supplies Dept.', departmentHi: 'खाद्य एवं नागरिक आपूर्ति विभाग', slaDays: 15 },
  { nodeId: 'ST_RJ', code: 'rj_rto_license', canonicalCode: 'RJ_TRANSPORT', nameEn: 'Driving Licence, Vehicle RC & Permit Delay (Rajasthan RTO)', nameHi: 'वाहन चालक लाइसेंस, RC एवं परमिट विलंब (राजस्थान RTO)', departmentEn: 'Rajasthan Transport Dept.', departmentHi: 'राजस्थान परिवहन विभाग', slaDays: 15 },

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
