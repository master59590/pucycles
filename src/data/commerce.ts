import type { CountryCode, CurrencyCode, ExchangeRates, OrderStatus } from "@/types/shop";

export type CountryOption = {
  code: CountryCode;
  name: string;
  nameTh: string;
  currency: CurrencyCode;
  rate: number;
};

const ISO_COUNTRY_CODES = [
  "TH",
  "AF", "AL", "DZ", "AD", "AO", "AG", "AR", "AM", "AU", "AT", "AZ",
  "BS", "BH", "BD", "BB", "BY", "BE", "BZ", "BJ", "BT", "BO", "BA", "BW", "BR", "BN", "BG", "BF", "BI",
  "CV", "KH", "CM", "CA", "CF", "TD", "CL", "CN", "CO", "KM", "CG", "CD", "CR", "CI", "HR", "CU", "CY", "CZ",
  "DK", "DJ", "DM", "DO",
  "EC", "EG", "SV", "GQ", "ER", "EE", "SZ", "ET",
  "FJ", "FI", "FR",
  "GA", "GM", "GE", "DE", "GH", "GR", "GD", "GT", "GN", "GW", "GY",
  "HT", "HN", "HK", "HU",
  "IS", "IN", "ID", "IR", "IQ", "IE", "IL", "IT",
  "JM", "JP", "JO",
  "KZ", "KE", "KI", "KP", "KR", "KW", "KG",
  "LA", "LV", "LB", "LS", "LR", "LY", "LI", "LT", "LU",
  "MO", "MG", "MW", "MY", "MV", "ML", "MT", "MH", "MR", "MU", "MX", "FM", "MD", "MC", "MN", "ME", "MA", "MZ", "MM",
  "NA", "NR", "NP", "NL", "NZ", "NI", "NE", "NG", "MK", "NO",
  "OM",
  "PK", "PW", "PS", "PA", "PG", "PY", "PE", "PH", "PL", "PT", "PR",
  "QA",
  "RO", "RU", "RW",
  "KN", "LC", "VC", "WS", "SM", "ST", "SA", "SN", "RS", "SC", "SL", "SG", "SK", "SI", "SB", "SO", "ZA", "SS", "ES", "LK", "SD", "SR", "SE", "CH", "SY",
  "TW", "TJ", "TZ", "TL", "TG", "TO", "TT", "TN", "TR", "TM", "TV",
  "UG", "UA", "AE", "GB", "US", "UY", "UZ",
  "VU", "VA", "VE", "VN",
  "YE",
  "ZM", "ZW",
] as const;

const COUNTRY_CODE_SET = new Set<string>(ISO_COUNTRY_CODES);

function createRegionDisplayNames(locale: string): Intl.DisplayNames | null {
  try {
    return new Intl.DisplayNames([locale], { type: "region" });
  } catch {
    return null;
  }
}

const enRegionNames = createRegionDisplayNames("en");
const thRegionNames = createRegionDisplayNames("th");

function buildCountryOption(code: string): CountryOption {
  const name = code === "AE" ? "United Arab Emirates (UAE / Dubai)" : (enRegionNames?.of(code) ?? code);
  const nameTh = code === "TH" ? "ประเทศไทย" : (thRegionNames?.of(code) ?? name);
  return { code, name, nameTh, currency: "THB", rate: 1 };
}

const thailandOption = buildCountryOption("TH");
const internationalOptions = ISO_COUNTRY_CODES
  .filter((code) => code !== "TH")
  .map(buildCountryOption)
  .sort((a, b) => a.name.localeCompare(b.name, "en"));

export const countries: CountryOption[] = [thailandOption, ...internationalOptions];

const countryMap = new Map<string, CountryOption>(countries.map((country) => [country.code, country]));

export function isValidCountryCode(code: string | null | undefined): code is CountryCode {
  if (!code) return false;
  const normalized = code.trim().toUpperCase();
  return /^[A-Z]{2}$/.test(normalized) && COUNTRY_CODE_SET.has(normalized);
}

export const defaultExchangeRates: ExchangeRates = {
  THB: 1,
  EUR: 0.026,
  AUD: 0.043,
  PHP: 1.66,
  AED: 0.108,
  INR: 2.47,
};

export const orderStatusCopy: Record<OrderStatus, { en: string; th: string }> = {
  shipping_quote: { en: "Waiting shipping quote", th: "รอตรวจสอบค่าจัดส่ง" },
  waiting_payment: { en: "Waiting payment", th: "รอชำระเงิน" },
  payment_submitted: { en: "Payment submitted", th: "รอตรวจสอบหลักฐาน" },
  paid: { en: "Paid", th: "ชำระเงินแล้ว" },
  preparing: { en: "Preparing", th: "กำลังจัดเตรียม" },
  shipped: { en: "Shipped", th: "จัดส่งแล้ว" },
  cancelled: { en: "Cancelled", th: "ยกเลิก" },
  refund_pending: { en: "Refund in progress", th: "กำลังคืนเงิน" },
  refunded: { en: "Refunded", th: "คืนเงินแล้ว" },
};

export function getCountry(code: CountryCode): CountryOption {
  const normalized = (code || "TH").trim().toUpperCase();
  const existing = countryMap.get(normalized);
  if (existing) return existing;
  if (/^[A-Z]{2}$/.test(normalized)) return buildCountryOption(normalized);
  return thailandOption;
}

export function formatMoney(priceThb: number, _countryCode: CountryCode = "TH", locale: "en" | "th" = "en", _rateFromThb?: number) {
  void _countryCode;
  void _rateFromThb;
  return new Intl.NumberFormat(locale === "th" ? "th-TH" : "en-US", {
    style: "currency",
    currency: "THB",
    maximumFractionDigits: 0,
  }).format(priceThb);
}
