const skillAliases = {
    reactjs: 'react',
    nodejs: 'node',
    nextjs: 'next',
    vuejs: 'vue',
    postgres: 'postgresql',
    js: 'javascript',
    ts: 'typescript',
    k8s: 'kubernetes',
    golang: 'go',
    tailwind: 'tailwindcss',
    'tailwind css': 'tailwindcss',
};
function normSkill(s) {
    const k = s.trim().toLowerCase().replace(/\.(?=js$)/, '');
    return skillAliases[k] ?? k;
}
function normText(s) {
    return s.toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
}
function levenshtein(a, b) {
    if (a === b)
        return 0;
    if (!a.length)
        return b.length;
    if (!b.length)
        return a.length;
    const dp = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = 0; i <= a.length; i++)
        dp[i][0] = i;
    for (let j = 0; j <= b.length; j++)
        dp[0][j] = j;
    for (let i = 1; i <= a.length; i++) {
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            dp[i][j] = Math.min(dp[i - 1][j] + 1, dp[i][j - 1] + 1, dp[i - 1][j - 1] + cost);
        }
    }
    return dp[a.length][b.length];
}
function fuzzySupported(claim, haystack, candidates = []) {
    const clean = normText(claim);
    if (!clean)
        return true;
    if (haystack.includes(clean))
        return true;
    const claimTokens = clean.split(' ').filter(t => t.length >= 2);
    if (claimTokens.length > 0) {
        const matched = claimTokens.filter(t => haystack.includes(t)).length;
        if (matched / claimTokens.length >= 0.85)
            return true;
    }
    for (const cand of candidates) {
        const normCand = normText(cand);
        if (!normCand)
            continue;
        const dist = levenshtein(clean, normCand);
        const maxLen = Math.max(clean.length, normCand.length);
        if (maxLen > 0 && 1 - dist / maxLen >= 0.85)
            return true;
    }
    return false;
}
function collectCanonicalStrings(profile) {
    const parts = [];
    if (profile.rawResumeText)
        parts.push(profile.rawResumeText);
    const parsed = profile.parsedJson && typeof profile.parsedJson === 'object'
        ? profile.parsedJson
        : null;
    const candidateItems = [];
    if (parsed) {
        const visit = (v) => {
            if (typeof v === 'string' && v.trim()) {
                parts.push(v);
                candidateItems.push(v);
            }
            else if (Array.isArray(v)) {
                for (const item of v)
                    visit(item);
            }
            else if (v && typeof v === 'object') {
                for (const val of Object.values(v))
                    visit(val);
            }
        };
        visit(parsed);
    }
    const lines = (profile.rawResumeText || '').split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    candidateItems.push(...lines);
    return { haystack: normText(parts.join(' ')), items: candidateItems };
}
function dateYearsMatch(dateRange, haystack) {
    const years = dateRange.match(/\b(19|20)\d{2}\b/g) || [];
    if (!years.length) {
        return fuzzySupported(dateRange, haystack);
    }
    return years.every(y => haystack.includes(y));
}
export function verifyTailoredCv(cv, profile) {
    const violations = [];
    const { haystack, items } = collectCanonicalStrings(profile);
    if (haystack.length > 0) {
        for (const sec of cv.sections) {
            const secName = sec.title.toLowerCase();
            const isExperience = /\b(?:experience|employment|work|career|internship)\b/.test(secName);
            const isEducation = /\b(?:education|academic|qualifications)\b/.test(secName);
            for (const item of sec.items) {
                if (isExperience) {
                    if (item.heading && !fuzzySupported(item.heading, haystack, items)) {
                        violations.push({
                            field: `${sec.title}.roleOrCompany`,
                            claimed: item.heading,
                            reason: 'Experience title/company is not backed by your canonical resume profile.',
                            severity: 'ERROR',
                        });
                    }
                    if (item.subheading && !fuzzySupported(item.subheading, haystack, items)) {
                        violations.push({
                            field: `${sec.title}.companyOrRole`,
                            claimed: item.subheading,
                            reason: 'Experience company/subtitle is not backed by your canonical resume profile.',
                            severity: 'ERROR',
                        });
                    }
                    if (item.dateOrMeta && !dateYearsMatch(item.dateOrMeta, haystack)) {
                        violations.push({
                            field: `${sec.title}.dateRange`,
                            claimed: item.dateOrMeta,
                            reason: 'Employment dates do not match your canonical resume timeline.',
                            severity: 'ERROR',
                        });
                    }
                }
                else if (isEducation) {
                    if (item.heading && !fuzzySupported(item.heading, haystack, items)) {
                        violations.push({
                            field: `${sec.title}.institution`,
                            claimed: item.heading,
                            reason: 'Education institution is not backed by your canonical resume profile.',
                            severity: 'ERROR',
                        });
                    }
                    if (item.subheading && !fuzzySupported(item.subheading, haystack, items)) {
                        violations.push({
                            field: `${sec.title}.degree`,
                            claimed: item.subheading,
                            reason: 'Education degree is not backed by your canonical resume profile.',
                            severity: 'ERROR',
                        });
                    }
                }
            }
        }
    }
    if (typeof profile.yearsOfExperience === 'number' && Number.isFinite(profile.yearsOfExperience)) {
        const narrative = [
            cv.headline,
            cv.summary,
            ...cv.sections.flatMap(s => s.items.flatMap(i => i.bullets)),
        ].join(' ');
        for (const m of narrative.matchAll(/\b(\d+(?:\.\d+)?)\+?\s*(?:years?|yrs?)\b(?:\s+of)?(?:\s+\w+){0,3}\s*(?:experience|exp)/gi)) {
            const claimedYears = Number(m[1]);
            if (Number.isFinite(claimedYears) && claimedYears > profile.yearsOfExperience + 0.5) {
                violations.push({
                    field: 'yearsOfExperience',
                    claimed: m[0],
                    reason: `Claimed ${claimedYears} years exceeds canonical profile (${profile.yearsOfExperience} years + 0.5 tolerance).`,
                    severity: 'ERROR',
                });
            }
        }
    }
    const canonicalSkillSet = new Set(profile.skills.map(normSkill));
    const rawLower = (profile.rawResumeText || '').toLowerCase();
    const parsedProjects = profile.parsedJson && typeof profile.parsedJson === 'object'
        ? (profile.parsedJson.projects || []).join(' ').toLowerCase()
        : '';
    const backingText = `${rawLower} ${parsedProjects}`;
    for (const grp of cv.skillGroups) {
        for (const sk of grp.skills) {
            const nk = normSkill(sk);
            const rawSk = sk.trim().toLowerCase();
            if (!nk)
                continue;
            if (canonicalSkillSet.has(nk) || backingText.includes(rawSk) || backingText.includes(nk)) {
                continue;
            }
            violations.push({
                field: 'UNVERIFIED_SKILL',
                claimed: sk,
                reason: `Skill "${sk}" was added for tailoring but does not appear in your canonical resume/projects; verify before submitting.`,
                severity: 'WARN',
            });
        }
    }
    return {
        passed: !violations.some(v => v.severity === 'ERROR'),
        violations,
    };
}
