// Entry point for third-party apps: the bridge client and its types, with no React dependency.
export { connectToShell, type ShellBridge } from "./client";
export { isConsolePath, type BridgeContext, type TokenGrant } from "./protocol";
