# Examples

## Certificate of Registration

Both sample PDFs use fictional data and carry **NOT VALID FOR REGISTRATION**. Find the unique `COR-` serial near the top. Registrar can mark the printed certificate anywhere.

- [Sample COR PDF](certificate-of-registration.pdf)
- [Compact sample COR PDF](certificate-of-registration-compact.pdf)

Regenerate both with `pnpm exec tsx scripts/generate-cor-example.ts`.

## Student account import

Open **Students**, then **Import students**. Use the [student account sample CSV](../../students-import-sample.csv) to practice an optional original student number and repairing rejected rows. Valid rows move to the bottom and rejected rows stay editable. Students choose a program after completing account setup.

## Historical enrollment import

Use the [historical enrollment sample CSV](historical-enrollment-import-sample.csv) with the demonstration BSIS **2026 Sample Curriculum**. The sample creates a fictional student and records two terms. Use the seeded curriculum from a demo database initialized with a teacher, or replace the curriculum name and subject codes with those in your test database. `GE107` is an extra subject in the first term, `GE105` has a withdrawn result, and `IS102` has an INC.

1. Open **Students**, **Enrollment history**, then **Import CSV**. Upload the sample, paste from a spreadsheet, or type directly in the cells.
2. In **Student entry**, choose **Student number** for a matching account. Choose **New student** to enter first and last names, email, birth date, sex, contact number, and address. Middle name is optional. Enter these personal details once per student and reuse the original number on the other subject rows.
3. Use one row per subject actually taken. Omit subjects never taken, list extras by catalog code, and record actual units. For finalized grades use a number or `INC`. For `dropped` or `withdrawn`, leave grade blank. Enter the assigned teacher’s existing email when known. A blank teacher email saves **Unrecorded**.
4. Select **Preview rows**. Correct highlighted cells and preview again. **Import ready enrollments** saves valid student groups while rejected groups stay editable. Imported rows move to the bottom.
5. Open the student profile to inspect the recorded terms and send an account setup link if the student is new.

In single-record entry, **Add curriculum subjects** loads the selected curriculum term and assigned teachers. **Fill curriculum teachers** fills missing teachers on existing matching rows.

## Clearance template and identity test

1. Registrar or administrator finalizes grades on the current enrollment.
2. Student opens **Enrollment** and selects **Download clearance**. The JPEG fills the student number, semester, and school year from the current enrollment using the saved field locations.
3. Student completes the form and office requirements, uploads it, and confirms the form outline. **Check and save clearance** checks the term, template, and office marks. If enabled, the selected handwriting provider helps compare the name and number with the student record.
4. Student selects **Send for review**. Registrar opens **Clearances**, reviews the original, confirms the identity if required, and verifies it or requests another upload with a reason.
5. After verification, the student chooses a program and selects **Request enrollment**. Staff opens **Enrollment requests**, checks the proposed placement, and confirms. Required follow-up or documents still apply.

Before use, an administrator must save the template's permanent areas, semester/year locations, at least one office row with both its cleared checkbox and signature/stamp box, and student name/number personal-input areas. Required semester and school year come from the enrollment being cleared, read on the server. Save separate semester and school-year positions, even if both values are on one line. The template stores the positions. The student download renders the current term in those areas. Uploads support JPG/PNG/WebP up to 10 MiB and 40 megapixels. Sharp decodes and bounds images; Tesseract uses bundled English data, so server OCR needs no runtime language download. Server checks use bounded concurrency and a three-minute deadline. A busy server returns a retry message. If personal verification is enabled, configure the selected handwriting provider in Clearance settings. Provider failures prevent the upload from being saved. Existing unverified submissions without the writing-presence check must be reuploaded; previously verified staff approvals remain valid.

Migration `0036_clearance_submission` adds the per-enrollment upload, definition/corner snapshot, server findings, request state and reviewer attribution. It leaves existing profiles, grades, enrollments and previously verified clearances intact. Application rollback can leave the added table unused; do not drop it after submissions exist. Clearances are readable only by their owner or registrar/admin, through `/user/clearance-files/[id]`; object keys and storage credentials are not sent to clients. Students explicitly send saved evidence for clearance review before staff can verify it. Client-provided check results cannot satisfy the server gate.

