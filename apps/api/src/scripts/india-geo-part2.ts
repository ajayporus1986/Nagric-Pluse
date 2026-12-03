/**
 * Complete India administrative geography (Part 2):
 * Remaining States + Union Territories (N–Z), plus major Municipal Corporations,
 * Cities, Towns, Development Authorities, Tehsils/Talukas, Blocks, Gram Panchayats,
 * Wards, and helper to build flat hierarchical ScopeNodeSeed[] records.
 */
import type { ScopeLevel } from '@np/shared';
import { STATES_PART_1, type StateSeed } from './india-geo-part1.js';

export const STATES_PART_2: readonly StateSeed[] = [
  {
    id: 'ST_NL',
    nameEn: 'Nagaland',
    nameHi: 'नागालैंड',
    districts: [
      'Chumoukedima', 'Dimapur', 'Kiphire', 'Kohima', 'Longleng', 'Mokokchung', 'Mon',
      'Niuland', 'Noklak', 'Peren', 'Phek', 'Shamator', 'Tseminyu', 'Tuensang',
      'Wokha', 'Zunheboto', 'Meluri'
    ]
  },
  {
    id: 'ST_OD',
    nameEn: 'Odisha',
    nameHi: 'ओडिशा',
    districts: [
      'Angul', 'Balangir', 'Balasore', 'Bargarh', 'Bhadrak', 'Boudh', 'Cuttack',
      'Deogarh', 'Dhenkanal', 'Gajapati', 'Ganjam', 'Jagatsinghpur', 'Jajpur',
      'Jharsuguda', 'Kalahandi', 'Kandhamal', 'Kendrapara', 'Kendujhar', 'Khordha',
      'Koraput', 'Malkangiri', 'Mayurbhanj', 'Nabarangpur', 'Nayagarh', 'Nuapada',
      'Puri', 'Rayagada', 'Sambalpur', 'Subarnapur', 'Sundargarh'
    ]
  },
  {
    id: 'ST_PB',
    nameEn: 'Punjab',
    nameHi: 'पंजाब',
    districts: [
      'Amritsar', 'Barnala', 'Bathinda', 'Faridkot', 'Fatehgarh Sahib', 'Fazilka',
      'Ferozepur', 'Gurdaspur', 'Hoshiarpur', 'Jalandhar', 'Kapurthala', 'Ludhiana',
      'Malerkotla', 'Mansa', 'Moga', 'Pathankot', 'Patiala', 'Rupnagar',
      'Sahibzada Ajit Singh Nagar', 'Sangrur', 'Shaheed Bhagat Singh Nagar',
      'Sri Muktsar Sahib', 'Tarn Taran'
    ]
  },
  {
    id: 'ST_RJ',
    nameEn: 'Rajasthan',
    nameHi: 'राजस्थान',
    districts: [
      'Ajmer', 'Alwar', 'Balotra', 'Banswara', 'Baran', 'Barmer', 'Beawar', 'Bharatpur',
      'Bhilwara', 'Bikaner', 'Bundi', 'Chittorgarh', 'Churu', 'Dausa', 'Deeg', 'Dholpur',
      'Didwana-Kuchaman', 'Dungarpur', 'Hanumangarh', 'Jaipur', 'Jaisalmer', 'Jalore',
      'Jhalawar', 'Jhunjhunu', 'Jodhpur', 'Karauli', 'Khairthal-Tijara', 'Kota',
      'Kotputli-Behror', 'Nagaur', 'Pali', 'Phalodi', 'Pratapgarh', 'Rajsamand',
      'Salumbar', 'Sawai Madhopur', 'Sikar', 'Sirohi', 'Sri Ganganagar', 'Tonk', 'Udaipur'
    ]
  },
  {
    id: 'ST_SK',
    nameEn: 'Sikkim',
    nameHi: 'सिक्किम',
    districts: ['Gangtok', 'Gyalshing', 'Mangan', 'Namchi', 'Pakyong', 'Soreng']
  },
  {
    id: 'ST_TN',
    nameEn: 'Tamil Nadu',
    nameHi: 'तमिलनाडु',
    districts: [
      'Ariyalur', 'Chengalpattu', 'Chennai', 'Coimbatore', 'Cuddalore', 'Dharmapuri',
      'Dindigul', 'Erode', 'Kallakurichi', 'Kanchipuram', 'Kanyakumari', 'Karur',
      'Krishnagiri', 'Madurai', 'Mayiladuthurai', 'Nagapattinam', 'Namakkal', 'Nilgiris',
      'Perambalur', 'Pudukkottai', 'Ramanathapuram', 'Ranipet', 'Salem', 'Sivaganga',
      'Tenkasi', 'Thanjavur', 'Theni', 'Thoothukudi', 'Tiruchirappalli', 'Tirunelveli',
      'Tirupathur', 'Tiruppur', 'Tiruvallur', 'Tiruvannamalai', 'Tiruvarur', 'Vellore',
      'Viluppuram', 'Virudhunagar'
    ]
  },
  {
    id: 'ST_TS',
    nameEn: 'Telangana',
    nameHi: 'तेलंगाना',
    districts: [
      'Adilabad', 'Bhadradri Kothagudem', 'Hanumakonda', 'Hyderabad', 'Jagtial', 'Jangaon',
      'Jayashankar Bhupalpally', 'Jogulamba Gadwal', 'Kamareddy', 'Karimnagar', 'Khammam',
      'Kumuram Bheem Asifabad', 'Mahabubabad', 'Mahabubnagar', 'Mancherial', 'Medak',
      'Medchal-Malkajgiri', 'Mulugu', 'Nagarkurnool', 'Nalgonda', 'Narayanpet', 'Nirmal',
      'Nizamabad', 'Peddapalli', 'Rajanna Sircilla', 'Rangareddy', 'Sangareddy', 'Siddipet',
      'Suryapet', 'Vikarabad', 'Wanaparthy', 'Warangal', 'Yadadri Bhuvanagiri'
    ]
  },
  {
    id: 'ST_TR',
    nameEn: 'Tripura',
    nameHi: 'त्रिपुरा',
    districts: [
      'Dhalai', 'Gomati', 'Khowai', 'North Tripura', 'Sepahijala',
      'South Tripura', 'Unakoti', 'West Tripura'
    ]
  },
  {
    id: 'UP', // Keep existing ID from district package UP-144
    nameEn: 'Uttar Pradesh',
    nameHi: 'उत्तर प्रदेश',
    districts: [
      'Agra', 'Aligarh', 'Ambedkar Nagar', 'Amethi', 'Amroha', 'Auraiya', 'Ayodhya',
      'Azamgarh', 'Baghpat', 'Bahraich', 'Ballia', 'Balrampur', 'Banda', 'Barabanki',
      'Bareilly', 'Basti', 'Bhadohi', 'Bijnor', 'Budaun', 'Bulandshahr', 'Chandauli',
      'Chitrakoot', 'Deoria', 'Etah', 'Etawah', 'Farrukhabad', 'Fatehpur', 'Firozabad',
      'Gautam Buddha Nagar', 'Ghaziabad', 'Ghazipur', 'Gonda', 'Gorakhpur', 'Hamirpur',
      'Hapur', 'Hardoi', 'Hathras', 'Jalaun', 'Jaunpur', 'Jhansi', 'Kannauj',
      'Kanpur Dehat', 'Kanpur Nagar', 'Kasganj', 'Kaushambi', 'Kushinagar',
      'Lakhimpur Kheri', 'Lalitpur', 'Lucknow', 'Maharajganj', 'Mahoba', 'Mainpuri',
      'Mathura', 'Mau', 'Meerut', 'Mirzapur', 'Moradabad', 'Muzaffarnagar', 'Pilibhit',
      'Pratapgarh', 'Prayagraj', 'Raebareli', 'Rampur', 'Saharanpur', 'Sambhal',
      'Sant Kabir Nagar', 'Shahjahanpur', 'Shamli', 'Shravasti', 'Siddharthnagar',
      'Sitapur', 'Sonbhadra', 'Sultanpur', 'Unnao', 'Varanasi'
    ]
  },
  {
    id: 'ST_UK',
    nameEn: 'Uttarakhand',
    nameHi: 'उत्तराखंड',
    districts: [
      'Almora', 'Bageshwar', 'Chamoli', 'Champawat', 'Dehradun', 'Haridwar', 'Nainital',
      'Pauri Garhwal', 'Pithoragarh', 'Rudraprayag', 'Tehri Garhwal',
      'Udham Singh Nagar', 'Uttarkashi'
    ]
  },
  {
    id: 'ST_WB',
    nameEn: 'West Bengal',
    nameHi: 'पश्चिम बंगाल',
    districts: [
      'Alipurduar', 'Bankura', 'Birbhum', 'Cooch Behar', 'Dakshin Dinajpur', 'Darjeeling',
      'Hooghly', 'Howrah', 'Jalpaiguri', 'Jhargram', 'Kalimpong', 'Kolkata', 'Malda',
      'Murshidabad', 'Nadia', 'North 24 Parganas', 'Paschim Bardhaman', 'Paschim Medinipur',
      'Purba Bardhaman', 'Purba Medinipur', 'Purulia', 'South 24 Parganas', 'Uttar Dinajpur'
    ]
  },
  // 8 Union Territories
  {
    id: 'UT_AN',
    nameEn: 'Andaman and Nicobar Islands',
    nameHi: 'अंडमान और निकोबार द्वीप समूह',
    districts: ['Nicobar', 'North and Middle Andaman', 'South Andaman']
  },
  {
    id: 'UT_CH',
    nameEn: 'Chandigarh',
    nameHi: 'चंडीगढ़',
    districts: ['Chandigarh']
  },
  {
    id: 'UT_DN',
    nameEn: 'Dadra and Nagar Haveli and Daman and Diu',
    nameHi: 'दादरा और नगर हवेली और दमन और दीव',
    districts: ['Dadra and Nagar Haveli', 'Daman', 'Diu']
  },
  {
    id: 'UT_DL',
    nameEn: 'Delhi (NCT)',
    nameHi: 'दिल्ली (राष्ट्रीय राजधानी क्षेत्र)',
    districts: [
      'Central Delhi', 'East Delhi', 'New Delhi', 'North Delhi', 'North East Delhi',
      'North West Delhi', 'Shahdara', 'South Delhi', 'South East Delhi',
      'South West Delhi', 'West Delhi', 'Old Delhi', 'Outer North Delhi'
    ]
  },
  {
    id: 'UT_JK',
    nameEn: 'Jammu and Kashmir',
    nameHi: 'जम्मू और कश्मीर',
    districts: [
      'Anantnag', 'Bandipora', 'Baramulla', 'Budgam', 'Doda', 'Ganderbal', 'Jammu',
      'Kathua', 'Kishtwar', 'Kulgam', 'Kupwara', 'Poonch', 'Pulwama', 'Rajouri',
      'Ramban', 'Reasi', 'Samba', 'Shopian', 'Srinagar', 'Udhampur'
    ]
  },
  {
    id: 'UT_LA',
    nameEn: 'Ladakh',
    nameHi: 'लद्दाख',
    districts: ['Kargil', 'Leh', 'Zanskar', 'Drass', 'Sham', 'Nubra', 'Changthang', 'Sankoo']
  },
  {
    id: 'UT_LD',
    nameEn: 'Lakshadweep',
    nameHi: 'लक्षद्वीप',
    districts: ['Lakshadweep']
  },
  {
    id: 'UT_PY',
    nameEn: 'Puducherry',
    nameHi: 'पुदुच्चेरी',
    districts: ['Karaikal', 'Mahe', 'Puducherry', 'Yanam']
  }
];

