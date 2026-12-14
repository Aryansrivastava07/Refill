// Classify the work in the title. Employer sector, benefits and customer industry
// are deliberately excluded from this high-confidence first pass.
const excludedOccupations = [
    /\b(?:doctors?|nurses?|cardiologists?|paediatricians?|pediatricians?|dermatologists?|pathologists?|oncologists?|orthodontists?|ophthalmologists?|gynaecologists?|gynecologists?|anesthetists?|medical assistants?|clinical pharmacists?|dental hygienists?|medical laboratory technologists?)\b/i,
    /\b(?:doctors?|nurses?|cardiologists?|paediatricians?|pediatricians?|dermatologists?|pathologists?|oncologists?|orthodontists?|ophthalmologists?|gynaecologists?|gynecologists?|anesthetists?|medical assistants?|clinical pharmacists?|dental hygienists?|medical laboratory technologists?)\b/i,
    /\b(?:hardware|pcb|vlsi|asic|fpga|rtl|physical design|analog layout|electronics repair)\s+(?:(?:design|verification|validation|layout|test|development|service)\s+)*(?:engineers?|technicians?|designers?|interns?|trainees?|architects?)\b/i,
    /\b(?:physicians?|surgeons?|pharmacists?|dentists?|physiotherapists?|radiologists?|anaesthetists?|anesthesiologists?)\b/i,
    /\b(?:staff nurse|registered nurse|nursing officer|medical officer|medical cod(?:er|ing)|medical representative|resident doctor|clinical research associate|clinical laboratory technician|medical lab(?:oratory)? technician)\b/i,
];
export function excludedFromDiscovery(role) {
    const title = role.normalize('NFKC').replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ');
    if (/\b(?:software|frontend|backend|full stack|data|devops)\s+(?:engineer|developer|scientist|analyst)\b/i.test(title))
        return false;
    return excludedOccupations.some(pattern => pattern.test(title));
}
