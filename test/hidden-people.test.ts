// The CMS masks names and contact details unless an administrator approved the
// plugin for the page type and the signed-in user may see personal data. A mask
// must never end up in an exported file.

import { afterEach, expect, it, vi } from 'vitest';
import worker from './signed-worker';
import MANIFEST from '../src/manifest.json';

const env = { CMS_URL: 'https://cms.test', PLUGIN_SECRET: 'secret', VIEWS: { fetch: async () => new Response('not found', { status: 404 }) } as unknown as Fetcher };
const FORM = { id: 301, page_type: 'form', name: 'Survey', slug: 'survey-abc', lect: { _blocks: [{ _type: 'form-inputs', custom_input: [
  { name: 'comments', type: 'text', label: { mis: 'Comments' } }, { name: 'phone', type: 'tel', label: { mis: 'Phone' } }, { name: 'email-proof', type: 'file', label: { mis: 'Proof' } },
] }] } };
const PROOF = 'form-301/123e4567-e89b-12d3-a456-426614174000-proof.pdf';
const response = (id: number, name: string, email: string, answers: Record<string, string>) => ({ id, page_type: 'form_submission', name, slug: `submission-${id}`, page_id: 301, lect: { name, email, submitted_at: '', language: 'en', answers } });

/** The fake host. It shows people only to an approved plugin acting for someone who may see them. */
function maskingCms(approved = true) {
  const calls: Headers[] = [];
  const pages = [
    response(1, 'Ada Lovelace', 'ada@example.com', { 'form-comments': 'Good *** work', 'form-phone': '+85298765432', 'form-email-proof': PROOF }),
    response(2, 'Submission', '', { 'form-comments': 'Anonymous' }),
  ];
  vi.stubGlobal('fetch', async (input: string, init: RequestInit = {}) => {
    const url = new URL(input); const headers = new Headers(init.headers);
    calls.push(headers);
    if (url.pathname.startsWith('/__cms/ingest')) return Response.json({ scanned: 0, created: 0, more: false });
    if (url.pathname === '/__cms/pages/301') return Response.json({ page: FORM });
    const partial = headers.get('x-mask-style') === 'partial';
    const clear = !partial && approved && headers.get('x-acting-user-token') === 'may-see';
    const masked = { ...pages[0], name: partial ? 'A*** Lo***e' : '***', slug: '***', lect: { ...pages[0].lect,
      name: partial ? 'A*** Lo***e' : '***', email: partial ? 'a***@ex***e.com' : '***',
      answers: { 'form-comments': 'Good *** work', 'form-phone': partial ? '+***2' : '***', 'form-email-proof': '***' } } };
    return Response.json({ pages: clear ? pages : [masked, pages[1]], total: 2 });
  });
  return calls;
}

const open = (path: string, reveal: boolean, permissions = ['form:write']) => (worker as { fetch(request: Request, env: unknown): Promise<Response> }).fetch(
  new Request(`https://form.test/__plugin/admin/forms/301${path}`, { headers: { 'x-plugin-secret': 'secret',
    'x-cms-user': JSON.stringify({ id: '7', role: 'staff', permissions, pii_reveal: reveal, acting_token: reveal ? 'may-see' : 'may-not' }) } }), env);
const read = async (path: string, reveal: boolean) => (await (await open(path, reveal)).json() as { data: any }).data;

afterEach(() => vi.unstubAllGlobals());

it('asks to see the people who respond', () => {
  expect(MANIFEST.capabilities).toEqual(['reveal:form_submission']);
});

it('shows and exports real details for someone who may see them', async () => {
  const calls = maskingCms();
  const page = await read('/submissions?json=1', true);
  expect(page).toMatchObject({ hiddenNotice: '', exportHref: '/admin/plugins/form/forms/301/export' });
  expect(page.submissions[0]).toMatchObject({ name: 'Ada Lovelace', email: 'ada@example.com' });
  expect(page.submissions[0].values[2]).toEqual({ text: 'proof.pdf', href: `/admin/plugins/form/forms/301/files/${PROOF}` });
  // Asterisks a visitor typed are their answer, not a mask.
  expect(await (await open('/export', true)).text()).toContain(`Ada Lovelace,ada@example.com,,en,Good *** work,'+85298765432,proof.pdf`);
  // The dashboard also pulls new responses in, outside the shared client.
  await open('', true);
  expect(calls.every((headers) => headers.get('x-acting-user-id') === '7' && headers.get('x-acting-user-token') === 'may-see' && !headers.has('x-mask-style'))).toBe(true);
});

it('exports nothing until the plugin is approved, and says what to approve', async () => {
  maskingCms(false);
  const exported = await open('/export?json=1', true);
  expect(exported.headers.get('content-type')).not.toContain('csv');
  expect(await exported.text()).toContain('Plugins → Form Builder → Page types');
  for (const path of ['?json=1', '/submissions?json=1']) expect((await read(path, true)).hiddenNotice).toContain('Page types');
});

it('tells responses apart for someone who may not see them, without an export', async () => {
  const calls = maskingCms();
  const page = await read('/submissions?json=1', false);
  expect(page).toMatchObject({ exportHref: '', hiddenNotice: expect.stringContaining('permission to reveal personal data') });
  expect(page.submissions).toMatchObject([
    { name: 'A*** Lo***e', email: 'a***@ex***e.com', values: [{ text: 'Good *** work' }, { text: '+***2' }, { text: '***', href: '' }] },
    { name: 'Submission', values: [{ text: 'Anonymous' }, {}, {}] },
  ]);
  expect((await open('/export', false)).status).toBe(403);
  expect(calls.every((headers) => headers.get('x-mask-style') === 'partial')).toBe(true);
});

it('still needs form:write to export', async () => {
  maskingCms();
  expect((await open('/export', true, ['form:view'])).status).toBe(403);
});
