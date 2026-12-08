import type { UsageRecord } from "../../deploy/cloudflare/src/usage.ts";

export interface FunnelSummary {
  days: string[];
  views: {
    total: number;
    by_page: Record<string, number>;
    by_ref: Record<string, number>;
    by_device: Record<string, number>;
  };
  funnel: {
    "1_land": number;
    "2_engaged": number;
    "3_high_intent": number;
    "4_convert_click": number;
    "5_checkout_start": number;
    "6_checkout_complete": number;
    rates: Record<string, string>;
    by_source: {
      land: Record<string, number>;
      high_intent: Record<string, number>;
      convert_click: Record<string, number>;
    };
  };
  clicks: {
    total: number;
    by_target: Record<string, number>;
    by_page_target: Record<string, number>;
  };
  engagement: {
    by_kind: Record<string, number>;
    scroll: Record<string, number>;
    dwell: Record<string, number>;
    tool_tests_by_page: Record<string, number>;
    copy_by_page: Record<string, number>;
    outbound: Record<string, number>;
  };
  utm: Record<string, number>;
}

export interface FunnelReport {
  today: string;
  window: { from: string; to: string; days: string[] };
  today_summary: FunnelSummary | undefined;
  window_summary: FunnelSummary | undefined;
}

export function buildFunnelReport(
  records: UsageRecord[],
  today: string,
  days?: number,
): FunnelReport;
export function formatFunnelReport(report: FunnelReport): string;
