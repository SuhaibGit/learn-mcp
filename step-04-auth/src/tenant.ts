import type { JWTPayload } from "jose";
import type { Auth } from "./auth.ts";
import { ORG_CLAIM } from "./auth.ts";

export type TenantRole = "member" | "admin" | "owner";

export type TenantContext = {
	userId: string;
	orgId: string;
	role: TenantRole;
};

type MemberRow = {
	id: string;
	organizationId: string;
	userId: string;
	role: string;
};

function asNonEmptyString(value: unknown): string | null {
	return typeof value === "string" && value.trim().length > 0 ? value : null;
}

export class TenantAccessError extends Error {
	readonly status: number;
	constructor(status: number, message: string) {
		super(message);
		this.status = status;
		this.name = "TenantAccessError";
	}
}

export function forbidden(message: string): TenantAccessError {
	return new TenantAccessError(403, message);
}

export function unauthorized(message: string): TenantAccessError {
	return new TenantAccessError(401, message);
}

export function getBearerToken(request: Request): string | null {
	const header = request.headers.get("authorization");
	if (!header) return null;
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	return match?.[1]?.trim() || null;
}

function normalizeRole(role: string): TenantRole | null {
	if (role === "admin" || role === "owner" || role === "member") return role;
	// Better Auth organization roles can be comma-separated; treat any admin/owner as admin-capable.
	const parts = role
		.split(",")
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.includes("owner")) return "owner";
	if (parts.includes("admin")) return "admin";
	if (parts.includes("member")) return "member";
	return null;
}

export async function resolveTenant(
	auth: Auth,
	claims: JWTPayload,
): Promise<TenantContext> {
	const userId = asNonEmptyString(claims.sub);
	if (!userId) {
		throw unauthorized("The access token is missing the user identity (sub claim). Sign in again.");
	}

	const orgId = asNonEmptyString(claims[ORG_CLAIM]);
	if (!orgId) {
		throw forbidden(
			"The access token is missing the selected company. Sign in again and choose a company.",
		);
	}

	// Look up membership fresh on every request so removal/demotion takes effect immediately.
	const ctx = await auth.$context;
	const member = await ctx.adapter.findOne<MemberRow>({
		model: "member",
		where: [
			{ field: "organizationId", value: orgId },
			{ field: "userId", value: userId },
		],
	});

	if (!member) {
		throw forbidden("You are not a member of this company, so this action is not allowed.");
	}

	const role = normalizeRole(member.role);
	if (!role) {
		throw forbidden("Your company role could not be verified for this request.");
	}

	return { userId, orgId, role };
}

export function isAdmin(role: TenantRole): boolean {
	return role === "admin" || role === "owner";
}

export function noteKey(orgId: string, userId: string, noteId: string): string {
	return `org:${orgId}:user:${userId}:note:${noteId}`;
}

export function notePrefix(orgId: string, userId: string): string {
	return `org:${orgId}:user:${userId}:note:`;
}
