import { CalendarDays, ChartColumn, ChartNoAxesGantt, ClipboardList, LayoutDashboard, LayoutGrid, List, MapPinned, Rss, SquareKanban, Table } from "lucide-react";
import type { ViewType } from "../api";

export const VIEW_ICON = { table: Table, board: SquareKanban, calendar: CalendarDays, timeline: ChartNoAxesGantt, gallery: LayoutGrid, list: List, feed: Rss, map: MapPinned, chart: ChartColumn, dashboard: LayoutDashboard, form: ClipboardList };

export function ViewIcon({ type, size }: { type: ViewType; size: number }) {
  const Icon = VIEW_ICON[type];
  return <Icon size={size} />;
}
