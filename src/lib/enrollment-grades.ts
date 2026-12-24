import type { enrollment } from '#lib/schema.js';

const subjectResultLabels = { dropped: 'Dropped', withdrawn: 'Withdrawn' } as const;
export type SubjectResult = keyof typeof subjectResultLabels;
type SubjectGrade = { grade: number | null; result?: SubjectResult | null };

export function formatGrade(grade: number | null | undefined, fallback = '—'): string {
	return grade == null ? fallback : grade.toFixed(2);
}

export function formatSubjectGrade(subject: SubjectGrade, fallback: string) {
	return subject.result
		? subjectResultLabels[subject.result]
		: formatGrade(subject.grade, fallback);
}

export function getSemesterGwa(subjects: { grade: number | null; units: number }[]): number | null {
	let weightedGrades = 0;
	let gradedUnits = 0;
	for (const subject of subjects) {
		if (subject.grade === null) continue;
		weightedGrades += subject.grade * subject.units;
		gradedUnits += subject.units;
	}
	return gradedUnits > 0 ? weightedGrades / gradedUnits : null;
}

// Shared by enrollment writes, page loads, and reactive staff views.
export function getEnrollmentLockReason(
	current: Pick<
		typeof enrollment.$inferSelect,
		'finalizedGrades' | 'submittedClearance' | 'status' | 'followUpCompletedAt'
	> | null,
	failedCount: number
) {
	if (current?.status === 'dropped' || current?.status === 'voided') return null;
	if (current && (!current.finalizedGrades || !current.submittedClearance))
		return 'Finalize grades and verify clearance for the current enrollment before enrolling this student again.';
	if (current && failedCount > 0 && !current.followUpCompletedAt)
		return 'Complete the meeting with the Registrar for the current enrollment’s failed grades before enrolling this student again. Send a meeting request, then mark the follow-up as completed after the meeting.';
	return null;
}

export function getGradeStatus(
	grade: number | null,
	finalized: boolean,
	result?: SubjectResult | null
) {
	if (result) return subjectResultLabels[result];
	if (!finalized) return 'Pending';
	if (grade === null) return 'Incomplete';
	return grade > 3 ? 'Failed' : 'Passed';
}

export function getGradeConcerns(subjects: SubjectGrade[], finalized: boolean) {
	return {
		failedCount: subjects.filter(
			(subject) => getGradeStatus(subject.grade, finalized, subject.result) === 'Failed'
		).length,
		incompleteCount: subjects.filter(
			(subject) => getGradeStatus(subject.grade, finalized, subject.result) === 'Incomplete'
		).length
	};
}
export const dropReasonLabels = {
	personal: 'Personal or family reasons',
	financial: 'Financial reasons',
	health: 'Health reasons',
	academic: 'Academic reasons',
	transfer: 'Transfer to another school',
	schedule: 'Work or scheduling conflict',
	other: 'Other',
	undisclosed: 'Not disclosed'
} as const;

export type DropReason = keyof typeof dropReasonLabels;