export interface LocalBodySeed {
  id: string;
  parentDistrictId: string;
  level: ScopeLevel;
  nameEn: string;
  nameHi: string;
  children?: readonly { id: string; level: ScopeLevel; nameEn: string; nameHi: string }[];
}

export interface ScopeNodeSeed {
  id: string;
  parentId: string;
  level: ScopeLevel;
  nameEn: string;
  nameHi: string;
}

function slugId(prefix: string, raw: string): string {
  const clean = raw.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '');
  return `${prefix}_${clean}`.slice(0, 62);
}

/** Metro municipal corporations, towns, authorities, tehsils, blocks, wards & panchayats. */
const FEATURED_LOCAL_BODIES: readonly LocalBodySeed[] = [
  {
    id: 'ULB_MCD', parentDistrictId: 'D_UT_DL_CENTRAL_DELHI', level: 'URBAN_BODY',
    nameEn: 'Municipal Corporation of Delhi (MCD)', nameHi: 'दिल्ली नगर निगम (MCD)',
    children: [
      { id: 'WRD_DL_CP', level: 'WARD', nameEn: 'Connaught Place / NDMC Civic Zone', nameHi: 'कनॉट प्लेस / NDMC जोन' },
      { id: 'WRD_DL_CC', level: 'WARD', nameEn: 'Chandni Chowk / Civil Lines Ward', nameHi: 'चांदनी चौक / सिविल लाइन्स वार्ड' }
    ]
  },
  { id: 'ULB_NDMC', parentDistrictId: 'D_UT_DL_NEW_DELHI', level: 'URBAN_BODY', nameEn: 'New Delhi Municipal Council (NDMC)', nameHi: 'नई दिल्ली नगरपालिका परिषद (NDMC)' },
  {
    id: 'ULB_BMC', parentDistrictId: 'D_ST_MH_MUMBAI_CITY', level: 'URBAN_BODY',
    nameEn: 'Brihanmumbai Municipal Corporation (BMC)', nameHi: 'बृहन्मुंबई महानगरपालिका (BMC)',
    children: [
      { id: 'WRD_BMC_A', level: 'WARD', nameEn: 'BMC Ward A (Colaba / Fort / Nariman Point)', nameHi: 'BMC वार्ड A (कोलाबा / फोर्ट)' },
      { id: 'WRD_BMC_GS', level: 'WARD', nameEn: 'BMC Ward G-South (Worli / Lower Parel)', nameHi: 'BMC वार्ड G-साउथ (वरली)' }
    ]
  },
  { id: 'ULB_BMC_SUB', parentDistrictId: 'D_ST_MH_MUMBAI_SUBURBAN', level: 'URBAN_BODY', nameEn: 'Mumbai Suburban BMC Zones (Andheri–Borivali–Kurla)', nameHi: 'मुंबई उपनगर BMC क्षेत्र' },
  { id: 'ULB_PMC', parentDistrictId: 'D_ST_MH_PUNE', level: 'URBAN_BODY', nameEn: 'Pune Municipal Corporation (PMC)', nameHi: 'पुणे महानगरपालिका (PMC)' },
  { id: 'ULB_PCMC', parentDistrictId: 'D_ST_MH_PUNE', level: 'URBAN_BODY', nameEn: 'Pimpri-Chinchwad Municipal Corporation (PCMC)', nameHi: 'पिंपरी-चिंचवड महानगरपालिका' },
  { id: 'ULB_NMC', parentDistrictId: 'D_ST_MH_NAGPUR', level: 'URBAN_BODY', nameEn: 'Nagpur Municipal Corporation (NMC)', nameHi: 'नागपुर महानगरपालिका' },
  { id: 'ULB_TMC', parentDistrictId: 'D_ST_MH_THANE', level: 'URBAN_BODY', nameEn: 'Thane Municipal Corporation (TMC)', nameHi: 'ठाणे महानगरपालिका' },
  {
    id: 'ULB_BBMP', parentDistrictId: 'D_ST_KA_BENGALURU_URBAN', level: 'URBAN_BODY',
    nameEn: 'Bruhat Bengaluru Mahanagara Palike (BBMP)', nameHi: 'बृहत् बेंगलुरु महानगर पालिका (BBMP)',
    children: [
      { id: 'WRD_BLR_MAH', level: 'WARD', nameEn: 'Mahadevapura / Whitefield IT Zone', nameHi: 'महादेवपुरा / व्हाइटफील्ड आईटी क्षेत्र' },
      { id: 'WRD_BLR_KOR', level: 'WARD', nameEn: 'Koramangala / Jayanagar Zone', nameHi: 'कोरमंगला / जयनगर क्षेत्र' }
    ]
  },
  { id: 'ULB_GCC', parentDistrictId: 'D_ST_TN_CHENNAI', level: 'URBAN_BODY', nameEn: 'Greater Chennai Corporation (GCC)', nameHi: 'ग्रेटर चेन्नई कॉर्पोरेशन' },
  { id: 'ULB_GHMC', parentDistrictId: 'D_ST_TS_HYDERABAD', level: 'URBAN_BODY', nameEn: 'Greater Hyderabad Municipal Corporation (GHMC)', nameHi: 'ग्रेटर हैदराबाद नगर निगम' },
  { id: 'ULB_KMC', parentDistrictId: 'D_ST_WB_KOLKATA', level: 'URBAN_BODY', nameEn: 'Kolkata Municipal Corporation (KMC)', nameHi: 'कोलकाता नगर निगम' },
  { id: 'ULB_AMC', parentDistrictId: 'D_ST_GJ_AHMEDABAD', level: 'URBAN_BODY', nameEn: 'Ahmedabad Municipal Corporation (AMC)', nameHi: 'अहमदाबाद महानगरपालिका' },
  { id: 'ULB_SMC_GJ', parentDistrictId: 'D_ST_GJ_SURAT', level: 'URBAN_BODY', nameEn: 'Surat Municipal Corporation (SMC)', nameHi: 'सूरत महानगरपालिका' },
  { id: 'ULB_VMC_GJ', parentDistrictId: 'D_ST_GJ_VADODARA', level: 'URBAN_BODY', nameEn: 'Vadodara Municipal Corporation (VMC)', nameHi: 'वडोदरा महानगरपालिका' },
  { id: 'ULB_JMC_RJ', parentDistrictId: 'D_ST_RJ_JAIPUR', level: 'URBAN_BODY', nameEn: 'Jaipur Municipal Corporation (Heritage / Greater)', nameHi: 'जयपुर नगर निगम' },
  { id: 'ULB_LMC_UP', parentDistrictId: 'D_UP_LUCKNOW', level: 'URBAN_BODY', nameEn: 'Lucknow Municipal Corporation (LMC)', nameHi: 'लखनऊ नगर निगम' },
  { id: 'ULB_KNN_UP', parentDistrictId: 'D_UP_KANPUR_NAGAR', level: 'URBAN_BODY', nameEn: 'Kanpur Nagar Nigam (KNN)', nameHi: 'कानपुर नगर निगम' },
  { id: 'ULB_VNN_UP', parentDistrictId: 'D_UP_VARANASI', level: 'URBAN_BODY', nameEn: 'Varanasi Nagar Nigam (VNN)', nameHi: 'वाराणसी नगर निगम' },
  { id: 'ULB_GNN_UP', parentDistrictId: 'D_UP_GHAZIABAD', level: 'URBAN_BODY', nameEn: 'Ghaziabad Nagar Nigam (GNN)', nameHi: 'गाज़ियाबाद नगर निगम' },
  { id: 'ULB_IMC_MP', parentDistrictId: 'D_ST_MP_INDORE', level: 'URBAN_BODY', nameEn: 'Indore Municipal Corporation (IMC)', nameHi: 'इंदौर नगर निगम' },
  { id: 'ULB_BMC_MP', parentDistrictId: 'D_ST_MP_BHOPAL', level: 'URBAN_BODY', nameEn: 'Bhopal Municipal Corporation (BMC)', nameHi: 'भोपाल नगर निगम' },
  { id: 'ULB_PMC_BR', parentDistrictId: 'D_ST_BR_PATNA', level: 'URBAN_BODY', nameEn: 'Patna Municipal Corporation (PMC)', nameHi: 'पटना नगर निगम' },
  { id: 'ULB_GMC_AS', parentDistrictId: 'D_ST_AS_KAMRUP_METROPOLITAN', level: 'URBAN_BODY', nameEn: 'Guwahati Municipal Corporation (GMC)', nameHi: 'गुवाहाटी नगर निगम' },
  { id: 'ULB_BMC_OD', parentDistrictId: 'D_ST_OD_KHORDHA', level: 'URBAN_BODY', nameEn: 'Bhubaneswar Municipal Corporation (BMC)', nameHi: 'भुवनेश्वर नगर निगम' },
  { id: 'ULB_MCG_HR', parentDistrictId: 'D_ST_HR_GURUGRAM', level: 'URBAN_BODY', nameEn: 'Municipal Corporation of Gurugram (MCG)', nameHi: 'गुरुग्राम नगर निगम' },
  { id: 'ULB_LMC_PB', parentDistrictId: 'D_ST_PB_LUDHIANA', level: 'URBAN_BODY', nameEn: 'Ludhiana Municipal Corporation', nameHi: 'लुधियाना नगर निगम' },
  { id: 'ULB_MCC_CH', parentDistrictId: 'D_UT_CH_CHANDIGARH', level: 'URBAN_BODY', nameEn: 'Municipal Corporation Chandigarh', nameHi: 'चंडीगढ़ नगर निगम' },
  { id: 'ULB_SMC_JK', parentDistrictId: 'D_UT_JK_SRINAGAR', level: 'URBAN_BODY', nameEn: 'Srinagar Municipal Corporation (SMC)', nameHi: 'श्रीनगर नगर निगम' },
  { id: 'ULB_TMC_KL', parentDistrictId: 'D_ST_KL_THIRUVANANTHAPURAM', level: 'URBAN_BODY', nameEn: 'Thiruvananthapuram Municipal Corporation', nameHi: 'तिरुवनंतपुरम नगर निगम' },
  { id: 'ULB_KMC_KL', parentDistrictId: 'D_ST_KL_ERNAKULAM', level: 'URBAN_BODY', nameEn: 'Kochi Municipal Corporation', nameHi: 'कोच्चि नगर निगम' },
  { id: 'ULB_GVMC_AP', parentDistrictId: 'D_ST_AP_VISAKHAPATNAM', level: 'URBAN_BODY', nameEn: 'Greater Visakhapatnam Municipal Corporation (GVMC)', nameHi: 'ग्रेटर विशाखापत्तनम नगर निगम' }
];

