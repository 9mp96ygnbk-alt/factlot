export interface TexasHub {
  id: string;
  name: string;
  sub?: string;
  x: number;
  y: number;
  lx: number;
  ly: number;
  anchor: "start" | "middle" | "end";
  major: boolean;
}
export const TEXAS_VIEW: [number, number, number, number];
export const TEXAS_HUBS: TexasHub[];
export function box(d: string): {
  x0: number;
  x1: number;
  y0: number;
  y1: number;
};
export function regionForSlug(slug?: string | null): string | null;
export function texasOverviewSvg(
  geo: unknown,
  o?: { idPrefix?: string; focusHub?: string | null; standalone?: boolean },
): string;
export function miniMapSvg(geo: unknown, hostedFips?: string[]): string;
