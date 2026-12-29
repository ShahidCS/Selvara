import { createElement, useCallback } from "react";
import { useLayer } from "@/hooks/useLayer";
import { MemberRecoveryForm, MemberResetForm } from "@/features/mfa";

/** Reset MFA for a member: opens the request form (3 identity checks, ticket, reason, named approver). The reset is applied only after approval (services/people.ts). */
export function useResetMfa() {
  const L = useLayer();
  return useCallback((id: string) => {
    L.openModal("Request MFA reset", (close) => createElement(MemberResetForm, { personId: id, close }));
  }, [L]);
}
/** Password recovery for a member who forgot their password before adding an authenticator: the same request form, and a link to the person on approval. */
export function useRecoverPassword() {
  const L = useLayer();
  return useCallback((id: string) => { L.openModal("Request a password recovery", (close) => createElement(MemberRecoveryForm, { personId: id, close })); }, [L]);
}
