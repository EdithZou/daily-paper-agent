// Source definitions for the "医学智能" feed: medical imaging AI plus
// AI for healthcare (clinical prediction, EHR, medical LLMs, digital health).
//
// Subscribers opt in by adding these pseudo-categories to their `categories`
// array (no schema change needed):
//   medai:journals — Nature 系列 / NEJM AI / IEEE TMI / MedIA etc. via PubMed
//   medai:conf     — arXiv medical-AI papers, boosted when the arXiv comment
//                    says they were accepted at a top venue (MICCAI, CVPR, …)

export const MEDAI_JOURNALS = 'medai:journals';
export const MEDAI_CONF = 'medai:conf';

// PubMed journal abbreviations ([ta]) → display name + venue score.
// `filter: true` journals are broad, so only AI + medical papers are kept.
export const JOURNALS = [
  { ta: 'Nature', name: 'Nature', score: 7, filter: true },
  { ta: 'Nat Med', name: 'Nature Medicine', score: 7, filter: true },
  { ta: 'Nat Biomed Eng', name: 'Nature Biomedical Engineering', score: 7, filter: true },
  { ta: 'Nat Mach Intell', name: 'Nature Machine Intelligence', score: 7, filter: true },
  { ta: 'Nat Commun', name: 'Nature Communications', score: 5, filter: true },
  { ta: 'Nat Methods', name: 'Nature Methods', score: 5, filter: true },
  { ta: 'NPJ Digit Med', name: 'npj Digital Medicine', score: 5, filter: true },
  { ta: 'Lancet Digit Health', name: 'Lancet Digital Health', score: 5, filter: true },
  // AI for healthcare
  { ta: 'NEJM AI', name: 'NEJM AI', score: 7, filter: false },
  { ta: 'N Engl J Med', name: 'NEJM', score: 7, filter: true },
  { ta: 'Lancet', name: 'The Lancet', score: 7, filter: true },
  { ta: 'JAMA', name: 'JAMA', score: 7, filter: true },
  { ta: 'JAMA Netw Open', name: 'JAMA Network Open', score: 4, filter: true },
  { ta: 'J Am Med Inform Assoc', name: 'JAMIA', score: 4, filter: true },
  { ta: 'Cell Rep Med', name: 'Cell Reports Medicine', score: 4, filter: true },
  { ta: 'Radiol Artif Intell', name: 'Radiology: AI', score: 4, filter: false },
  { ta: 'IEEE Trans Med Imaging', name: 'IEEE TMI', score: 6, filter: false },
  { ta: 'Med Image Anal', name: 'Medical Image Analysis', score: 6, filter: false },
  { ta: 'IEEE J Biomed Health Inform', name: 'IEEE JBHI', score: 3, filter: true },
  { ta: 'Ultrasound Med Biol', name: 'Ultrasound Med Biol', score: 3, filter: true },
];

const AI_TERMS = [
  'deep learning', 'artificial intelligence', 'machine learning', 'neural network',
  'foundation model', 'large language model', 'transformer', 'convolutional',
  'self-supervised', 'generative model', 'diffusion model', 'vision-language',
  'large language models', 'LLM', 'LLMs', 'natural language processing', 'chatbot',
  'reinforcement learning', 'multimodal model',
];

const MED_TERMS = [
  'medical', 'clinical', 'patient', 'patients', 'imaging', 'diagnosis', 'diagnostic',
  'pathology', 'radiology', 'ultrasound', 'MRI', 'computed tomography', 'endoscopy',
  'disease', 'cancer', 'surgery', 'electronic health records', 'electronic health record',
  'health', 'healthcare', 'hospital', 'mortality', 'clinicians', 'electrocardiogram', 'wearable',
];

function orTerms(terms) {
  return terms.map((t) => `"${t}"[tiab]`).join(' OR ');
}

