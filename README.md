# plugin-form

Form builder for 0xCMS — a Google-Forms-style plugin Worker on the standard
plugin contract, reusing the events-suite / worker-rsvp blueprint.

This Worker is the **admin** side only (`/__plugin/admin/*`, proxied by the
host to `/admin/plugins/form/*`): form index, the Google-Forms-style page
editor, per-form dashboard (share link, open/close, question summary),
submissions table, CSV export, delete.

Visitors are served by **[worker-form](../worker-form)** — a separate Worker on
its own public domain that renders published forms from the CMS's published D1
and records responses into it. Point `PUBLIC_BASE_URL` at it. The two Workers
never call each other; the published database is the only thing between them.

## How a form is built

A form is a CMS page (`page_type: form`). The manifest declares
`editViews: ["form"]`, so the CMS hands the page editor to this plugin, which
renders a Google-Forms-style editor (`src/edit-view.ts` +
`views/sections/form-edit.liquid`): a title card with an accent strip, one
card per question with a type dropdown (Short answer / Paragraph / Multiple
choice / Checkbox / Dropdown / …), options one per line, a Required toggle,
and Add question / Add to form controls. The editor is purely a view — its
form posts back to the CMS's own save handler using the CMS field grammar
(`@attr`, `.field|lang`, `#i.custom_input[j]@key`, `block-add` /
`block-delete:` / `block-item-*` actions), so saving, versioning and
auto-publish stay host-side, and add/remove/reorder work without any client
JS. The approved `editor-scroll.js` asset (Plugins → form → assets) adds
scroll restoration and drag-reorder on top.

Under the hood the page's blocks are the form definition (declared in
`src/manifest.json`):

| block | purpose |
| --- | --- |
| `paragraph` / `picture` | static content between questions |
| `form-contact` | submitter name + email (email optionally required) |
| `form-inputs` | question list — the `custom_input` item shape ported from the events plugin's `rsvp-custom` block |

### Question types

Every Google Forms type is supported:

| Type | `@type` | Config |
| --- | --- | --- |
| Short answer / Paragraph | `text` / `textarea` | — |
| Multiple choice / Checkboxes / Dropdown | `radio` / `checkboxes` / `select` | options, one per line |
| Linear scale | `scale` | `@min`, `@max`, `min_label`, `max_label` |
| Rating | `rating` | `@max` (stars) |
| Multiple choice grid / Checkbox grid | `grid-radio` / `grid-checkbox` | columns (`default_value`) + `rows` |
| File upload | `file` | `@accept`, `@max_size` (MB) |
| Date / Time / Email / Number / URL / Phone | `date` … | — |
| Single checkbox (consent) | `checkbox` | — |

Options are one per line (`value:label`, or a bare value used as both); the
legacy `a|b|c` encoding still parses. Config values are attributes (`@name`);
everything a respondent reads (`label`, `default_value`, `rows`, scale labels)
is a localized value, so it can be translated per language.

Answer keys: `form-<name-slug>` — so answers survive label edits when an
explicit `name` is set. Multi-select answers are joined with `", "`; grid
questions store **one answer per row** under `form-<slug>__<row-slug>` and
expand to one CSV column per row. `src/fields.ts` derives those keys from the
form definition; worker-form derives the same keys when it renders and stores
a response, so the two must agree.

### File uploads

worker-form stores a validated upload in the shared `UPLOADS` R2 bucket under
`form-<id>/<uuid>-<name>`, and the answer holds that key. Bind the same bucket
here (see `wrangler.toml`) and the submissions table turns those answers into
download links. Files are **never public** — the only path to one is
`/admin/plugins/form/forms/<id>/files/<key>`, which verifies the key belongs to
that form. Without the binding, the admin side still works; file answers just
show as text.

"New form" seeds a starter contact block + one sample question, then opens the
page editor.

### Publishing

worker-form only sees forms that are in `live_pages`, so a new form must be
**published once** before its link works — the editor's green **Publish**
button (`action=publish`, handled by the host's own save handler). After that,
`form` being in `autoPublishTypes` means every ordinary Save republishes it
automatically: the host's auto-republish only fires for a page that is already
live (`cms/src/routes/admin/pages.ts`).

The editor shows **Publish** or **Unpublish** depending on live state: on open
it asks the host `GET /pages/:id?include_live_status=1`, and a live form gets
the yellow **Unpublish** button instead (host `/admin/pages/:id/unpublish`),
which takes the public link offline. If the CMS can't be reached the editor
falls back to Publish — never a wrong Unpublish. Both are the host's own
publish routes; the plugin only decides which button to show.

## Submission flow

1. A visitor POSTs `/f/<slug>` on **worker-form**, which validates and writes
   `INSERT INTO live_pages` (`form_submission`, negative id, `page_id` = form
   id) in the published D1. Nothing reaches this Worker.
2. worker-cms's generic submission ingest (cron, or the admin's
   "Pull new submissions" button → `POST /__cms/ingest/submissions`) mirrors
   live-only rows into draft pages and fires this plugin's `submission` hook.
