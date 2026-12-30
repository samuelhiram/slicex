// Ctrl+F: the timeline's objects by name and by amount. Pure (no DOM, no clock).
import { monthlyInstallment, normalizeSearchText, type FinancialDocument, type FinancialItem, type ISODate } from "@slicex/core";
import { planAmountOf } from "./movements-ui";

/** Every amount a person may know the object by: its payment, its debt, its total. */
export function objectAmounts(item: FinancialItem, today: ISODate): number[] {
  const amounts: number[] = [];
  const main = planAmountOf(item, today);
  if (main !== null) amounts.push(main);
  if (item.kind === "loan" && item.balance !== undefined) amounts.push(item.balance);
  if (item.kind === "credit-card") amounts.push(item.paymentAmount ?? item.minimumPayment);
  if (item.kind === "installment-plan") amounts.push(monthlyInstallment(item), item.originalAmount);
  return amounts.filter(Number.isFinite);
}

/** "$1,250.50" / "5k" / "12 mil" as plain digits, the rest as normalized words. */
function searchWords(query: string): string[] {
  return normalizeSearchText(query)
    .replace(/[$,]/g, "")
    .replace(/(\d+(?:\.\d+)?)\s*(?:k|mil)(?=\s|$)/g, (_all, number: string) => String(Math.round(Number(number) * 1000)))
    .split(" ")
    .filter(Boolean);
}

const amountText = (amount: number) => (Number.isInteger(amount) ? String(amount) : amount.toFixed(2));

/** How well one word finds the object (0 = best), or null when it does not. */
function wordRank(word: string, name: string, amounts: readonly string[]): number | null {
  if (name === word || amounts.includes(word)) return 0;
  if (/^\d/.test(word) && amounts.some((amount) => amount === `${word}.00` || Number(amount) === Number(word))) return 0;
  if (name.startsWith(word)) return 1;
  if (name.includes(` ${word}`)) return 2;
  if (/^\d/.test(word) && amounts.some((amount) => amount.startsWith(word))) return 3;
  return name.includes(word) ? 4 : null;
}

/**
 * The plan's objects that match EVERY word of `query`, each by name (accents
 * and case don't matter) or by amount (from its first digits: "50" finds $500
 * and $5,000), best first; ties keep the plan's order. No query: all of them.
 */
export function searchObjects(doc: FinancialDocument, query: string, today: ISODate): FinancialItem[] {
  const words = searchWords(query);
  if (words.length === 0) return doc.items;
  const found: Array<{ item: FinancialItem; rank: number }> = [];
  for (const item of doc.items) {
    const name = normalizeSearchText(item.name);
    const amounts = objectAmounts(item, today).map(amountText);
    let rank = 0;
    let matches = true;
    for (const word of words) {
      const one = wordRank(word, name, amounts);
      if (one === null) {
        matches = false;
        break;
      }
      rank += one;
    }
    if (matches) found.push({ item, rank });
  }
  return found.sort((a, b) => a.rank - b.rank).map((entry) => entry.item);
}