export function buildPubmedQuery() {
  const strict = JOURNALS.filter((j) => !j.filter).map((j) => `"${j.ta}"[ta]`).join(' OR ');
  const broad = JOURNALS.filter((j) => j.filter).map((j) => `"${j.ta}"[ta]`).join(' OR ');
  const excludeTypes = ['editorial', 'comment', 'news', 'published erratum', 'letter', 'retraction of publication']
    .map((t) => `"${t}"[pt]`).join(' OR ');
  return `((${strict}) OR ((${broad}) AND (${orTerms(AI_TERMS)}) AND (${orTerms(MED_TERMS)}))) NOT (${excludeTypes})`;
}

export function journalInfo(isoAbbrev, fullTitle) {
  const norm = (s) => (s || '').toLowerCase().replace(/[.\s]+/g, ' ').trim();
  const a = norm(isoAbbrev);
  const hit = JOURNALS.find((j) => norm(j.ta) === a);
  if (hit) return hit;
  return { name: fullTitle || isoAbbrev || 'Journal', score: 2 };
}

// arXiv query for medical-AI preprints.
const ARXIV_MED_CATS = ['cs.CV', 'eess.IV', 'cs.LG', 'cs.AI', 'cs.CL', 'cs.IR', 'eess.SP', 'physics.med-ph'];
const ARXIV_MED_TERMS = [
  'medical', 'clinical', 'ultrasound', 'echocardiography', 'pathology', 'histopathology',
  'radiology', 'MRI', '"computed tomography"', 'endoscopy', 'fundus', 'mammography',
  '"whole slide"', 'patient', 'lesion', 'tumor', 'surgical', 'X-ray',
  // AI for healthcare
  'healthcare', '"electronic health records"', 'EHR', '"clinical notes"', 'ECG', 'EEG',
  'wearable', '"medical question answering"', '"clinical decision support"',
];

export function buildArxivMedQuery() {
  const cats = ARXIV_MED_CATS.map((c) => `cat:${c}`).join(' OR ');
  const terms = ARXIV_MED_TERMS.map((t) => `abs:${t}`).join(' OR ');
  return `(${cats}) AND (${terms})`;
}

// Venue detection from arXiv comment / journal_ref.
const VENUES = [
  { re: /\bnature\s+(medicine|biomedical engineering|machine intelligence|communications|methods)\b|\bnpj\s+digital medicine\b|\blancet digital health\b/i, name: 'Nature 系列/顶刊', score: 7 },
  { re: /\bNEJM\s*AI\b/i, name: 'NEJM AI', score: 7 },
  { re: /\bJAMIA\b|journal of the american medical informatics/i, name: 'JAMIA', score: 4 },
  { re: /transactions on medical imaging|\bIEEE[\s-]*TMI\b|\bTMI\b/, name: 'IEEE TMI', score: 6 },
  { re: /medical image analysis|\bMedIA\b/i, name: 'Medical Image Analysis', score: 6 },
  { re: /\bMICCAI\b/i, name: 'MICCAI', score: 5 },
  { re: /\b(CVPR|ICCV|ECCV)\b/, name: null, score: 5 },
  { re: /\b(NeurIPS|ICLR|ICML)\b/, name: null, score: 5 },
  { re: /\b(AAAI|IJCAI|KDD)\b/, name: null, score: 5 },
  { re: /\b(ACL|EMNLP|NAACL|WWW|SIGIR)\b/, name: null, score: 5 },
  { re: /\b(CHIL|ML4H)\b|machine learning for health(care)?\b/i, name: null, score: 4 },
  { re: /\bAMIA\b/, name: 'AMIA', score: 3 },
  { re: /\bACM\s*(MM|Multimedia)\b|\bACMMM\b/i, name: 'ACM MM', score: 5 },
  { re: /\b(TPAMI|IEEE Transactions on Pattern Analysis)\b/i, name: 'TPAMI', score: 6 },
  { re: /\b(MIDL|IPMI)\b/, name: null, score: 3 },
  { re: /\bISBI\b/, name: 'ISBI', score: 2 },
  { re: /\bJBHI\b|journal of biomedical and health informatics/i, name: 'IEEE JBHI', score: 3 },
];

