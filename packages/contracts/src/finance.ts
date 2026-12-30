// Zod schemas of the financial model (@slicex/core FinancialItem /
// FinancialDocument): ONE source of truth for every place that takes a
// financial item from outside the engine — the editor and onboarding forms
// (apps/web, through Mantine Form's schemaResolver), the plan read back from
// localStorage, and the API once it is connected.
//
// Structural + money semantics only (types, finite non-negative amounts up to MAX_MONEY,
// calendar dates, day / installment ranges, end >= start). UX rules that are
// not about the data being valid (e.g. "ponle un nombre") are added by the
// forms on top. Messages are Spanish and per field: the UI shows them under
// the field it names. apps/web asserts z.infer ≡ the core types at compile
// time (finance/item-schema.ts).
import { z } from "zod";

const MAX_INTERVAL = 3660;

function isCalendarDate(value: string): boolean {
  const [y, m, d] = value.split("-").map(Number) as [number, number, number];
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** "YYYY-MM-DD", a real calendar date. */
export const ISODateSchema = z
  .string({ required_error: "Escribe una fecha", invalid_type_error: "Fecha inválida" })
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Fecha inválida")
  .refine(isCalendarDate, "Fecha inválida");

const number = (required = "Requerido") =>
  z.number({ required_error: required, invalid_type_error: "Escribe un número" });

/**
 * The largest amount a plan takes: $1,000,000,000 per payment, balance or
 * cash. Same value as @slicex/core MAX_MONEY (the engine clamps to it; a
 * running sum of bigger amounts loses its cents in a float64). apps/web
 * checks both stay equal.
 */
export const MAX_MONEY = 1_000_000_000;
export const MAX_MONEY_MESSAGE = "El máximo es $1,000,000,000";
export const MIN_MONEY_MESSAGE = "El mínimo es −$1,000,000,000";

/** A finite amount of money, 0 … MAX_MONEY. */
export const MoneySchema = number()
  .finite("Escribe un número")
  .nonnegative("No puede ser negativo")
  .max(MAX_MONEY, MAX_MONEY_MESSAGE);

/** A balance: finite, may be negative (an overdraft), within ±MAX_MONEY. */
export const SignedMoneySchema = number()
  .finite("Escribe un número")
  .min(-MAX_MONEY, MIN_MONEY_MESSAGE)
  .max(MAX_MONEY, MAX_MONEY_MESSAGE);

/** Day of the month, 1–31. */
export const DayOfMonthSchema = number()
  .int("Debe ser un día entre 1 y 31")
  .min(1, "Debe ser un día entre 1 y 31")
  .max(31, "Debe ser un día entre 1 y 31");

export const RecurrenceFrequencySchema = z.enum([
  "once",
  "daily",
  "weekly",
  "biweekly",
  "semimonthly",
  "monthly",
]);

export const FinancialRecurrenceSchema = z
  .object({
    frequency: RecurrenceFrequencySchema,
    startDate: ISODateSchema,
    endDate: ISODateSchema.optional(),
    anchorDate: ISODateSchema.optional(),
    flexibleDay: z.boolean().optional(),
    interval: number()
      .int("Debe ser un entero")
      .min(1, "Debe ser 1 o más")
      .max(MAX_INTERVAL, "Demasiado grande")
      .optional(),
  })
  .superRefine((rule, ctx) => {
    if (rule.endDate !== undefined && rule.endDate < rule.startDate) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["endDate"],
        message: "No puede ser antes de que empiece",
      });
    }
  });

/** "A partir de aquí": the rule an item follows from `from` on (@slicex/core FinancialRuleChange). */
export const FinancialRuleChangeSchema = z.object({
  from: ISODateSchema,
  amount: MoneySchema.optional(),
  frequency: RecurrenceFrequencySchema.optional(),
  interval: number()
    .int("Debe ser un entero")
    .min(1, "Debe ser 1 o más")
    .max(MAX_INTERVAL, "Demasiado grande")
    .optional(),
});

/** "Solo este pago": the amount of one occurrence (@slicex/core FinancialOccurrenceEdit). */
export const FinancialOccurrenceEditSchema = z.object({
  date: ISODateSchema,
  amount: MoneySchema,
});

export const FinancialItemKindSchema = z.enum([
  "income",
  "expense",
  "loan",
  "credit-card",
  "card-purchase",
  "installment-plan",
]);

/**
 * An item's icon: the NAME of an icon in the app's catalog (kebab-case:
 * "house", "shopping-cart", "gamepad-2"). Only the shape is checked, not
 * the catalog: a plan made with a newer catalog still loads (an unknown
 * name draws nothing).
 */
export const ItemIconSchema = z
  .string()
  .max(40)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, "Nombre de ícono no válido");

/** "HH:MM", 24 h. */
export const TimeOfDaySchema = z
  .string({ invalid_type_error: "Hora inválida" })
  .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Hora inválida");

