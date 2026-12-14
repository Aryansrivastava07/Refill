import { isSharedPostUrl } from './publicPost.js';
const boardSourceTypes = new Set(['GREENHOUSE', 'LEVER', 'ASHBY', 'HIMALAYAS', 'REMOTIVE']);
export function jobDetails({ rawSourceText, ...job }) {
    const text = (rawSourceText || '').replace(/&lt;/gi, '<').replace(/&gt;/gi, '>')
        .replace(/<\/?[a-z][^>]*>/gi, ' ').replace(/&(?:nbsp|#160);/gi, ' ').replace(/&amp;/gi, '&')
        .replace(/&(?:ndash|mdash);/gi, '–')
        .replace(/\s+/g, ' ').trim();
    const years = text.match(/\b\d{1,2}(?:\s*[-–]\s*\d{1,2})?\+?\s*(?:years?|yrs?)\b(?:\s+of)?\s+(?:(?:relevant|professional|industry|work|software|development|engineering)\s+){0,3}experience/i)?.[0];
    const pay = text.match(/\b(?:CTC|base salary|salary|compensation)\s*[:=]\s*[^;.!?]{0,16}\d.{0,180}?(?=[;!?]|\.(?:\s|$)|\s+(?:experience|skills|location|apply|deadline)\s*:|$)/i)?.[0];
    const excerpt = text.length > 420 ? text.slice(0, 420).replace(/\s+\S*$/, '') + '…' : text;
    const skills = job.skills.length ? job.skills : [...new Set(text.match(/\b(?:React(?:\.js)?|TypeScript|JavaScript|Node\.js|Next\.js|Angular|Vue(?:\.js)?|Svelte|Python|Java|Go|Golang|Rust|Ruby|Rails|PHP|Laravel|Swift|Kotlin|Flutter|Django|FastAPI|Flask|Express|GraphQL|SQL|PostgreSQL|MySQL|MongoDB|Redis|Docker|Kubernetes|Terraform|AWS|GCP|Azure|Git|Playwright|Cypress|Jest|PyTorch|TensorFlow|Figma|Excel|Salesforce)\b/gi) || [])];
    const sanitizeApply = typeof job.applyUrl === 'string' &&
        job.applyUrl &&
        isSharedPostUrl(job.applyUrl, boardSourceTypes.has(job.sourceType || '') ? null : job.sourceUrl);
    return {
        ...job,
        ...(sanitizeApply ? { applyUrl: '' } : {}),
        skills,
        summary: job.summary || excerpt,
        sharedContent: text ? text.slice(0, 3000) : null,
        compensation: job.compensation || pay || null,
        experienceText: job.experienceText || years || (job.experienceLevel === 'UNKNOWN' ? null : job.experienceLevel.toLowerCase()),
    };
}