// Full venue names (as Semantic Scholar / DBLP / comments spell them) → short names,
// applied before VENUES matching.
const ALIASES = [
  [/medical image computing and computer[- ]assisted intervention/gi, 'MICCAI'],
  [/(IEEE\/CVF )?(conference on )?computer vision and pattern recognition/gi, 'CVPR'],
  [/(IEEE\/CVF )?international conference on computer vision/gi, 'ICCV'],
  [/european conference on computer vision/gi, 'ECCV'],
  [/(conference on )?neural information processing systems/gi, 'NeurIPS'],
  [/international conference on learning representations/gi, 'ICLR'],
  [/international conference on machine learning/gi, 'ICML'],
  [/AAAI conference on artificial intelligence/gi, 'AAAI'],
  [/international joint conference on artificial intelligence/gi, 'IJCAI'],
  [/knowledge discovery and data mining/gi, 'KDD'],
  [/annual meeting of the association for computational linguistics/gi, 'ACL'],
  [/empirical methods in natural language processing/gi, 'EMNLP'],
  [/the web conference/gi, 'WWW'],
  [/conference on health, inference,? and learning/gi, 'CHIL'],
  [/\bmed(ical)? image anal\.?/gi, 'Medical Image Analysis'],
  [/\bIEEE trans(actions)? (on )?med(ical)? imaging\b/gi, 'IEEE TMI'],
];

const NOT_ACCEPTED = /\b(submitted|under review|in submission|preprint submitted)\b/i;

// Returns { name, score } or null.
export function detectVenue(comment, journalRef) {
  let text = `${comment || ''} ${journalRef || ''}`;
  for (const [re, short] of ALIASES) text = text.replace(re, short);
  if (!text.trim()) return null;
  for (const v of VENUES) {
    const m = text.match(v.re);
    if (!m) continue;
    let name = v.name || m[1] || m[0];
    let score = v.score;
    if (NOT_ACCEPTED.test(text) && !journalRef) {
      name = `投稿 ${name}`;
      score = Math.floor(score * 0.3);
    } else if (/\b(workshops?|challenge)\b/i.test(text)) {
      name = `${name} Workshop`;
      score = Math.floor(score * 0.5);
    }
    return { name, score };
  }
  return null;
}

// arXiv's search is stemmed and loose, so re-check locally: keep a paper if it
// mentions an imaging modality / medical-imaging phrase, or >= 2 general terms.
const STRONG_MED = /\b(medical|ultrasound|ultrasonograph\w*|sonograph\w*|echocardiograph\w*|histopatholog\w*|(digital|computational) pathology|pathology (images?|slides?)|radiolog\w*|MRI|fMRI|computed tomography|CT scans?|endoscop\w*|colonoscop\w*|fundus|retinal|OCT|mammograph\w*|whole[- ]slide|WSI|X-ray|chest radiograph\w*|dermoscop\w*|EHRs?|electronic health records?|healthcare|clinical (notes?|decision support|trials?|prediction)|medical (LLMs?|question answering|QA)|ECG|electrocardiogra\w*|EEG|ICU|intensive care)\b/i;
const WEAK_MED = /\b(clinical|clinician\w*|patients?|lesions?|tumou?rs?|surg(ery|ical)|diagnos\w*|disease\w*|cancer\w*|hospital\w*|biomedical|health|pathology|mortality|wearables?|physicians?)\b/gi;

export function isMedical(paper) {
  const text = `${paper.title || ''} ${paper.summary || ''}`;
  if (STRONG_MED.test(text)) return true;
  const hits = new Set((text.match(WEAK_MED) || []).map((s) => s.toLowerCase()));
  return hits.size >= 2;
}