3. The admin reads the mirrored pages via the Plugin API
   (`page_type=form_submission&page_id=<form id>`) for the dashboard, table,
   and CSV export. Deleting a form trashes its submissions server-side
   (`DELETE /__cms/pages/children`) before the form itself.

## Approve names and contact details

The CMS masks names, emails, phones and answers to email or phone questions as
`***` until an administrator approves **See real names and contact details** for
`form_submission` under **Plugins → Form Builder → Page types**. Until then the
dashboard and submissions table say what to approve, and the CSV export writes
no file.

People also need `pii:reveal`. Without it they see partial details, enough to
tell responses apart (`A*** Lo***e`), and cannot export. Exporting takes both
`form:write` and `pii:reveal`.

CSV files exported while the CMS masked these details hold `***`. Export them
again after approval; the stored responses were never changed.

In the CSV, a value that starts with `=`, `+`, `-` or `@` gets a leading `'`, so
a spreadsheet shows a visitor's answer instead of running it as a formula. That
includes phone numbers written as `+852 …`.

## Setup

```sh
npm install
cp .dev.vars.example .dev.vars   # CMS_URL + PLUGIN_SECRET must match the host's
npm run dev
```

- Register the plugin in the CMS admin under **Plugins** by its HTTPS URL; copy
  Auto tenant enrollment is enabled, so the CMS can connect and store its
  dedicated secret in the bound `TENANTS` KV namespace automatically.
- Deploy [worker-form](../worker-form) and set `PUBLIC_BASE_URL` to its origin,
  so the dashboard's shareable link is right. Bind the same `UPLOADS` bucket it
  writes to if any form uses file questions.
- For local development or an older single-tenant installation, `CMS_URL` and
  `PLUGIN_SECRET` remain supported as a fallback.
- Set `TENANT_ENROLL_ORIGINS` to a comma-separated list of the canonical CMS
  origins that may enroll. From SDK 0.5.0 no new CMS can enroll without it.

## Development

```sh
npm run typecheck
npm test
```

Tests drive the Worker directly with a mocked `fetch` standing in for
`{CMS_URL}/__cms/*`, mirroring the cms-plugin-events test pattern. Public
rendering and submit behaviour is covered in worker-form's own suite.

## Self-host next to the CMS (workerd)

For a self-hosted CMS, running the plugin on the same server removes the
internet round trip on every `/__cms/*` call. [`scripts/build-workerd.mjs`](scripts/build-workerd.mjs)
bundles the worker and writes a standalone `config.capnp` from
[`wrangler.selfhost.toml`](wrangler.selfhost.toml) (Node and Miniflare run only
while building; add `--no-bundle` to reuse the last bundle), and
[`scripts/workerd.sh`](scripts/workerd.sh) keeps plain workerd running.

```bash
npm ci
npm run selfhost:build   # bundle + write config.capnp (private, gitignored)
npm run selfhost         # serve on 127.0.0.1:8804, cron socket on 127.0.0.1:8805
```

`HOST`, `PORT` and `CRON_PORT` go in `.env`; secrets (`PLUGIN_SECRET` (if using single-tenant fallback)) in `.dev.vars`.
Regenerate with `npm run selfhost:build` after any code, config or secret change,
then restart (or `kill -USR2` the script to restart workerd in place). Local
state lives in `.wrangler/state/v3`; back it up.

1. **Reach the plugin from the CMS.** Register it in Admin → Plugins as
   `http://localhost:8804` (and add `localhost:8804=host.docker.internal:8804`
   to the CMS's `LOCAL_PLUGIN_ROUTES`, with `HOST=172.17.0.1` in `.env`), or
   serve it behind HTTPS on a public hostname.
2. **Move the tenant record.** If this plugin was previously enrolled on Cloudflare, copy its record with workerd stopped (or re-enroll from the CMS):

   ```bash
   # where Cloudflare credentials are available, using wrangler.toml:
   npx wrangler kv key get --remote --binding TENANTS "tenant:https://cms.example.com" > tenant.json
   # on the server:
   npx wrangler kv key put --local -c wrangler.selfhost.toml --binding TENANTS \
     "tenant:https://cms.example.com" "$(cat tenant.json)" && rm tenant.json
   ```
3. **Call the CMS directly.** Put the CMS's public origin and its local
   listening address in `.env`, then regenerate:

   ```bash
   CMS_ORIGIN=https://cms.example.com
   CMS_LOCAL_ADDRESS=127.0.0.1:8787
   ```

   Calls to that origin then go straight to the local port with
   `CF-Connecting-IP: 127.0.0.1`.
4. **Keep it running**, for example with systemd:

   ```ini
   [Service]
   WorkingDirectory=/var/www/worker-cms-plugins/form
   EnvironmentFile=/var/www/worker-cms-plugins/form/.env
   Environment=CRON_SECONDS=0
   ExecStart=/var/www/worker-cms-plugins/form/scripts/workerd.sh
   Restart=always
   ```

Differences from Cloudflare:

- **`UPLOADS` R2 bucket** (commented out by default) persists locally in `.wrangler/state/v3` when enabled, rather than sharing a Cloudflare R2 bucket with a remote `worker-form`.
- **Outbound fetches reach public addresses only**, apart from the `CMS_LOCAL_ADDRESS` route.