Uploads recheck enrollment/template revisions before committing and preserve existing files on failure. A request racing a replacement upload prevents replacement. Pending or verified requests cannot be overwritten. Reopening grades or dropping enrollment invalidates its submission; stale reviews and request IDs cannot approve a replacement. After requesting, later template changes do not erase the submitted evidence snapshot. Signature/stamp checking establishes mark presence only; staff review still decides clearance approval.

Checkbox checking locates the printed frame near each saved box and inspects its interior, excluding the frame and isolated specks. Missing or uncertain outlines require review. Reports from the earlier whole-box checker cannot support new clearance reviews or staff verification; unreviewed students can replace those uploads and run the current checks, including previously pending requests. Existing staff approvals remain valid. Signature/stamp presence checks are unchanged.

Focused flow checks:

```sh
node --test tests/clearance-flow.test.mjs tests/clearance-settings.test.mjs tests/student-first.test.mjs tests/enrollment-corrections.test.mjs tests/sidebar-navigation.test.mjs
node --import tsx --test tests/clearance-checker.test.ts
node --test tests/clearance-student.browser.mjs
```

The first suite covers state transitions, access control, rejected/uncertain results, stale data, race cleanup and academic enrollment gates. The server checker tests real template OCR and added marks without network downloads. The isolated student browser test checks the upload/request UI and mobile layout without changing live records.

Administrators manage the shared template at **Settings → Clearance** (`/user/settings/clearance`). A multipart remote form in `src/lib/actions/clearance.remote.ts` accepts JPG, PNG or WebP up to 10 MiB. Garage stores the private image; migration `0034_clearance_template` adds its current revision and file metadata to SQLite. Page access, metadata query and upload are admin-only. Signed-in users can read the template image through the application, without receiving Garage credentials or arbitrary object access.

Replacement uploads a new object before updating the current reference. Stale admin forms are rejected, failed saves preserve the previous template, and the old object is removed after a successful replacement. A cleanup failure reports a warning while keeping the new template usable. The migration is additive: rolling back the application can leave the new table unused; existing account and enrollment data stays unchanged.

The settings page keeps a compact current-template summary. **Replace image** opens a separate upload panel; cancelling or a failed upload preserves the current template and draft. **Template setup** and **Test clearance** are separate workspaces. Switching workspaces or setup steps preserves unsaved edits; tests use saved settings.

**Template setup** shows one editor at a time: **Form outline**, **Printed areas**, **Offices & signatures**, and **Personal inputs**. Numeric coordinates, manual-add controls and detailed detection notes are expandable. **Save template areas** saves all steps and retains the selected step. Printed-area suggestions must be applied or discarded before saving.

Set up the reference as follows:

1. Confirm the page or form outline, then choose **Use this outline**.
2. Add at least two text areas for school name and form title, and enter the exact printed wording. Optionally add a logo or permanent structure area for visual comparison. A template can be saved without any logo areas. Add separate semester and academic year areas. Additional department headings or printed labels can also be marked; up to 20 areas are supported.
3. Drag boxes over the aligned reference and resize their corners, or enter percentage coordinates. Mark whole printed lines with a little margin. Exclude student handwriting, signatures and checkbox interiors. Logos and headings can be at the side or elsewhere; their saved positions define the layout.
4. Confirm semester/year positions, then **Save template areas**. Required values are not saved in the template. If a semester line includes the academic year, it may be marked as a whole line for better OCR context, while the year is still checked separately.

Every outline editor includes **Detect borders** to retry after drawing or adjusting a box. For uploads with a saved template, a failed border search automatically tries printed-anchor alignment: browser OCR matches fixed text in the original photo against the reference, checks its spatial arrangement, and estimates perspective corners. This requires at least six unique matching words across four lines spanning the header and lower form, with office-layout agreement when offices are configured. Handwriting and semester/year values are excluded. Confirm the estimated corners before running normal checks. Missing anchors, cropped outlines, cancellation, or OCR failures preserve the current outline; alignment does not approve the clearance. The first reference setup has no saved layout to use as an anchor fallback.

Alignment regression checks: `npx tsx --test tests/clearance-anchors.test.ts` and `node --test tests/clearance-alignment.browser.mjs`. The browser suite uses bundled OCR data, an actual reference with erased borders, and an isolated editor harness; it does not change live records.

The separate **Personal inputs** step maps where students write their name, student number, course, year and section. **Auto-detect personal inputs** reads printed labels and nearby writing rules to estimate the blank input areas. A name caption underneath a signature line produces a box above the caption; inline labels produce boxes to their right. Review the preview, change field assignments or boxes as needed, then **Use personal input suggestions**. Discarding or cancelling preserves the existing personal-area draft.

