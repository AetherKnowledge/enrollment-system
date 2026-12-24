import { mkdirSync, writeFileSync } from 'node:fs';
import { createCORPdf } from '../src/lib/server/cor-pdf.ts';
import type { CertificateOfRegistration } from '../src/lib/server/cor.ts';

// Fictional data only. Use the same renderer as authenticated COR downloads.
const enrollmentId = '00000000-0000-4000-8000-000000000001';
const example: CertificateOfRegistration = {
	serialNumber: `COR-${enrollmentId}`,
	student: {
		studentId: 'SAMPLE-000001',
		name: 'SAMPLE STUDENT - NOT VALID FOR REGISTRATION',
		birthDate: '2003-02-20',
		sex: 'female',
		address: '123 Example Street, Malolos, Bulacan (fictional address)',
		email: 'student@example.com',
		contactNumber: 'Not provided (example)'
	},
	enrollment: {
		id: enrollmentId,
		programCode: 'BSIS',
		programName: 'Bachelor of Science in Information Systems',
		schoolYearStart: 2026,
		semester: 1,
		yearLevel: 4,
		section: 'A',
		status: 'enrolled'
	},
	subjects: [
		{ code: 'IS-OJT 418', name: 'INTERNSHIP / PRACTICUM (500 HOURS)', units: 9 },
		{ code: 'IS-Cap1 413', name: 'CAPSTONE PROJECT 1', units: 3 }
	]
};

const directory = new URL('../docs/examples/', import.meta.url);
mkdirSync(directory, { recursive: true });
const pdf = await createCORPdf(example, new Date('2026-12-24T00:00:00Z'));
for (const filename of ['certificate-of-registration-compact.pdf', 'certificate-of-registration.pdf']) {
	writeFileSync(new URL(filename, directory), pdf);
	console.log(`Created docs/examples/${filename}`);
}