export function buildAllIndiaScopeNodes(existingNodeIds: ReadonlySet<string>): ScopeNodeSeed[] {
  const out: ScopeNodeSeed[] = [];
  const seenIds = new Set<string>(existingNodeIds);
  const allStates = [...STATES_PART_1, ...STATES_PART_2];

  const pushUnique = (node: ScopeNodeSeed) => {
    if (seenIds.has(node.id)) return;
    seenIds.add(node.id);
    out.push(node);
  };

  for (const st of allStates) {
    pushUnique({ id: st.id, parentId: 'IN', level: 'STATE', nameEn: st.nameEn, nameHi: st.nameHi });
  }

  for (const st of allStates) {
    for (const distName of st.districts) {
      if (st.id === 'UP' && distName === 'Gautam Buddha Nagar' && existingNodeIds.has('D144')) {
        // Gautam Buddha Nagar is already seeded with D144 + full sub-tree in UP-144/district.json
        continue;
      }
      const distId = slugId(`D_${st.id}`, distName);
      pushUnique({ id: distId, parentId: st.id, level: 'DISTRICT', nameEn: `${distName} District`, nameHi: `${distName} ज़िला` });
      // Ensure baseline Tehsil / Municipal Council / Block / Gram Panchayat exist under each district
      const ulbId = slugId('ULB', `${st.id}_${distName}`).slice(0, 58);
      const tehId = slugId('TEH', `${st.id}_${distName}`).slice(0, 58);
      const blkId = slugId('BLK', `${st.id}_${distName}`).slice(0, 58);
      pushUnique({ id: ulbId, parentId: distId, level: 'URBAN_BODY', nameEn: `${distName} Nagar Palika / Municipal Body`, nameHi: `${distName} नगर पालिका / निकाय` });
      pushUnique({ id: tehId, parentId: distId, level: 'SUBDISTRICT', nameEn: `${distName} Sadar Tehsil / Taluka`, nameHi: `${distName} सदर तहसील / तालुका` });
      pushUnique({ id: blkId, parentId: distId, level: 'BLOCK', nameEn: `${distName} Development Block`, nameHi: `${distName} विकास खंड` });
      pushUnique({
        id: slugId('GP', `${st.id}_${distName}`).slice(0, 58),
        parentId: blkId,
        level: 'GRAM_PANCHAYAT',
        nameEn: `${distName} Gram Panchayat HQ`,
        nameHi: `${distName} ग्राम पंचायत मुख्यालय`
      });
    }
  }

  // Metro municipal corporations & Wards
  for (const lb of FEATURED_LOCAL_BODIES) {
    if (!seenIds.has(lb.parentDistrictId)) continue;
    pushUnique({ id: lb.id, parentId: lb.parentDistrictId, level: lb.level, nameEn: lb.nameEn, nameHi: lb.nameHi });
    if (lb.children) {
      for (const ch of lb.children) {
        pushUnique({ id: ch.id, parentId: lb.id, level: ch.level, nameEn: ch.nameEn, nameHi: ch.nameHi });
      }
    }
  }

  return out;
}
