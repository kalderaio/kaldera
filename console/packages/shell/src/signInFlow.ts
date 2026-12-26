import { ApiError, type AuthGrant, type EnrolResult, type LoginResponse } from "@openkaldera/sdk";

export type EnrolMethod = "webauthn" | "totp";

/** Where sign-in is: the password, a new one in place of a temporary password, a second factor, a first enrolment, the recovery codes once, or done. */
export type SignInState =
  | { step: "password"; expired?: boolean }
  | { step: "newPassword"; ticket: string }
  | { step: "verify"; ticket: string; methods: string[] }
  | { step: "enrol"; ticket: string; methods: string[]; method: EnrolMethod | null }
  | { step: "codes"; codes: string[]; token: string }
  | { step: "done"; token: string };

export type SignInEvent =
  | { type: "login"; result: LoginResponse }
  | { type: "verified"; grant: AuthGrant }
  | { type: "choose"; method: EnrolMethod | null }
  | { type: "enrolled"; result: EnrolResult }
  | { type: "codesSaved" }
  | { type: "restart"; expired?: boolean };

export const initialSignIn: SignInState = { step: "password" };

export function signInReducer(state: SignInState, e: SignInEvent): SignInState {
  switch (e.type) {
    case "login":
      if (state.step !== "password" && state.step !== "newPassword") return state;
      if ("mfa" in e.result) {
        if (e.result.mfa === "password") return { step: "newPassword", ticket: e.result.ticket };
        return e.result.mfa === "verify"
          ? { step: "verify", ticket: e.result.ticket, methods: e.result.methods }
          : { step: "enrol", ticket: e.result.ticket, methods: e.result.methods, method: null };
      }
      return { step: "done", token: e.result.token };
    case "verified":
      return state.step === "verify" ? { step: "done", token: e.grant.token } : state;
    case "choose":
      return state.step === "enrol" ? { ...state, method: e.method } : state;
    case "enrolled":
      if (state.step !== "enrol") return state;
      if (!e.result.grant) return { step: "password", expired: true };
      return e.result.recovery_codes.length > 0 ? { step: "codes", codes: e.result.recovery_codes, token: e.result.grant.token } : { step: "done", token: e.result.grant.token };
    case "codesSaved":
      return state.step === "codes" ? { step: "done", token: state.token } : state;
    case "restart":
      return { step: "password", expired: e.expired };
  }
}

/** The ticket is gone (expired, or too many wrong codes): the person starts again with the password. */
export function ticketGone(e: unknown): boolean {
  return e instanceof ApiError && e.status === 401 && e.code !== "mfa_invalid";
}
