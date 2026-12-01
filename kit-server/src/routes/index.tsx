import { createFileRoute } from "@tanstack/react-router";
import Desk from "@/desk/Desk";

export const Route = createFileRoute("/")({ component: Desk });
