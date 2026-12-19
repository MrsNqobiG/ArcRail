import { createFileRoute } from "@tanstack/react-router";
import { handleV1Live } from "@/lib/poc/v1.live.server";

const handle = ({ request }: { request: Request }) => handleV1Live(request);

export const Route = createFileRoute("/api/v1/$")({
  server: { handlers: { GET: handle, POST: handle } },
});
