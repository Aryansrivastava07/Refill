const emailRe = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i;
const linkOrPhoneRe = /(?:\+?\d[\d\s().-]{7,}\d|linkedin\.com|github\.com|https?:\/\/)/i;
function countUnbalancedBraces(tex) {
    let depth = 0;
    let escaped = false;
    for (let i = 0; i < tex.length; i++) {
        const ch = tex[i];
        if (escaped) {
            escaped = false;
            continue;
        }
        if (ch === '\\') {
            escaped = true;
            continue;
        }
        if (ch === '{')
            depth++;
        else if (ch === '}') {
            depth--;
            if (depth < 0)
                return true;
        }
    }
    return depth !== 0;
}
function findUnescapedLatexSpecials(tex) {
    const issues = [];
    const docStart = tex.indexOf('\\begin{document}');
    const body = docStart >= 0 ? tex.slice(docStart) : tex;
    const lines = body.split(/\r?\n/);
    for (const rawLine of lines) {
        // Strip TeX comments cleanly (% preceded by even number of backslashes)
        let cleanLine = rawLine.replace(/(^|[^\\])%.*$/, '$1');
        // Skip URL/href arguments where %, _, &, # are valid inside \url{...} / \href{...}{...}
        cleanLine = cleanLine.replace(/\\(?:url|href)\{[^}]*\}/g, '');
        // Ignore valid tabular column separators `&` and LaTeX `\\`
        const inTabular = /\\begin\{tabular\}|&/.test(cleanLine) && /\\(?:textbf|hfill|end|hline)/.test(cleanLine) === false;
        const stripped = cleanLine.replace(/\\[a-zA-Z]+\*?/g, '');
        if (/(?<!\\)[$#_]/.test(stripped)) {
            const m = stripped.match(/(?<!\\)[$#_]/);
            if (m)
                issues.push(m[0]);
        }
        if (/(?<!\\)%/.test(stripped))
            issues.push('%');
        if (!inTabular && /(?<!\\)&/.test(stripped) && !/\\begin\{tabular\*?\}/.test(body)) {
            issues.push('&');
        }
    }
    return [...new Set(issues)];
}
export function checkAtsParseability(params) {
    const { structured, plainText, latexSource = '', targetSkills = [] } = params;
    const checks = [];
    let score = 100;
    const contactPool = [structured.contactLine.join(' '), plainText.slice(0, 600)].join(' ');
    const hasEmail = emailRe.test(contactPool);
    const hasLinkOrPhone = linkOrPhoneRe.test(contactPool);
    const trappedHeader = /\\(?:fancyhead|fancyfoot|lhead|rhead|chead)\{[^}]*@\w+/.test(latexSource);
    if (trappedHeader) {
        score -= 18;
        checks.push({
            id: 'contact_header_trap',
            status: 'FAIL',
            message: 'Contact info appears inside a LaTeX header/footer macro (\\fancyhead) which ATS parsers often skip.',
        });
    }
    else if (!hasEmail || !hasLinkOrPhone) {
        score -= 15;
        checks.push({
            id: 'contact_completeness',
            status: !hasEmail ? 'FAIL' : 'WARN',
            message: !hasEmail
                ? 'Missing email address in top contact block.'
                : 'Add a phone number, LinkedIn, or GitHub link in the top contact block.',
        });
    }
    else {
        checks.push({
            id: 'contact_completeness',
            status: 'PASS',
            message: 'Email and contact link are directly parseable in body text.',
        });
    }
    if (latexSource.trim()) {
        const unbalanced = countUnbalancedBraces(latexSource);
        const unescaped = findUnescapedLatexSpecials(latexSource);
        if (unbalanced || unescaped.length > 0) {
            score -= 18;
            checks.push({
                id: 'latex_safety',
                status: 'FAIL',
                message: [
                    unbalanced ? 'Unbalanced curly braces {} detected in LaTeX.' : '',
                    unescaped.length ? `Unescaped LaTeX character(s): ${unescaped.join(' ')}` : '',
                ].filter(Boolean).join(' '),
            });
        }
        else {
            checks.push({
                id: 'latex_safety',
                status: 'PASS',
                message: 'Balanced braces and safely escaped LaTeX special characters.',
            });
        }
        const hasMulticol = /\\begin\{multicols\}/i.test(latexSource) || (latexSource.match(/\\begin\{minipage\}/g) || []).length >= 2;
        const hasTabularBullets = /\\begin\{tabular\*?\}[\s\S]*?(?:\\item|•)/i.test(latexSource);
        if (hasMulticol || hasTabularBullets) {
            score -= 20;
            checks.push({
                id: 'layout_order',
                status: 'FAIL',
                message: 'Multi-column or tabular bullet layout detected; switch to single-column flow for clean ATS reading order.',
            });
        }
        else {
            checks.push({
                id: 'layout_order',
                status: 'PASS',
                message: 'Single-column ATS-safe reading order.',
            });
        }
    }
    const headingsLower = structured.sections.map(s => s.title.toLowerCase());
    const hasCoreSections = headingsLower.some(h => /experience|work|employment|project|internship/.test(h));
    if (!hasCoreSections) {
        score -= 12;
        checks.push({
            id: 'standard_headings',
            status: 'WARN',
            message: 'Include standard ATS headings such as Experience, Projects, Skills, and Education.',
        });
    }
    else {
        checks.push({
            id: 'standard_headings',
            status: 'PASS',
            message: 'Standard ATS section headings detected.',
        });
    }
    const allBullets = structured.sections.flatMap(s => s.items.flatMap(i => i.bullets));
    const longBullets = allBullets.filter(b => b.trim().split(/\s+/).length > 35);
    if (longBullets.length > 0) {
        score -= Math.min(10, longBullets.length * 3);
        checks.push({
            id: 'bullet_length',
            status: 'WARN',
            message: `${longBullets.length} bullet(s) exceed 35 words; tighten for faster recruiter scanning.`,
        });
    }
    else if (allBullets.length > 0) {
        checks.push({
            id: 'bullet_length',
            status: 'PASS',
            message: 'All experience and project bullets are concise (<= 35 words).',
        });
    }
    const cvSearchText = [
        plainText,
        structured.summary,
        ...structured.skillGroups.flatMap(g => g.skills),
        ...allBullets,
    ].join(' ').toLowerCase();
    const uniqueTargets = [...new Set(targetSkills.map(s => s.trim()).filter(Boolean))];
    const matchedKeywords = [];
    const missingKeywords = [];
    for (const kw of uniqueTargets) {
        if (cvSearchText.includes(kw.toLowerCase()))
            matchedKeywords.push(kw);
        else
            missingKeywords.push(kw);
    }
    if (uniqueTargets.length > 0) {
        const pct = Math.round((matchedKeywords.length / uniqueTargets.length) * 100);
        if (pct < 50)
            score -= 10;
        checks.push({
            id: 'jd_keywords',
            status: pct >= 70 ? 'PASS' : 'WARN',
            message: `Matched ${matchedKeywords.length}/${uniqueTargets.length} target JD keywords (${pct}%).`,
        });
    }
    return {
        score: Math.max(0, Math.min(100, score)),
        checks,
        matchedKeywords,
        missingKeywords,
    };
}
function escapeClassicLatex(value) {
    return value
        .replace(/\\/g, '\\textbackslash{}')
        .replace(/([&%$#_{}])/g, '\\$1')
        .replace(/~/g, '\\textasciitilde{}')
        .replace(/\^/g, '\\textasciicircum{}')
        .replace(/[–—]/g, '--');
}
export function buildCanonicalLatexPreview(structured) {
    const lines = [
        '\\documentclass[letterpaper,11pt]{article}',
        '\\begin{document}',
    ];
    if (structured.fullName)
        lines.push(`\\textbf{${escapeClassicLatex(structured.fullName)}}`);
    if (structured.headline)
        lines.push(`\\textit{${escapeClassicLatex(structured.headline)}}`);
    if (structured.contactLine.length) {
        lines.push(structured.contactLine.map(escapeClassicLatex).join(' \\textbar\\ '));
    }
    if (structured.summary) {
        lines.push('\\section{Summary}', escapeClassicLatex(structured.summary));
    }
    if (structured.skillGroups.length) {
        lines.push('\\section{Technical Skills}');
        for (const grp of structured.skillGroups) {
            lines.push(`\\textbf{${escapeClassicLatex(grp.label)}:} ${grp.skills.map(escapeClassicLatex).join(', ')}`);
        }
    }
    for (const sec of structured.sections) {
        if (!sec.items.length)
            continue;
        lines.push(`\\section{${escapeClassicLatex(sec.title)}}`, '\\begin{itemize}');
        for (const item of sec.items) {
            if (item.heading || item.subheading) {
                lines.push(`\\item \\textbf{${escapeClassicLatex(item.heading || item.subheading)}} ${escapeClassicLatex(item.dateOrMeta)} ${escapeClassicLatex(item.location)}`);
            }
            for (const bullet of item.bullets) {
                lines.push(`  \\item ${escapeClassicLatex(bullet)}`);
            }
        }
        lines.push('\\end{itemize}');
    }
    lines.push('\\end{document}');
    return lines.join('\n');
}
