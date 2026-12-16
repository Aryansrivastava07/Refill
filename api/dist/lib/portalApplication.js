import { chromium } from 'playwright';
import { HttpError } from '../middleware/errorHandler.js';
export function leverFormUrl(value) {
    try {
        const url = new URL(value);
        if (!['https://jobs.lever.co', 'https://jobs.eu.lever.co'].includes(url.origin))
            return null;
        const path = url.pathname.match(/^\/([\w.-]+)\/([\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})(?:\/apply)?\/?$/i);
        return path ? url.origin + '/' + path[1] + '/' + path[2] + '/apply' : null;
    }
    catch {
        return null;
    }
}
let active = 0;
export async function withForm(url, action) {
    if (active >= 2)
        throw new HttpError(429, 'Application forms are busy. Try again shortly.');
    active++;
    try {
        const browser = await chromium
            .launch({ headless: true, chromiumSandbox: true })
            .catch(() => {
            throw new HttpError(422, 'Inline employer form is unavailable on this server. Open the employer link to apply.');
        });
        try {
            const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false });
            const origin = new URL(url).origin;
            await context.route('**/*', (route) => {
                const dest = new URL(route.request().url());
                return dest.origin === origin ? route.continue() : route.abort();
            });
            const page = await context.newPage();
            page.setDefaultTimeout(10000);
            await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
            if (new URL(page.url()).origin !== origin || new URL(page.url()).pathname !== new URL(url).pathname)
                throw new HttpError(422, 'The posting moved. Open the employer link.');
            return await action(page);
        }
        finally {
            await browser.close();
        }
    }
    finally {
        active--;
    }
}
export async function inspectForm(page) {
    const form = page.locator('form#application-form');
    if ((await form.count()) !== 1)
        throw new HttpError(422, 'Open the employer link to complete this form.');
    if (await form
        .locator('[name="h-captcha-response"], [name="g-recaptcha-response"], iframe[src*="captcha"]')
        .count())
        throw new HttpError(422, 'This employer requires a browser verification. Finish on the employer page.');
    const fields = await form.locator('input, select, textarea').evaluateAll((elements) => elements.flatMap((el) => {
        const field = el;
        if (!field.name || field.disabled || ['hidden', 'submit', 'button'].includes(field.type))
            return [];
        const label = field.labels?.[0]?.textContent?.trim() ||
            field
                .closest('.application-question')
                ?.querySelector('label,.application-label')
                ?.textContent?.trim() ||
            field.name;
        return [
            {
                name: field.name,
                label,
                type: field.type,
                required: field.required || label.includes('*'),
                options: field instanceof HTMLSelectElement
                    ? [...field.options].filter((o) => o.value).map((o) => ({ label: o.text, value: o.value }))
                    : [],
            },
        ];
    }));
    if (fields.some((f) => ['checkbox', 'radio', 'select-multiple'].includes(f.type) ||
        (f.type === 'file' && f.name !== 'resume')) ||
        new Set(fields.map((f) => f.name)).size !== fields.length ||
        !fields.some((f) => f.name === 'resume'))
        throw new HttpError(422, 'This employer uses additional application controls. Apply using the employer link.');
    return fields;
}
