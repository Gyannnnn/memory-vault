'use client';

import type { AccessInfo } from '@memory-vault/shared';
import { createContext, useContext, type ReactNode } from 'react';

const AccessContext = createContext<AccessInfo>({ kind: 'owner' });

/** Who is signed in: the owner, or someone they trusted with emergency access (view-only). */
export function AccessProvider({ access, children }: { access: AccessInfo; children: ReactNode }) {
  return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
}

export function useAccess() {
  const access = useContext(AccessContext);
  return { access, canEdit: access.kind === 'owner' };
}

/** Shown to the owner only: controls that change something are hidden from emergency access. */
export function OwnerOnly({ children }: { children: ReactNode }) {
  return useAccess().canEdit ? children : null;
}
