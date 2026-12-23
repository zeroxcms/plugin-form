export interface FormAdminAccess {
  canView: boolean;
  canEdit: boolean;
  canDelete: boolean;
  canExport: boolean;
  /** May see personal data (`pii:reveal`). */
  canRevealPii: boolean;
}

const FULL_ACCESS: FormAdminAccess = {
  canView: true,
  canEdit: true,
  canDelete: true,
  canExport: true,
  canRevealPii: true,
};

const NO_ACCESS: FormAdminAccess = {
  canView: false,
  canEdit: false,
  canDelete: false,
  canExport: false,
  canRevealPii: false,
};

export function formAdminAccessForRequest(request: Request): FormAdminAccess {
  const roles = cmsUserRoles(request);
  const permissions = cmsUserPermissions(request);
  // An export is a file of names and answers, so it takes both permissions.
  const canRevealPii = viewerForRequest(request)?.piiReveal ?? true;

  // Direct secret-authenticated calls predate x-cms-user forwarding in tests
  // and local tooling. Treat those as trusted full-access calls.
  if (!roles.length) return { ...FULL_ACCESS };
  if (roles.includes('admin') || roles.includes('editor')) return { ...FULL_ACCESS, canExport: canRevealPii, canRevealPii };

  const canWrite = permissions.includes('form:write');
  const canView = canWrite || permissions.includes('form:view') || roles.includes('moderator');
  if (!canView) return { ...NO_ACCESS };

  return {
    canView: true,
    canEdit: canWrite,
    canDelete: canWrite,
    canExport: canWrite && canRevealPii,
    canRevealPii,
  };
}

/** The signed-in user a request acts for, as the CMS signed them. */
export interface Viewer {
  id: string;
  token: string;
  /** May see personal data (`pii:reveal`). */
  piiReveal: boolean;
}

export function viewerForRequest(request: Request): Viewer | undefined {
  try {
    const user = JSON.parse(request.headers.get('x-cms-user') ?? 'null') as { id?: unknown; acting_token?: unknown; pii_reveal?: unknown } | null;
    if (!user) return undefined;
    return {
      id: String(user.id ?? ''),
      token: typeof user.acting_token === 'string' ? user.acting_token : '',
      piiReveal: user.pii_reveal === true,
    };
  } catch {
    return undefined;
  }
}

function cmsUserRoles(request: Request): string[] {
  const raw = request.headers.get('x-cms-user');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { role?: unknown };
    if (typeof parsed.role !== 'string') return [];
    return [...new Set(parsed.role.split(',').map((role) => role.trim().toLowerCase()).filter(Boolean))];
  } catch {
    return [];
  }
}

function cmsUserPermissions(request: Request): string[] {
  const raw = request.headers.get('x-cms-user');
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as { permissions?: unknown };
    if (Array.isArray(parsed.permissions)) {
      return [...new Set(parsed.permissions
        .filter((permission): permission is string => typeof permission === 'string')
        .map((permission) => permission.trim().toLowerCase())
        .filter(Boolean))];
    }
    if (typeof parsed.permissions === 'string') {
      return [...new Set(parsed.permissions.split(',').map((permission) => permission.trim().toLowerCase()).filter(Boolean))];
    }
    return [];
  } catch {
    return [];
  }
}

export function forbidden(): Response {
  return new Response('Forbidden', { status: 403 });
}
