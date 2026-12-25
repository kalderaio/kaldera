declare module "virtual:developer-content" {
  const content: import("./types").Content;
  export default content;
}

declare module "virtual:developer-nav" {
  const nav: import("./types").NavSection[];
  export default nav;
}
