/**
 * Who the mock acts as. The real service reads the caller from the token; the mock has no token to read, so the
 * app tells it who is signed in.
 */
let actor = "admin@kaldera.local";

export const setMockActor = (email: string) => {
  if (email) actor = email;
};
export const mockActor = () => actor;
