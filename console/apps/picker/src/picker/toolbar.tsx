/** Compact controls for the chart toolbars. */
import clsx from "clsx";
import { fieldClass } from "@openkaldera/ui";

/** Toolbar selects keep their natural width; a narrow pane scrolls its toolbar rather than truncating choices. */
export const TOOL_SELECT = clsx(fieldClass, "shrink-0");