Use separate course, year and section boxes when the form separates those inputs. The supplied clearance has one shared line, so detection stores a single **Course, year and section (combined)** area instead of inventing boundaries. Missing inputs can be marked manually with the same drag, resize and numeric controls. These estimates need confirmation, especially on unfamiliar layouts.

**Save template areas** saves both the printed setup and personal boxes through the existing admin-only, revision-checked command. Personal boxes live in `definition.personalFields` as field identifiers and normalized coordinates, using the same saved reference outline. No new database migration is needed: the existing JSON definition stores them. Legacy definitions without this property remain valid; older saves that omit it preserve existing boxes, while an explicit empty array clears them. Replacing the reference clears these boxes with the rest of its setup. Actual student values are never stored in this configuration. The student-name and student-number mappings are required for student uploads. Course/year/section mappings remain optional and are not verified. Personal boxes do not participate in permanent-format matching; they are sampled only after template and office evidence passes.

After confirming the outline, **Auto-detect areas** can prepare the draft. Browser OCR finds text lines and their positions anywhere on the form, suggests school/title and separate semester/year areas, and fills readable permanent text and suggests term locations. Image analysis suggests compact graphic areas such as seals or logos. Graphic identity and permanence cannot be established from one blank image, so every candidate needs review; handwriting/variable-field labels, long rules and checkbox choices are filtered where identifiable.

The separate **Offices & signatures** step links each office to its printed name box, **Cleared** checkbox, and signature/stamp space. **Auto-detect office rows** combines printed office labels, square outlines, nearby choice captions or column headings, and signature underlines or table-cell borders. A single checkbox per office is used directly; when both choices exist, only **Cleared** is mapped. Horizontal row alignment allows vertical tolerance; it does not assume every item has exactly the same Y coordinate. All three boxes for the selected office appear together: green for the office name, blue for its checkbox, and purple for its signature/stamp space. Drag any box directly to select and move it; use the legend to select a box for corner resizing or numeric edits. Remove unwanted rows or optional boxes, or select an unmarked legend item and draw its missing box. Missing evidence remains unassigned instead of guessing a checkbox role or signature location.

Detected offices go directly into the visible draft: **Save template areas** includes them immediately, without an extra Apply step. **Discard office suggestions** restores the office rows from before detection. Cancelling or failing detection preserves the current draft. Saving stores these optional mappings in `definition.officeRows`, using normalized coordinates and the same reference outline. Existing definitions remain valid, omitted office rows in older saves preserve the current mappings, and `[]` explicitly clears them. The existing admin-only remote command, revision checks and private Garage reference are reused; no database migration is needed. Replacing the reference resets all mappings. Detection and editing are browser-local until saving. This step maps locations for later inspection; it does not evaluate student marks, authenticate signatures or approve a clearance.

Detection first shows a preview. Select any suggestion to see its box highlighted on the reference beside the list; its trash button removes that suggestion before applying. **Discard suggestions** keeps the current areas. **Use suggestions — replace draft areas** copies only the remaining suggestions into the editable draft; change labels, area types, text and boxes as needed, remove false candidates and add missing details. Semester/year suggestions map locations only; detected values are not saved as requirements. Unreadable or missing details stay flagged for manual setup. Nothing persists until **Save template areas**. Cancellation or failure keeps existing draft areas, and detection never uploads the reference or modifies student records. The OCR engine/language data may download on first use.

The `saveClearanceAreas` remote command is admin-only and checks the template revision. Migration `0035_clearance_areas` adds a nullable JSON definition; existing files and records are preserved. Saving areas changes the revision without reuploading the image. Replacing the reference clears its areas, so a different layout cannot accidentally inherit the old setup. Stale image-revision requests are rejected. Application rollback can leave the nullable column unused without deleting data.

