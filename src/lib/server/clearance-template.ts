import { randomUUID } from 'node:crypto';
import { DeleteObjectCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { eq } from 'drizzle-orm';
import { error } from '@sveltejs/kit';
import sharp from 'sharp';
import { db } from './db';
import { clearanceTemplate } from '#lib/schema.js';
import {
	clearanceTermFromEnrollment,
	definitionSchema,
	type Box
} from '#lib/clearance/definition.js';
import { homography, project, UNIT_CORNERS } from '#lib/clearance/clearance.js';
import { GARAGE_BUCKET } from './garage';
import {
	downloadObject,
	fileStorageConfigured,
	getGarageS3Client,
	MAX_FILE_BYTES,
	safeUploadName
} from './garage/files';

export function getClearanceTemplate() {
	return db.select().from(clearanceTemplate).where(eq(clearanceTemplate.id, 1)).get() ?? null;
}

export function getClearanceTemplateInfo() {
	const saved = getClearanceTemplate();
	if (!saved) return null;
	return {
		revision: saved.revision,
		filename: saved.filename,
		contentType: saved.contentType,
		definition: definitionSchema.safeParse(saved.definition).data ?? null,
		size: saved.size,
		uploadedAt: saved.uploadedAt.toISOString()
	};
}

async function imageBytes(file: File) {
	if (!(file instanceof File) || !file.name || !file.size)
		error(400, 'Choose a blank clearance image.');
	if (file.size > MAX_FILE_BYTES) error(413, 'Maximum template size is 10 MiB.');
	if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type))
		error(400, 'Choose a JPG, PNG or WebP image.');
	const bytes = Buffer.from(await file.arrayBuffer());
	const valid =
		file.type === 'image/png'
			? bytes.length >= 33 &&
				bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex')) &&
				bytes.toString('ascii', 12, 16) === 'IHDR'
			: file.type === 'image/jpeg'
				? bytes.length >= 4 && bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255
				: bytes.length >= 20 &&
					bytes.toString('ascii', 0, 4) === 'RIFF' &&
					bytes.toString('ascii', 8, 12) === 'WEBP';
	if (!valid) error(400, 'File contents do not match a supported image. Choose another image.');
	return bytes;
}

async function removeObject(key: string) {
	await getGarageS3Client().send(new DeleteObjectCommand({ Bucket: GARAGE_BUCKET, Key: key }));
}

export async function saveClearanceTemplate(file: File, expectedRevision: string, actorId: string) {
	if (!fileStorageConfigured()) error(503, 'File storage is not configured.');
	const bytes = await imageBytes(file);
	const previous = getClearanceTemplate();
	if ((previous?.revision ?? '') !== expectedRevision)
		error(409, 'Template changed. Refresh the page before replacing it.');
	const revision = randomUUID();
	const filename = safeUploadName(file.name);
	const key = `clearance-templates/${revision}/${filename}`;
	await getGarageS3Client().send(
		new PutObjectCommand({
			Bucket: GARAGE_BUCKET,
			Key: key,
			Body: bytes,
			ContentLength: bytes.length,
			ContentType: file.type
		})
	);
	try {
		db.transaction((tx) => {
			const current = tx.select().from(clearanceTemplate).where(eq(clearanceTemplate.id, 1)).get();
			if ((current?.revision ?? '') !== expectedRevision)
				error(409, 'Template changed. Refresh the page before replacing it.');
			const values = {
				revision,
				definition: null,
				objectKey: key,
				filename,
				contentType: file.type,
				size: bytes.length,
				uploadedBy: actorId,
				uploadedAt: new Date()
			};
			tx.insert(clearanceTemplate)
				.values({ id: 1, ...values })
				.onConflictDoUpdate({ target: clearanceTemplate.id, set: values })
				.run();
		});
	} catch (cause) {
		// Never remove an object if a commit outcome is uncertain.
		try {
			if (getClearanceTemplate()?.objectKey !== key) await removeObject(key);
		} catch {
			console.error('Clearance template upload cleanup failed.');
		}
		throw cause;
	}
	let cleanupWarning = false;
	if (previous) {
		try {
			await removeObject(previous.objectKey);
		} catch {
			cleanupWarning = true;
			console.error('Previous clearance template cleanup failed.');
		}
	}
	return { success: true, cleanupWarning };
}

export function saveClearanceDefinition(expectedRevision: string, input: unknown) {
	const parsed = definitionSchema.safeParse(input);
	if (!parsed.success) error(400, parsed.error.issues[0]?.message ?? 'Invalid template areas.');
	const revision = randomUUID();
	const previous = getClearanceTemplate();
	// Older clients omit optional steps. Only explicit empty arrays clear their saved areas.
	const definition = {
		...parsed.data,
		personalFields: parsed.data.personalFields ?? previous?.definition?.personalFields,
		officeRows: parsed.data.officeRows ?? previous?.definition?.officeRows
	};
	const saved = db
		.update(clearanceTemplate)
		.set({ definition, revision })
		.where(eq(clearanceTemplate.revision, expectedRevision))
		.returning({ id: clearanceTemplate.id })
		.get();
	if (!saved) error(409, 'Template changed. Refresh the page before saving its areas.');
	return { success: true, revision };
}

