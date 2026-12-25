// @kalderaio/ui: the console design system. Layout, primitives, data display, forms, feedback, charts, maps
// and diagrams. Import the stylesheet once in the host: import "@kalderaio/ui/styles.css".
export * from "./primitives";
export * from "./layout";
export * from "./table";
export { Pager, PAGE_SIZES, usePaged } from "./Pager";
export { When } from "./When";
export { useNow } from "./useNow";
export { usePageTitle, usePageTitleFor } from "./pageTitle";
export * from "./forms";
export * from "./PasswordInput";
export { CopyButton, OneTimeSecret } from "./Copy";
export { TextLink } from "./TextLink";
export * from "./feedback";
export * from "./theme";
export * from "./format";
export { ConfirmDialog, Dialog, Dialog as Modal } from "./overlay/Dialog";
export { Drawer } from "./overlay/Drawer";
export { useVirtualList, visibleRange, scrollToReveal } from "./virtual";
export { Donut, type DonutSegment } from "./charts/Donut";
export { TimeSeriesChart, type ChartSeries, type TimeRange } from "./charts/TimeSeriesChart";
export { LiveStrip, type LiveStripData, type LiveStripHandle } from "./charts/LiveStrip";
export { decimateMinMax, pointBudget, summarise, toAligned } from "./charts/timeseries";
export { uiMessages } from "./messages";
export { FloorPlan, type PlanAsset, type PlanRoom } from "./diagram/FloorPlan";
export { GeoMap, type MapKind, type MapLink, type MapOverlay, type MapPoint, type MapStatus } from "./map/GeoMap";
export { fitProjection, metresPerPixel, type Box, type LonLat } from "./map/projection";
export { contrastRatio, readTokens } from "./contrast";
// Visual-first operations: shared freshness rules and status visuals.
export * from "./freshness";
export { StatusBadge, StatusGlyph, StatusLegend, Verdict, FRESHNESS_COLOR, FRESHNESS_TEXT } from "./visual/status";
export { Pipeline, type PipelineLink, type PipelineNode } from "./visual/Pipeline";
export { PipelineStrip, type PipelineStage } from "./visual/PipelineStrip";
export { FlagMark, StatusMatrix, type FlagSeverity, type MatrixCell } from "./visual/StatusMatrix";
export { Sparkline, sparkPath } from "./visual/Sparkline";
export { BatteryGlyph, MassPositionBars, batteryLevel, conditionLabel } from "./visual/Soh";
export { BarList, DailyBars, ProportionBar, dailyCounts, tally, type SummaryTone } from "./visual/Summary";
export { Timeline, type TimelineLane, type TimelineSegment } from "./visual/Timeline";
export { Logo, LogoMono } from "./brand/Logo";
