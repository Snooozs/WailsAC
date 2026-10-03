"use client";

import { Area, AreaChart, CartesianGrid, XAxis } from "recharts";

import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from "@/components/ui/chart";
import type { ServerMetricPoint } from "@/lib/types";

const chartConfig = {
  playerCount: { label: "Players", color: "var(--chart-1)" },
} satisfies ChartConfig;

// Loaded on demand by the server overview (next/dynamic), so recharts stays out of every other
// dashboard bundle and the overview renders before the chart library has arrived.
export function PlayerActivityChart({ metrics }: { metrics: ServerMetricPoint[] | undefined }) {
  return (
    <ChartContainer config={chartConfig} className="h-64 w-full">
      <AreaChart data={metrics}>
        <CartesianGrid vertical={false} />
        <XAxis
          dataKey="timestamp"
          tickFormatter={(v) => new Date(v).toLocaleDateString("en-US", { day: "2-digit", month: "2-digit" })}
          tickLine={false}
          axisLine={false}
          minTickGap={24}
        />
        <ChartTooltip content={<ChartTooltipContent />} />
        <Area
          dataKey="playerCount"
          type="monotone"
          fill="var(--color-playerCount)"
          fillOpacity={0.2}
          stroke="var(--color-playerCount)"
        />
      </AreaChart>
    </ChartContainer>
  );
}
