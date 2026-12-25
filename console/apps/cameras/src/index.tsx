import { lazy } from "react";
import { Camera } from "lucide-react";
import { defineApp } from "@openkaldera/app-sdk";
import { camerasMessages } from "./messages";

const Wall = lazy(() => import("./wall/Wall").then((m) => ({ default: m.Wall })));
const CameraPage = lazy(() => import("./camera/CameraPage").then((m) => ({ default: m.CameraPage })));
const StoragePage = lazy(() => import("./storage/StoragePage").then((m) => ({ default: m.StoragePage })));
const LivePage = lazy(() => import("./live/LivePage").then((m) => ({ default: m.LivePage })));
const GalleryPage = lazy(() => import("./gallery/GalleryPage").then((m) => ({ default: m.GalleryPage })));
const DomePage = lazy(() => import("./dome/DomePage").then((m) => ({ default: m.DomePage })));
const RecordingsPage = lazy(() => import("./recordings/RecordingsPage").then((m) => ({ default: m.RecordingsPage })));
const RetentionPage = lazy(() => import("./recordings/RetentionPage").then((m) => ({ default: m.RetentionPage })));
const HealthPage = lazy(() => import("./live/HealthPage").then((m) => ({ default: m.HealthPage })));

export const app = defineApp({
  id: "cameras",
  messages: camerasMessages,
  category: "streams",
  layer: "streams",
  version: "1.0.0",
  permissions: [
    "dataapi.segments.read", "infrasound.cameras.update", "infrasound.dome.read", "live.feeds.create", "live.feeds.manage", "live.feeds.watch", "live.feeds.watchRestricted", "live.recordings.manage", "live.recordings.read", "live.recordings.request", "live.settings.read", "live.settings.update", "registry.acquisitions.get",
    "registry.assets.get", "registry.datasets.get", "registry.instruments.get", "registry.links.get",
    "registry.network.read", "registry.network.readPreciseLocation", "registry.sites.get",
    "registry.sites.readPreciseLocation", "registry.stations.get", "registry.stations.readPreciseLocation",
    "registry.volcanoes.get", "registry.volcanoes.readPreciseLocation",
  ],
  icon: Camera,
  keywords: ["cctv", "camera", "live", "rtsp", "webrtc", "stream", "webcam", "image", "photo", "video", "clip", "thermal", "gallery", "time-lapse", "storage", "dome", "rockfall", "kamera", "foto", "galeri", "kubah", "guguran"],
  help: {
    summary: "helpSummary",
    topics: [
      { title: "helpLateTitle", body: "helpLateBody" },
      { title: "helpStorageTitle", body: "helpStorageBody" },
      { title: "helpAddTitle", body: "helpAddBody" },
      { title: "helpLiveTitle", body: "helpLiveBody" },
      { title: "helpWallTitle", body: "helpWallBody" },
      { title: "helpGalleryTitle", body: "helpGalleryBody" },
      { title: "helpDomeTitle", body: "helpDomeBody" },
      { title: "helpRecordingTitle", body: "helpRecordingBody" },
      { title: "helpRetentionTitle", body: "helpRetentionBody" },
      { title: "helpStreamingTitle", body: "helpStreamingBody" },
    ],
    shortcuts: [
      { keys: ["F"], action: "keyFullscreen", group: "keyGroupLive" },
      { keys: ["←"], action: "keyCameraPrev", group: "keyGroupLive" },
      { keys: ["→"], action: "keyCameraNext", group: "keyGroupLive" },
      { keys: ["Space"], action: "keyPlay", group: "keyGroupLive" },
      { keys: ["L"], action: "keyBackLive", group: "keyGroupLive" },
      { keys: ["S"], action: "keySnapshot", group: "keyGroupLive" },
      { keys: ["P"], action: "keyPip", group: "keyGroupLive" },
      { keys: ["1–5"], action: "keyLayout", group: "keyGroupWall" },
      { keys: ["F"], action: "keyFullscreen", group: "keyGroupWall" },
      { keys: ["Esc"], action: "keyUnfocus", group: "keyGroupWall" },
      { keys: ["←↑↓→"], action: "keyGrid", group: "keyGroupGallery" },
      { keys: ["←"], action: "keyViewerOlder", group: "keyGroupGallery" },
      { keys: ["→"], action: "keyViewerNewer", group: "keyGroupGallery" },
    ],
  },
  contentWidth: "full",
  routes: [
    { path: "", element: <Wall />, layout: "workspace", density: "compact" },
    { path: "live", element: <LivePage />, layout: "workspace" },
    { path: "gallery", element: <GalleryPage />, layout: "workspace" },
    { path: "storage", element: <StoragePage /> },
    { path: "camera/:sid", element: <CameraPage /> },
    { path: "dome", element: <DomePage />, layout: "workspace", density: "compact" },
    { path: "health", element: <HealthPage /> },
    { path: "recordings", element: <RecordingsPage />, layout: "workspace", density: "compact" },
    { path: "retention", element: <RetentionPage />, contentWidth: "form" },
  ],
  navigation: [
    {
      type: "section",
      text: "navWatch",
      items: [
        { text: "navLive", path: "live" },
        { text: "navWall", path: "", end: true },
      ],
    },
    {
      type: "section",
      text: "navReview",
      items: [
        { text: "navGallery", path: "gallery" },
        { text: "navRecordings", path: "recordings" },
        { text: "navStorage", path: "storage" },
        { text: "navRetention", path: "retention" },
        { text: "navDome", path: "dome" },
        { text: "navHealth", path: "health" },
      ],
    },
  ],
});