const base = {
  id: z.string().min(1),
  name: z.string(),
  enabled: z.boolean().optional(),
  color: z.string().optional(),
  icon: ItemIconSchema.optional(),
  lockDates: z.boolean().optional(),
  recurrence: FinancialRecurrenceSchema,
  ruleChanges: z.array(FinancialRuleChangeSchema).optional(),
  occurrenceEdits: z.array(FinancialOccurrenceEditSchema).optional(),
  // "Registrar": it really happened, and what was written down about it.
  recordedOn: ISODateSchema.optional(),
  time: TimeOfDaySchema.optional().catch(undefined),
  category: z.string().optional(),
  notes: z.string().optional(),
};

export const IncomeItemSchema = z.object({ ...base, kind: z.literal("income"), amount: MoneySchema });
export const ExpenseItemSchema = z.object({ ...base, kind: z.literal("expense"), amount: MoneySchema });
export const LoanItemSchema = z.object({
  ...base,
  kind: z.literal("loan"),
  paymentAmount: MoneySchema,
  balance: MoneySchema.optional(),
  annualRate: MoneySchema.optional(),
});
export const CreditCardItemSchema = z.object({
  ...base,
  kind: z.literal("credit-card"),
  balance: MoneySchema,
  annualRate: MoneySchema,
  cutDay: DayOfMonthSchema,
  dueDay: DayOfMonthSchema,
  minimumPayment: MoneySchema,
  paymentAmount: MoneySchema.optional(),
  paymentMode: z.enum(["fixed", "statement"]).optional(),
});
export const CardPurchaseItemSchema = z.object({
  ...base,
  kind: z.literal("card-purchase"),
  cardId: z.string({ required_error: "Selecciona una tarjeta" }).min(1, "Selecciona una tarjeta"),
  amount: MoneySchema,
});
export const InstallmentPlanItemSchema = z
  .object({
    ...base,
    kind: z.literal("installment-plan"),
    cardId: z.string().optional(),
    originalAmount: MoneySchema,
    installmentsTotal: number().int("Debe ser un entero ≥ 1").min(1, "Debe ser un entero ≥ 1"),
    installmentsPaid: number().int("Debe ser un entero ≥ 0").min(0, "Debe ser un entero ≥ 0"),
  })
  .superRefine((item, ctx) => {
    if (item.installmentsPaid > item.installmentsTotal) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["installmentsPaid"],
        message: "No puede ser mayor que Meses",
      });
    }
  });

/** Any financial item (discriminated by `kind`). Unknown keys are stripped. */
export const FinancialItemSchema = z.discriminatedUnion("kind", [
  IncomeItemSchema,
  ExpenseItemSchema,
  LoanItemSchema,
  CreditCardItemSchema,
  CardPurchaseItemSchema,
  // discriminatedUnion needs plain objects: the refined installment schema
  // is checked by FinancialItemSchemaStrict below.
  InstallmentPlanItemSchema.innerType(),
]);

/** FinancialItemSchema + the cross-field rules of each kind. */
export const FinancialItemSchemaStrict = FinancialItemSchema.superRefine((item, ctx) => {
  if (item.kind !== "installment-plan") return;
  const result = InstallmentPlanItemSchema.safeParse(item);
  if (!result.success) for (const issue of result.error.issues) ctx.addIssue(issue);
});

/** One remembered day: the cash the plan opened it with (@slicex/core CashHistoryEntry). */
export const CashHistoryEntrySchema = z.object({
  date: ISODateSchema,
  cash: SignedMoneySchema,
});

export const FinancialDocumentSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  startDate: ISODateSchema,
  initialCash: SignedMoneySchema,
  minimumCashReserve: MoneySchema,
  horizonMonths: number().int().min(1).max(1200),
  items: z.array(z.unknown()),
  // The plan's memory of its past; read leniently (a bad entry: no memory).
  history: z.array(CashHistoryEntrySchema).optional().catch(undefined),
});

export const MovementKindSchema = z.enum(["expense", "income"]);

/**
 * A real movement of the journal (@slicex/core Movement): what was spent or
 * received, when, and on which card (absent: cash / debit).
 */
export const MovementSchema = z.object({
  id: z.string().min(1),
  kind: MovementKindSchema,
  amount: MoneySchema.positive("Escribe un monto mayor a 0"),
  date: ISODateSchema,
  time: TimeOfDaySchema.optional(),
  concept: z.string(),
  category: z.string().optional(),
  notes: z.string().optional(),
  cardId: z.string().min(1).optional(),
});

export type FinancialItemDTO = z.infer<typeof FinancialItemSchema>;
export type MovementDTO = z.infer<typeof MovementSchema>;
export type FinancialRecurrenceDTO = z.infer<typeof FinancialRecurrenceSchema>;
