/** An absolute console path inside the app. */
export const op = (p = "") => `/obslog${p ? `/${p}` : ""}`;
