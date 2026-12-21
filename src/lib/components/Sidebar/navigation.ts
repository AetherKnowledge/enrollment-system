import { Role } from '#lib/Roles.js';
import { resolve } from '$app/paths';
import type { ResolvedPathname } from '$app/types';
import {
	Bell,
	BookOpen,
	ClipboardCheck,
	ClipboardList,
	Gauge,
	GraduationCap,
	HardDrive,
	Layers,
	Mail,
	Settings,
	ShieldCheck,
	SquareChartGantt,
	UserRound,
	Users,
	UserShield
} from '@lucide/svelte';

type SidebarEntry = {
	label: string;
	icon: typeof Gauge;
	roles?: readonly Role[];
};

export type SidebarLink = SidebarEntry & { href: ResolvedPathname };
export type SidebarGroup = SidebarEntry & { id: string; children: SidebarLink[] };
export type SidebarItem = SidebarLink | SidebarGroup;

const staff = [Role.ADMIN, Role.REGISTRAR];
const items: SidebarItem[] = [
	{ label: 'Dashboard', href: resolve('/user/dashboard'), icon: Gauge },
	{
		label: 'Enrollment Requests',
		href: resolve('/user/enrollment-requests'),
		icon: ClipboardList,
		roles: staff
	},
	{
		label: 'Clearances',
		href: resolve('/user/clearances'),
		icon: ClipboardCheck,
		roles: staff
	},
	{
		id: 'users',
		label: 'User Management',
		icon: Users,
		roles: [Role.ADMIN],
		children: [
			{ label: 'Admins', href: resolve('/user/admins'), icon: UserShield },
			{ label: 'Registrars', href: resolve('/user/registrars'), icon: UserShield },
			{ label: 'Teachers', href: resolve('/user/teachers'), icon: Users },
			{ label: 'Students', href: resolve('/user/students'), icon: Users }
		]
	},
	{ label: 'Students', href: resolve('/user/students'), icon: Users, roles: [Role.REGISTRAR] },
	{
		label: 'Students',
		href: resolve('/user/teacher/students'),
		icon: Users,
		roles: [Role.TEACHER]
	},

	{ label: 'Masterlist', href: resolve('/user/masterlist'), icon: ClipboardList, roles: staff },
	{
		label: 'Enrollment',
		href: resolve('/user/enrollment'),
		icon: ClipboardCheck,
		roles: [Role.STUDENT]
	},
	{
		label: 'Subjects',
		href: resolve('/user/subjects'),
		icon: BookOpen,
		roles: staff
	},
	{
		label: 'Subjects',
		href: resolve('/user/teacher/subjects'),
		icon: BookOpen,
		roles: [Role.TEACHER]
	},
	{ label: 'Programs', href: resolve('/user/programs'), icon: GraduationCap, roles: staff },
	{ label: 'Curriculum', href: resolve('/user/curriculum'), icon: Layers, roles: staff },
	{ label: 'Notifications', href: resolve('/user/notifications'), icon: Bell },
	{ label: 'Reports', href: resolve('/user/reports'), icon: SquareChartGantt, roles: staff },
	{
		id: 'settings',
		label: 'Settings',
		icon: Settings,
		children: [
			{ label: 'Email', href: resolve('/user/settings/email'), icon: Mail, roles: [Role.ADMIN] },
			{
				label: 'Clearance',
				href: resolve('/user/settings/clearance'),
				icon: ClipboardCheck,
				roles: [Role.ADMIN]
			},
			{
				label: 'Storage',
				href: resolve('/user/settings/storage'),
				icon: HardDrive,
				roles: [Role.ADMIN]
			},
			{ label: 'Profile', href: resolve('/user/settings/profile'), icon: UserRound },
			{ label: 'Security', href: resolve('/user/settings/security'), icon: ShieldCheck }
		]
	}
];

export function getSidebarItems(role: string | null | undefined): SidebarItem[] {
	if (!Object.values(Role).some((knownRole) => knownRole === role)) return [];
	const allowed = (item: SidebarEntry) =>
		!item.roles || item.roles.some((allowedRole) => allowedRole === role);
	return items.filter(allowed).flatMap<SidebarItem>((item) => {
		if (!('children' in item)) return [item];
		const children = item.children.filter(allowed);
		return children.length ? [{ ...item, children }] : [];
	});
}

export function isActiveLink(href: string, pathname: string): boolean {
	const current = pathname.replace(/\/+$/, '');
	const target = href.replace(/\/+$/, '');
	return current === target || current.startsWith(target + '/');
}

export function isActiveItem(item: SidebarItem, pathname: string): boolean {
	return 'children' in item
		? item.children.some((child) => isActiveLink(child.href, pathname))
		: isActiveLink(item.href, pathname);
}
