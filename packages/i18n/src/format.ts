import { DateTime } from "effect";

/** Number formatting options with the locale kept explicit. */
export interface FormatNumberOptions extends Intl.NumberFormatOptions {
  readonly locale: string;
}

/** Formats a number using the locale's grouping and decimal separators. */
export const formatNumber = (value: number | bigint, options: FormatNumberOptions): string => {
  const { locale, ...rest } = options;
  return new Intl.NumberFormat(locale, rest).format(value);
};

/** Formats a number as a currency amount. */
export const formatCurrency = (
  value: number | bigint,
  options: FormatNumberOptions & { readonly currency: string },
): string => {
  const { locale, ...rest } = options;
  return new Intl.NumberFormat(locale, { style: "currency", ...rest }).format(value);
};

/** Formats a number as a percentage. */
export const formatPercent = (value: number, options: FormatNumberOptions): string => {
  const { locale, ...rest } = options;
  return new Intl.NumberFormat(locale, { style: "percent", ...rest }).format(value);
};

export interface FormatDateOptions {
  readonly locale: string;
  /** IANA zone such as `Europe/Berlin` or `Asia/Tokyo`. Defaults to UTC. */
  readonly timeZone?: string;
  readonly dateStyle?: "full" | "long" | "medium" | "short";
}

export interface FormatTimeOptions {
  readonly locale: string;
  readonly timeZone?: string;
  readonly timeStyle?: "full" | "long" | "medium" | "short";
}

export interface FormatDateTimeOptions extends FormatDateOptions {
  readonly timeStyle?: "full" | "long" | "medium" | "short";
}

const timeZoneOf = (timeZone: string | undefined): string => timeZone ?? "UTC";

/**
 * Formats the calendar date in a time zone.
 *
 * The zone is part of the formatter rather than the instant, so the same
 * `DateTime` can render as a different calendar day in Tokyo and in UTC.
 */
export const formatDate = (value: DateTime.DateTime, options: FormatDateOptions): string =>
  DateTime.format(value, {
    locale: options.locale,
    timeZone: timeZoneOf(options.timeZone),
    dateStyle: options.dateStyle ?? "medium",
  });

/** Formats the clock time in a time zone. */
export const formatTime = (value: DateTime.DateTime, options: FormatTimeOptions): string =>
  DateTime.format(value, {
    locale: options.locale,
    timeZone: timeZoneOf(options.timeZone),
    timeStyle: options.timeStyle ?? "short",
  });

/** Formats a date and time in a time zone. */
export const formatDateTime = (value: DateTime.DateTime, options: FormatDateTimeOptions): string =>
  DateTime.format(value, {
    locale: options.locale,
    timeZone: timeZoneOf(options.timeZone),
    dateStyle: options.dateStyle ?? "medium",
    timeStyle: options.timeStyle ?? "short",
  });

/** Formats with the full `Intl.DateTimeFormatOptions` surface. */
export const formatDateTimeWith = (
  value: DateTime.DateTime,
  options: Intl.DateTimeFormatOptions & { readonly locale: string },
): string => {
  const { locale, ...rest } = options;
  return DateTime.format(value, { locale, ...rest });
};

/** Whether the runtime accepts an IANA time zone identifier. */
export const isValidTimeZone = (timeZone: string): boolean => {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone });
    return true;
  } catch {
    return false;
  }
};

/** Formats a list with the locale's conjunction and separators. */
export const formatList = (
  values: ReadonlyArray<string>,
  options: Intl.ListFormatOptions & { readonly locale: string },
): string => {
  const { locale, ...rest } = options;
  return new Intl.ListFormat(locale, rest).format(values);
};
