export enum Role {
	ADMIN = 'admin',
	REGISTRAR = 'registrar',
	STUDENT = 'student',
	TEACHER = 'teacher'
}

export type ManagedStaffRole = Role.ADMIN | Role.REGISTRAR | Role.TEACHER;

export const roleLabels: Record<Role, string> = {
	[Role.ADMIN]: 'Administrator',
	[Role.REGISTRAR]: 'Registrar',
	[Role.STUDENT]: 'Student',
	[Role.TEACHER]: 'Teacher'
};

export function canReadOwnNotifications(role: string | null | undefined): boolean {
	return role === Role.STUDENT || role === Role.TEACHER;
}
