/** Money helpers: integer cents, explicit FX from an editable table (no live rates). */
import type { Cents } from "./types";

/** Round half away from zero to whole cents. */
export function roundCents(x: number): Cents {
  return Math.sign(x) * Math.round(Math.abs(x));
}

export const toCents = (units: number): Cents => roundCents(units * 100);
export const fromCents = (c: Cents): number => c / 100;

export class FxMissing extends Error {}

/** Convert an amount between currencies using units-per-USD rates. */
export function convert(amount: number, from: string, to: string, fxPerUsd: Record<string, number>): number {
  if (from === to) return amount;
  const a = fxPerUsd[from];
  const b = fxPerUsd[to];
  if (!a || !b || a <= 0 || b <= 0) throw new FxMissing(`no exchange rate for ${!a || a <= 0 ? from : to}`);
  return (amount / a) * b;
}

export const convertCents = (c: Cents, from: string, to: string, fx: Record<string, number>): Cents =>
  roundCents(convert(c, from, to, fx));
