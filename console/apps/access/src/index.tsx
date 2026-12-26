import { lazy } from "react";
import { KeyRound } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { accessMessages } from "./messages";

const AccessOverview = lazy(() => import("./OverviewPage").then((m) => ({ default: m.AccessOverview })));
const UsersPage = lazy(() => import("./UsersPages").then((m) => ({ default: m.UsersPage })));
const UserPage = lazy(() => import("./UsersPages").then((m) => ({ default: m.UserPage })));
const TokensPage = lazy(() => import("./TokensPage").then((m) => ({ default: m.TokensPage })));
const BindingsPage = lazy(() => import("./BindingsPage").then((m) => ({ default: m.BindingsPage })));
const PresetsPage = lazy(() => import("./PresetsPage").then((m) => ({ default: m.PresetsPage })));
const CheckPage = lazy(() => import("./CheckPage").then((m) => ({ default: m.CheckPage })));
const AppsAccessPage = lazy(() => import("./AppsAccessPage").then((m) => ({ default: m.AppsAccessPage })));
const AuditLogPage = lazy(() => import("./AuditLogPage").then((m) => ({ default: m.AuditLogPage })));
const RemoteAccessPage = lazy(() => import("./RemotePage").then((m) => ({ default: m.RemoteAccessPage })));
const GroupsPage = lazy(() => import("./GroupsPage").then((m) => ({ default: m.GroupsPage })));
const GroupPage = lazy(() => import("./GroupsPage").then((m) => ({ default: m.GroupPage })));
const ProfilePage = lazy(() => import("./profile/ProfilePage").then((m) => ({ default: m.ProfilePage })));

export const app = defineApp({
  id: "access",
  messages: accessMessages,
  category: "platform",
  layer: "platform",
  version: "2.0.0",
  permissions: [
    "access.certificates.create", "access.grants.list", "access.grants.revoke", "access.targets.list",
    "iam.apps.get", "iam.apps.manage", "iam.audit.read", "iam.bindings.list", "iam.bindings.set", "iam.checks.other", "iam.groups.create",
    "iam.groups.delete", "iam.groups.get", "iam.groups.list", "iam.groups.update", "iam.serviceTokens.create",
    "iam.serviceTokens.list", "iam.serviceTokens.revoke", "iam.sessions.end", "iam.sessions.list", "iam.users.create", "iam.users.list", "iam.users.mfaReset", "iam.users.passwordReset", "iam.users.update",
  ],
  icon: KeyRound,
  keywords: ["iam", "users", "roles", "bindings", "share", "who has access", "check", "permissions", "presets", "tokens", "audit", "peran", "izin", "bagikan", "akses", "pengguna", "ssh", "remote", "jarak jauh", "groups", "grup", "apps", "aplikasi", "expiry", "kedaluwarsa", "intern", "magang"],
  help: {
    topics: [
      { title: "helpGroupsTitle", body: "helpGroupsBody" },
      { title: "helpAppsTitle", body: "helpAppsBody" },
      { title: "helpExpiryTitle", body: "helpExpiryBody" },
      { title: "helpWhoTitle", body: "helpWhoBody" },
      { title: "helpShareTitle", body: "helpShareBody" },
      { title: "helpCheckTitle", body: "helpCheckBody" },
    ],
  },
  routes: [
    { path: "", element: <AccessOverview /> },
    { path: "users", element: <UsersPage /> },
    { path: "users/:id", element: <UserPage /> },
    { path: "groups", element: <GroupsPage /> },
    { path: "groups/:id", element: <GroupPage /> },
    { path: "tokens", element: <TokensPage /> },
    { path: "bindings", element: <BindingsPage /> },
    { path: "presets", element: <PresetsPage /> },
    { path: "check", element: <CheckPage /> },
    { path: "apps", element: <AppsAccessPage /> },
    { path: "audit", element: <AuditLogPage /> },
    { path: "remote", element: <RemoteAccessPage /> },
    { path: "profile", element: <ProfilePage /> },
  ],
  navigation: [
    { text: "navOverview", path: "" },
    { text: "navProfile", path: "profile" },
    { text: "navUsers", path: "users" },
    { text: "navGroups", path: "groups" },
    { text: "navTokens", path: "tokens" },
    { text: "navBindings", path: "bindings" },
    { text: "navPresets", path: "presets" },
    { text: "navCheck", path: "check" },
    { text: "navApps", path: "apps" },
    { text: "navAudit", path: "audit" },
    { text: "navRemote", path: "remote" },
  ],
});