**Test a clearance** accepts a filled JPG, PNG or WebP up to 15 MB. Confirm the detected submission outline and choose a **Test enrollment term** and compare against the saved reference areas. Test term values are local and never saved in the template. Real student uploads always use the database enrollment term, with no student override. Reference semester/year text is not checked against that term; uploaded semester/year text must match it. Existing saved definitions remain readable, and their old fixed term values are discarded on the next save. Text is sampled directly from original pixels. OCR searches for the required wording inside a neighborhood extending 5% of form width and 3.5% of form height around each saved text box; nearby labels and line wrapping do not require an exact full-crop match. Wording outside that neighborhood cannot match. Semester and academic year still must equal the enrollment term; conflicting term values require review. Optional visual patches are converted to black and white before shape comparison, with a 65% similarity pass threshold and small alignment/scale tolerance. Empty or very low-contrast patches cannot match. Results distinguish **Matches saved template**, **Needs review**, and **Does not match saved template**. Uncertain evidence never approves a scan. Format matching does not authenticate the document.

Test scans stay in the browser; no Garage upload, student update, identity check or signature verification occurs. The saved image and area definition persist. Reload discards test scans, and changing the saved reference resets the test. Settings and `/test` share the configured matcher in `src/lib/clearance`.

While signed in, `/test` uses the saved area definition when a shared template exists. A reference without areas requires admin setup first. Custom templates support format checking only: the lab’s handwriting and signature tools still assume the original BPC five-department layout and remain locked for custom references.

Without a saved shared template, `/test` retains its original BPC-only lab with built-in examples and temporary local blank-template overrides. That path uses fixed school/title/department positions and printed-ink layout checks. Only **Template matches** unlocks its identity and full-inspection tools. Changing an image, outline or required term clears the gate and previous evidence. Staff compare against Jonnel Mrei Palileo’s local test record (`MA-23016578`); a student account compares against its own database record.

The app sends only the name and student-number crops to Google Gemini using `gemini-2.5-flash`. Set server-only `GEMINI_API_KEY` in `.env` and restart the app after changing environment values. Expected identity stays outside model prompts. The key is sent only in the server request header. The `/test` page does not save scans or recognition results; production saves matching or reviewable personal-check reports with the clearance submission for staff review.

An exact numeric student-number suffix supports a match unless the name strongly differs. Gemini reads digits only; comparison ignores an optional `MA-` prefix, including a printed prefix repeated by hand. Leading zeros and all digits remain significant; other letter prefixes are not discarded. Without an exact number, one differing digit or a name similarity of at least 80% produces **Needs confirmation**. Name-only matches also require confirmation. Blank or unrelated text cannot produce a match. Percentages measure character similarity, not model confidence or document validity. In production, **Needs review** can enter the staff queue after template/office checks pass, but cannot unlock enrollment until registrar/admin verification. No additional database migration is required.

Course and section do not affect this identity check. The separate full inspection still checks the template, term and department marks. Neither action updates enrollment or verifies clearance.

Run focused checks:

```sh
node --test tests/clearance-settings.test.mjs tests/clearance-definition.test.mjs tests/clearance-personal-fields.test.mjs tests/clearance-offices.test.mjs tests/clearance-suggestions.test.mjs tests/clearance-template.test.mjs tests/clearance-identity.test.mjs tests/clearance-prototype.test.mjs tests/clearance-border.test.mjs tests/sidebar-navigation.test.mjs
```

With the Vite dev server running, Chrome installed and OCR download access, run the real-image regression separately:

```sh
node --test tests/clearance-ocr.browser.mjs tests/clearance-office.browser.mjs
```

This checks automatically detected outlines on both supplied photos, exact school recognition, and rejection of another school, semester or year. It also verifies a different template with branding on the side and rejects changed logos, wording and positions. Automatic area discovery is checked against the real blank reference, a portrait form with side branding, an empty page and cancellation. Personal input discovery is checked on the real combined-line form and a portrait form with separate course/year/section inputs. Office discovery checks all five supplied offices, their cleared checkboxes and signature spaces, plus cancellation. It makes no server uploads or record changes.

With a configured template and a local admin account, `node --test tests/clearance-office-editor.browser.mjs` checks that saving includes the detected offices without another Apply step, all three boxes move independently, corner resizing and Escape work, mobile checkboxes remain draggable, and discarding restores the original office draft. It uses the blank fixture and intercepts every Save before it reaches the server. Set `CLEARANCE_ADMIN_TEST_URL` to use a different local server; login uses `INITIAL_ADMIN_EMAIL` and `INITIAL_ADMIN_PASSWORD` or the seed demo defaults.

`node --test tests/clearance-settings-ui.browser.mjs` exercises the settings UI with isolated remote/OCR stubs: step and workspace switching, draft preservation, saving all mappings, busy guards, safe image replacement, suggestion review and mobile layout. It does not read or write the real database or Garage.
