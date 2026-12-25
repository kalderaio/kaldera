import { Component, type ErrorInfo, type ReactNode } from "react";
import { AlertTriangle } from "lucide-react";
import { format } from "@openkaldera/i18n";
import { Button } from "@openkaldera/ui";
import { isChunkLoadError, reloadOnce } from "./chunkReload";
import { shellMessages } from "./messages";

/**
 * Isolates one app. If the app throws while rendering, only its content area shows the error; the shell, the
 * top bar and every other app keep working. Keyed by app id in the shell, so switching apps resets it.
 */
export class AppBoundary extends Component<{ appName: string; children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (isChunkLoadError(error) && reloadOnce()) return;
    console.error(`app "${this.props.appName}" crashed`, error, info.componentStack);
  }

  render() {
    if (!this.state.error) return this.props.children;
    return (
      <div role="alert" data-app-crash="" className="rounded-xl border border-bad/30 bg-bad-soft p-6">
        <div className="flex items-start gap-3">
          <AlertTriangle aria-hidden className="mt-0.5 size-5 shrink-0 text-bad" />
          <div className="min-w-0 flex-1">
            <h1 className="type-heading text-fg">{format(shellMessages, "appStopped", { app: this.props.appName })}</h1>
            <p className="mt-1 text-sm text-fg-muted">{format(shellMessages, "appStoppedBody")}</p>
            <pre className="mt-3 overflow-x-auto rounded-lg bg-surface p-3 font-mono text-xs text-fg">{this.state.error.message}</pre>
            <Button
              className="mt-4"
              // A failed lazy import stays failed until the page loads the new release's chunks.
              onClick={() => (isChunkLoadError(this.state.error) ? window.location.reload() : this.setState({ error: null }))}
            >
              {format(shellMessages, "reloadApp")}
            </Button>
          </div>
        </div>
      </div>
    );
  }
}
