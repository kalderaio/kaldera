/** A Markdown document in a readable column (the runbooks' reader). */
import { Markdown } from "@openkaldera/shell";
import { Card } from "@openkaldera/ui";

export function Reader({ source }: { source: string }) {
  return (
    <Card className="px-6 py-5">
      <div className="max-w-[72ch]">
        <Markdown source={source.replace(/^#\s.*\n/, "")} />
      </div>
    </Card>
  );
}
