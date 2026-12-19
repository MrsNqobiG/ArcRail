import { createFileRoute } from "@tanstack/react-router";
import { DesignPreview, type Theme } from "@/design/Preview";

/** /app/design: the design system preview. Outside the merchant app's layout, so it loads no books. `?theme=light|dark|system`. */
export const Route = createFileRoute("/app_/design")({
  validateSearch: (s: Record<string, unknown>): { theme?: Theme } =>
    s.theme === "light" || s.theme === "dark" || s.theme === "system" ? { theme: s.theme } : {},
  head: () => ({ meta: [{ title: "ArcRail design system — preview" }] }),
  component: Design,
});

function Design() {
  const { theme } = Route.useSearch();
  return <DesignPreview initialTheme={theme} />;
}
