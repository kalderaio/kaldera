import { lazy, type ReactNode } from "react";
import { Megaphone } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { broadcastMessages } from "./messages";
import { Frame } from "./shared/Frame";
import type { BroadcastPermission } from "./shared/perms";

const named = <K extends string>(load: () => Promise<Record<K, React.ComponentType>>, name: K) => lazy(() => load().then((m) => ({ default: m[name] })));

const HomePage = named(() => import("./home/HomePage"), "HomePage");
const BroadcastsPage = named(() => import("./broadcasts/BroadcastsPage"), "BroadcastsPage");
const BroadcastPage = named(() => import("./broadcasts/BroadcastPage"), "BroadcastPage");
const ComposePage = named(() => import("./compose/ComposePage"), "ComposePage");
const InboxPage = named(() => import("./inbox/InboxPage"), "InboxPage");
const ContactsPage = named(() => import("./contacts/ContactsPage"), "ContactsPage");
const ContactPage = named(() => import("./contacts/ContactPage"), "ContactPage");
const ImportPage = named(() => import("./contacts/ImportPage"), "ImportPage");
const DuplicatesPage = named(() => import("./contacts/DuplicatesPage"), "DuplicatesPage");
const OrganisationsPage = named(() => import("./organisations/OrganisationsPage"), "OrganisationsPage");
const OrganisationPage = named(() => import("./organisations/OrganisationPage"), "OrganisationPage");
const GroupsPage = named(() => import("./groups/GroupsPage"), "GroupsPage");
const GroupPage = named(() => import("./groups/GroupPage"), "GroupPage");
const TemplatesPage = named(() => import("./templates/TemplatesPage"), "TemplatesPage");
const TemplatePage = named(() => import("./templates/TemplatePage"), "TemplatePage");
const ChannelsPage = named(() => import("./channels/ChannelsPage"), "ChannelsPage");
const SettingsPage = named(() => import("./settings/SettingsPage"), "SettingsPage");

const page = (need: BroadcastPermission | BroadcastPermission[], el: ReactNode) => <Frame need={need}>{el}</Frame>;

export const app = defineApp({
  id: "broadcast",
  messages: broadcastMessages,
  category: "applications",
  layer: "applications",
  version: "0.1.0",
  permissions: [
    "broadcast.channels.list", "broadcast.channels.update", "broadcast.contacts.delete", "broadcast.contacts.list", "broadcast.contacts.update",
    "broadcast.messages.approve", "broadcast.messages.create", "broadcast.messages.list", "broadcast.messages.send", "broadcast.templates.approve",
    "broadcast.templates.list", "broadcast.templates.update",
  ],
  icon: Megaphone,
  keywords: ["contacts", "broadcast", "whatsapp", "email", "sms", "telegram", "notification", "announcement", "warning", "cap", "kontak", "siaran", "peringatan", "pesan"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpConsentTitle", body: "helpConsentBody" },
      { title: "helpApprovalTitle", body: "helpApprovalBody" },
      { title: "helpWhatsAppTitle", body: "helpWhatsAppBody" },
      { title: "helpQuietTitle", body: "helpQuietBody" },
    ],
  },
  routes: [
    { path: "", element: page("broadcast.messages.list", <HomePage />) },
    { path: "broadcasts", element: page("broadcast.messages.list", <BroadcastsPage />) },
    { path: "broadcasts/:id", element: page("broadcast.messages.list", <BroadcastPage />) },
    { path: "compose", element: page("broadcast.messages.create", <ComposePage />) },
    { path: "compose/:id", element: page("broadcast.messages.create", <ComposePage />) },
    { path: "replies", element: page("broadcast.messages.list", <InboxPage />) },
    { path: "contacts", element: page("broadcast.contacts.list", <ContactsPage />) },
    { path: "contacts/import", element: page("broadcast.contacts.update", <ImportPage />) },
    { path: "contacts/duplicates", element: page("broadcast.contacts.list", <DuplicatesPage />) },
    { path: "contacts/:id", element: page("broadcast.contacts.list", <ContactPage />) },
    { path: "organisations", element: page("broadcast.contacts.list", <OrganisationsPage />) },
    { path: "organisations/:id", element: page("broadcast.contacts.list", <OrganisationPage />) },
    { path: "groups", element: page("broadcast.contacts.list", <GroupsPage />) },
    { path: "groups/:id", element: page("broadcast.contacts.list", <GroupPage />) },
    { path: "templates", element: page("broadcast.templates.list", <TemplatesPage />) },
    { path: "templates/new", element: page("broadcast.templates.update", <TemplatePage />) },
    { path: "templates/:id", element: page("broadcast.templates.list", <TemplatePage />) },
    { path: "channels", element: page("broadcast.channels.list", <ChannelsPage />) },
    { path: "settings", element: page("broadcast.channels.list", <SettingsPage />) },
  ],
  navigation: [
    { text: "navHome", path: "", end: true },
    {
      type: "section",
      text: "navMessaging",
      items: [
        { text: "navBroadcasts", path: "broadcasts" },
        { text: "navInbox", path: "replies" },
        { text: "navTemplates", path: "templates" },
      ],
    },
    {
      type: "section",
      text: "navAudience",
      items: [
        { text: "navContacts", path: "contacts" },
        { text: "navOrganisations", path: "organisations" },
        { text: "navGroups", path: "groups" },
      ],
    },
    {
      type: "section",
      text: "navSetup",
      items: [
        { text: "navChannels", path: "channels" },
        { text: "navSettings", path: "settings" },
      ],
    },
  ],
});
