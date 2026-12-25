/** Who the mock acts as: the real service reads the caller from the token, the mock is told by the app. */
let actor = "admin@kaldera.local";

export const setMockActor = (subject: string) => {
  if (subject) actor = subject;
};
export const mockActor = () => actor;
