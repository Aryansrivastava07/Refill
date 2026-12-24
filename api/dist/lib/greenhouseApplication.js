import { z } from 'zod';
import { HttpError } from '../middleware/errorHandler.js';
export function greenhouseBoard(value) {
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return null;
    }
    const path = url.pathname.match(/^\/([\w-]+)\/jobs\/(\d+)\/?$/);
    if (!path ||
        ![
            'https://boards.greenhouse.io',
            'https://job-boards.greenhouse.io',
            'https://boards.eu.greenhouse.io',
            'https://job-boards.eu.greenhouse.io',
        ].includes(url.origin))
        return null;
    const credentials = z.record(z.string()).parse(JSON.parse(process.env.GREENHOUSE_BOARD_KEYS || '{}'));
    const key = Object.hasOwn(credentials, path[1]) ? credentials[path[1]] : null;
    return key
        ? { endpoint: 'https://boards-api.greenhouse.io/v1/boards/' + path[1] + '/jobs/' + path[2], key }
        : null;
}
const boardForm = z.object({
    questions: z.array(z.object({
        label: z.string(),
        required: z.boolean(),
        fields: z.array(z.object({
            name: z.string(),
            type: z.string(),
            values: z
                .array(z.object({ value: z.union([z.number(), z.string()]), label: z.string() }))
                .optional(),
        })),
    })),
    location_questions: z.array(z.unknown()).nullish(),
    compliance: z.array(z.unknown()).nullish(),
    data_compliance: z.array(z.unknown()).nullish(),
    demographic_questions: z.unknown().nullish(),
});
export async function greenhouseFields(endpoint) {
    const response = await fetch(endpoint + '?questions=true', {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
    });
    if (!response.ok)
        throw new HttpError(422, 'The employer form is unavailable. Open the job link.');
    const form = boardForm.parse(await response.json());
    if (form.location_questions?.length ||
        form.compliance?.length ||
        form.data_compliance?.length ||
        form.demographic_questions)
        throw new HttpError(422, 'Complete the employer’s location or compliance questions on its site.');
    return form.questions.flatMap((q) => {
        if (q.fields.some((f) => f.name === 'resume'))
            return [
                {
                    name: 'resume',
                    label: q.label,
                    required: true,
                    type: 'file',
                    options: [],
                },
            ];
        const field = q.fields.find((f) => ['input_text', 'textarea', 'multi_value_single_select'].includes(f.type));
        if (!field) {
            if (q.required)
                throw new HttpError(422, 'The employer requires additional controls. Use the employer link.');
            return [];
        }
        return [
            {
                name: field.name,
                label: q.label,
                required: q.required,
                type: field.type,
                options: (field.values || []).map((v) => ({ label: v.label, value: String(v.value) })),
            },
        ];
    });
}
