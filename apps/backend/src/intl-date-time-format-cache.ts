/** LRU budget for formatter combinations in mapper-adjacent hot paths. */
export const DTO_INTL_FORMATTER_CACHE_MAX = 64;

type FormatterFactory = (locale: string, options: Intl.DateTimeFormatOptions) => Intl.DateTimeFormat;

/** Small bounded LRU. Options are encoded as sorted key/value pairs to avoid key collisions. */
export class BoundedIntlDateTimeFormatCache {
  private readonly formatters = new Map<string, Intl.DateTimeFormat>();

  get size(): number {
    return this.formatters.size;
  }

  constructor(
    readonly maxEntries = DTO_INTL_FORMATTER_CACHE_MAX,
    private readonly createFormatter: FormatterFactory = (locale, options) =>
      new Intl.DateTimeFormat(locale, options),
  ) {
    if (!Number.isInteger(maxEntries) || maxEntries < 1) {
      throw new RangeError('Intl.DateTimeFormat cache capacity must be a positive integer');
    }
  }

  get(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
    const optionEntries = Object.keys(options)
      .sort()
      .map((key) => [key, options[key as keyof Intl.DateTimeFormatOptions]]);
    const key = JSON.stringify([locale, optionEntries]);
    const cached = this.formatters.get(key);
    if (cached) {
      this.formatters.delete(key);
      this.formatters.set(key, cached);
      return cached;
    }

    const formatter = this.createFormatter(locale, options);
    if (this.formatters.size >= this.maxEntries) {
      const oldestKey = this.formatters.keys().next().value;
      if (oldestKey !== undefined) this.formatters.delete(oldestKey);
    }
    this.formatters.set(key, formatter);
    return formatter;
  }
}

const dtoIntlFormatterCache = new BoundedIntlDateTimeFormatCache();

export function getDtoIntlDateTimeFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  return dtoIntlFormatterCache.get(locale, options);
}
