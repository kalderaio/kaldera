// The console's load budgets are measured from here (first chart draw after the app starts).
performance.mark("console:start");
import "@fontsource-variable/inter";
import "@fontsource-variable/jetbrains-mono";
import "@kalderaio/ui/styles.css";
import { renderConsole } from "@kalderaio/shell";
import { FIRST_PARTY_APPS } from "./apps";
import { PROJECTS, REGION, SHOW_PROJECTS, SUPPORT } from "./config";

// The console host: it only composes the shell with the apps and settings of this deployment.
const root = document.getElementById("root");
if (!root) throw new Error("Missing #root element");

renderConsole(root, { apps: FIRST_PARTY_APPS, region: REGION, projects: PROJECTS, showProjects: SHOW_PROJECTS, support: SUPPORT });
