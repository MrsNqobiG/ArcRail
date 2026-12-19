import { createFileRoute } from "@tanstack/react-router";
import { handlePocApi } from "@/lib/poc/api.server";

const handle = ({ request }: { request: Request }) => handlePocApi(request);

export const Route = createFileRoute("/api/poc/$")({
  server: { handlers: { GET: handle, POST: handle } },
});
