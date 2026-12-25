const words = (value: string) => [...new Set(value.toLowerCase().replace(/\.(?=\s|$)/g, '').match(/[a-z0-9][a-z0-9+#.]{1,}/g) ?? [])]
  .filter(word => !['the', 'and', 'for', 'with', 'job', 'role', 'pdf', 'resume', 'india'].includes(word));

export function resumeFit(job: {role: string; skills: string[]}, text: string) {
  const tokens = new Set(words(text.replace(/[_/-]/g, ' ')));
  const matched = [...new Set([...job.skills.flatMap(words), ...words(job.role)])].filter(word => tokens.has(word));
  return { matched, score: matched.length };
}

export async function resumeText(content: Uint8Array) {
  const { getDocument } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const task = getDocument({ data: Uint8Array.from(content), isEvalSupported: false, useSystemFonts: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const parts: string[] = [];
    for (let page = 1; page <= Math.min(doc.numPages, 6); page++) {
      const data = await (await doc.getPage(page)).getTextContent();
      parts.push(data.items.map(item => 'str' in item ? item.str : '').join(' '));
    }
    return parts.join(' ').trim();
  } finally {
    await task.destroy();
  }
}

export function prepareAnswers(fields: {name:string; label:string; type:string}[], profile: {
  yearsOfExperience: number | null; skills: string[]; githubUrl: string | null;
  linkedinUrl: string | null; portfolioUrl: string | null; location: string;
}, job: {company:string; role:string; skills:string[]}) {
  const answers: Record<string,string> = {};
  const skills = profile.skills.filter(s => job.skills.some(j => j.toLowerCase() === s.toLowerCase())).slice(0,4);
  for (const field of fields) {
    const label = field.label.trim().toLowerCase().replace(/[\s*:?]+$/, '');
    if (!['text','textarea','input_text','input_textarea','url','number','email'].includes(field.type)) continue;
    let value: string | null = null;
    if (/^(total )?years of (professional |work )?experience$/.test(label)) value = profile.yearsOfExperience?.toString() ?? null;
    else if (/^linkedin( profile)?( url| link)?$/.test(label)) value = profile.linkedinUrl;
    else if (/^github( profile)?( url| link)?$/.test(label)) value = profile.githubUrl;
    else if (/^portfolio( url| link)?$/.test(label)) value = profile.portfolioUrl;
    else if (/^(current )?(city|location)$/.test(label)) value = profile.location;
    else if (skills.length && /^(technical |relevant |primary )?skills$/.test(label)) value = skills.join(', ');
    else if (skills.length && /^(why (?:(?:are you interested in|do you want) )?(this role|this position|to join us)|cover letter)$/.test(label))
      value = 'I would like to bring my experience with ' + skills.join(', ') + ' to the ' + job.role + ' role at ' + job.company + '.';
    if (value) answers[field.name] = value;
  }
  return answers;
}