export async function getClearanceTemplateImage(
	signal?: AbortSignal,
	expectedRevision?: string | null
) {
	const saved = getClearanceTemplate();
	if (!saved) error(404, 'No clearance template has been uploaded.');
	if (expectedRevision && expectedRevision !== saved.revision)
		error(409, 'Template changed. Refresh the page to load its current image and areas.');
	const response = await downloadObject(saved.objectKey, signal);
	response.headers.set('Content-Type', saved.contentType);
	response.headers.set(
		'Content-Disposition',
		response.headers.get('Content-Disposition')!.replace(/^attachment/, 'inline')
	);
	return response;
}

export async function downloadStudentClearanceForm(
	studentNumber: string,
	enrollment: { semester: number; schoolYearStart: number },
	expectedRevision: string | null,
	signal: AbortSignal
) {
	const saved = getClearanceTemplate();
	if (!saved) error(404, 'No clearance template has been uploaded.');
	if (expectedRevision !== saved.revision)
		error(409, 'Template changed. Refresh the page before downloading it.');
	const definition = definitionSchema.safeParse(saved.definition).data;
	const field = definition?.personalFields?.find((area) => area.field === 'studentNumber');
	if (!definition || !field)
		error(409, 'The Registrar must mark the student number field before download.');
	const semester = definition.areas.find((area) => area.kind === 'semester');
	const year = definition.areas.find((area) => area.kind === 'academicYear');
	if (!semester || !year)
		error(409, 'The Registrar must mark the semester and academic year before download.');
	const term = clearanceTermFromEnrollment(enrollment);
	const ordinal = new Intl.PluralRules('en', { type: 'ordinal' }).select(enrollment.semester);
	const suffix =
		ordinal === 'one' ? 'st' : ordinal === 'two' ? 'nd' : ordinal === 'few' ? 'rd' : 'th';
	const semesterLabel = `${term.semester}${suffix} Semester`;
	const yearLabel = term.schoolYear;
	const template = await downloadObject(saved.objectKey, signal);
	const { data, info } = await sharp(Buffer.from(await template.arrayBuffer()), {
		limitInputPixels: 40_000_000
	})
		.autoOrient()
		.resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true })
		.raw()
		.toBuffer({ resolveWithObject: true });
	const { width, height, channels } = info;
	const matrix = homography(UNIT_CORNERS, definition.corners);
	function corners(box: Box) {
		return UNIT_CORNERS.map((corner) => {
			const point = project(matrix, {
				x: box.x + corner.x * box.width,
				y: box.y + corner.y * box.height
			});
			return { x: point.x * width, y: point.y * height };
		});
	}
	function text(box: Box, label: string) {
		const [topLeft, topRight, , bottomLeft] = corners(box);
		const across = { x: topRight.x - topLeft.x, y: topRight.y - topLeft.y };
		const down = { x: bottomLeft.x - topLeft.x, y: bottomLeft.y - topLeft.y };
		const fieldWidth = Math.hypot(across.x, across.y);
		const fieldHeight = Math.hypot(down.x, down.y);
		const fontSize = Math.min(fieldHeight * 0.8, fieldWidth / (label.length * 0.65 + 0.5));
		const transform = [
			across.x / fieldWidth,
			across.y / fieldWidth,
			down.x / fieldHeight,
			down.y / fieldHeight,
			topLeft.x,
			topLeft.y
		].join(' ');
		const escaped = label.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
		return `<text transform="matrix(${transform})" x="${fontSize * 0.2}" y="${fieldHeight * 0.76}"
			font-family="monospace" font-size="${fontSize}" fill="black">${escaped}</text>`;
	}
	const masks = [field.box, semester.box, year.box].map(
		(box) =>
			`<polygon points="${corners(box)
				.map(({ x, y }) => `${x},${y}`)
				.join(' ')}" fill="white"/>`
	);
	// The semester mapping can cover the entire printed line while the year maps to one part of it.
	const overlap = {
		x: Math.max(semester.box.x, year.box.x),
		y: Math.max(semester.box.y, year.box.y),
		width:
			Math.min(semester.box.x + semester.box.width, year.box.x + year.box.width) -
			Math.max(semester.box.x, year.box.x),
		height:
			Math.min(semester.box.y + semester.box.height, year.box.y + year.box.height) -
			Math.max(semester.box.y, year.box.y)
	};
	let termText = text(semester.box, semesterLabel) + text(year.box, yearLabel);
	if (overlap.width > 0 && overlap.height > Math.min(semester.box.height, year.box.height) / 2) {
		const left = overlap.x - semester.box.x;
		const right = semester.box.x + semester.box.width - overlap.x - overlap.width;
		const availableWidth = Math.max(left, right);
		termText =
			availableWidth >= semester.box.width / 4
				? text(
						{
							...semester.box,
							x: left >= right ? semester.box.x : overlap.x + overlap.width,
							width: availableWidth
						},
						semesterLabel
					) + text(year.box, yearLabel)
				: text(overlap, `${semesterLabel}  ${yearLabel}`);
	}
	const overlay = Buffer.from(
		`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
			${masks.join('')}${text(field.box, studentNumber)}${termText}
		</svg>`
	);
	const image = await sharp(data, { raw: { width, height, channels } })
		.composite([{ input: overlay }])
		.jpeg({ quality: 95 })
		.toBuffer();
	return new Response(new Uint8Array(image), {
		headers: {
			'Content-Type': 'image/jpeg',
			'Content-Disposition': 'attachment; filename="student-clearance.jpg"',
			'Cache-Control': 'private, no-store',
			'X-Content-Type-Options': 'nosniff'
		}
	});
}
