/** Compact controls for the chart toolbars. */
import clsx from "clsx";
import { fieldClass } from "@openkaldera/ui";

/** A narrow pane wraps its toolbar onto more rows, so no control is out of sight. */
export const TOOLBAR = "flex shrink-0 flex-wrap items-center gap-x-[var(--d-gap-s)] gap-y-1 border-b border-line px-[var(--d-pad)] py-1";
/** Toolbar selects keep their natural width rather than truncating choices. */
export const TOOL_SELECT = clsx(fieldClass, "shrink-0");
