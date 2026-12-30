import type { JWTPayload } from "jose";
import { ORG_CLAIM, type Auth } from "./auth.ts";

export type TenantRole = "member" | "admin" | "owner";

export type TenantTier = "shared" | "dedicated";

export type TenantContext = {
	userId: string;
	orgId: string;
	role: TenantRole;
	tier: TenantTier;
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
	readonly status: number = 403;
	constructor(message: string) {
		super(message);
		this.name = "TenantAccessError";
	}
}

export function forbidden(message: string): TenantAccessError {
	return new TenantAccessError(message);
}

export function unauthorized(message: string): TenantAccessError {
	return new TenantAccessError(message);
}

export function getBearerToken(request: Request): string | null {
	const header = request.headers.get("authorization");
	if (!header) return null;
	const match = /^Bearer\s+(.+)$/i.exec(header.trim());
	return match?.[1]?.trim() || null;
}

function normalizeRole(role: string): TenantRole | null {
	if (role === "admin" || role === "owner" || role === "member") return role;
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

	const ctx = await auth.$context;
	// @ts-ignore - typed findOne call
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

	// Tier comes from the tenant record (prompt 4 adds the tenants table).
	// Default to shared until a tenant record says otherwise.
	let tier: TenantTier = "shared";
	try {
		const tenantRow = await (ctx.adapter as any).findOne?.({
			model: "tenants",
			where: [{ field: "org_id", value: orgId }],
		});
		if (tenantRow && (tenantRow as any).tier === "dedicated") {
			tier = "dedicated";
		}
	} catch {
		// tenants table may not exist yet; default to shared.
	}

	return { userId, orgId, role, tier };
}

export function isAdmin(role: TenantRole): boolean {
	return role === "admin" || role === "owner";
}

export function tenantKey(ctx: TenantContext, ...parts: string[]): string {
	return `org:${ctx.orgId}:${parts.join(":")}`;
}

export function tenantObjectName(ctx: TenantContext): string {
	return `org:${ctx.orgId}`;
}

export type TenantEnvelope = {
	orgId: string;
	userId: string;
	requestId: string;
};